import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits } from '../../database/lock-waits.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import { rebuildVerifiedCatalogProjection } from '../due-diligence/catalog-projection.js';
import { obsoleteSiteSurveyNotices } from './site-survey-notice-obsolescence.js';

type Scope = { profileId: string; organizationId: string };
export type FilePublicationReconciliationResult = { checked: number; visible: number; obsolete: number };
const emptyResult = (): FilePublicationReconciliationResult => ({ checked: 0, visible: 0, obsolete: 0 });

async function assertCutoverFinalized(db: Database): Promise<void> {
  const cutover = (
    await db.execute<{ phase: string; finalized: boolean }>(sql`
      select phase,finalized_at is not null as finalized from file_cutover_state where id='073fe16'`)
  ).rows;
  if (cutover.length !== 1 || cutover[0]?.phase !== 'finalized' || !cutover[0].finalized) {
    throw new Error('File storage cutover must be finalized before publication reconciliation');
  }
}

async function lockScope(tx: Database, scope: Scope): Promise<Scope | undefined> {
  await boundLockWaits(tx);
  return (await tx.execute<Scope>(sql`
    select id as "profileId",organization_id as "organizationId" from manufacturer_profile
    where id=${scope.profileId} and organization_id=${scope.organizationId} for no key update`)).rows[0];
}

async function obsoleteChangedNotices(tx: Database, scope: Scope): Promise<number> {
  const publication = (await tx.execute<{ generation: string; siteSurveyed: boolean }>(sql`
    select generation::text as generation,site_surveyed as "siteSurveyed"
    from site_survey_publication_state
    where profile_id=${scope.profileId} and organization_id=${scope.organizationId}`)).rows[0];
  if (!publication) throw new Error('Survey publication missing after reconciliation');
  return obsoleteSiteSurveyNotices(tx, scope, publication);
}

function addResult(result: FilePublicationReconciliationResult, outcome: { visible: boolean; obsolete: number } | null) {
  if (outcome) {
    result.checked++;
    result.visible += Number(outcome.visible);
    result.obsolete += outcome.obsolete;
  }
}

/**
 * Explicit repair command and compatibility path for the earlier file cutover. In the full
 * catalog release, normal startup consumes exact file changes through reconcilePending().
 */
export async function reconcileFilePublications(
  db: Database,
  options: { batchSize?: number } = {},
): Promise<FilePublicationReconciliationResult> {
  const batchSize = options.batchSize ?? 100;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new Error('Invalid file publication reconciliation batch size');
  }
  await assertCutoverFinalized(db);
  const result = emptyResult();
  let cursor: string | null = null;
  for (;;) {
    const scopes: Scope[] = (
      await db.execute<Scope>(sql`
      select id as "profileId",organization_id as "organizationId" from manufacturer_profile
      ${cursor === null ? sql`` : sql`where id>${cursor}::uuid`}
      order by id limit ${batchSize}`)
    ).rows;
    if (scopes.length === 0) return result;
    for (const scope of scopes) {
      const outcome = await db.transaction(async (transaction) => {
        const tx = transaction as unknown as Database;
        const locked = await lockScope(tx, scope);
        if (!locked) return null;
        const visible = await rebuildVerifiedCatalogProjection(tx, locked);
        const v2=(await tx.execute<{present:boolean}>(sql`select to_regclass('catalog_projection_section') is not null as present`)).rows[0]?.present;
        if(v2){
          const expected=(await tx.execute<{expected:boolean}>(sql`select exists(select 1 from manufacturer_profile p
            join due_diligence_record d on d.profile_id=p.id and d.organization_id=p.organization_id
            where p.id=${locked.profileId} and p.organization_id=${locked.organizationId} and p.status='verified'
              and p.verified_at is not null and d.result in ('green','amber')) as expected`)).rows[0]?.expected;
          if(expected&&!visible)throw new Error('Catalog v2 publication source graph incomplete');
          if(visible&&!(await tx.execute<{valid:boolean}>(sql`select catalog_projection_current(${locked.profileId}) as valid`)).rows[0]?.valid)
            throw new Error('Catalog v2 derived publication missing after rebuild');
        }

        return { visible, obsolete: await obsoleteChangedNotices(tx, locked) };
      });
      addResult(result, outcome);
      cursor = scope.profileId;
    }
  }
}

class FilePublicationRequestChanged extends Error {}

async function reconcilePendingScope(db: Database, scope: Scope) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (transaction) => {
        const tx = transaction as unknown as Database;
        const locked = await lockScope(tx, scope);
        if (!locked) return null;
        // Never hold the pending row lock while the projector reads file bindings: file writers
        // acquire the opposite locks. The profile lock prevents two consumers doing the same work.
        const request = (await tx.execute<{ id: string; recheckSurvey: boolean }>(sql`
          select request_id as id,recheck_survey as "recheckSurvey" from file_publication_refresh_pending
          where profile_id=${locked.profileId} and organization_id=${locked.organizationId}`)).rows[0];
        if (!request) return null;
        const visible = await rebuildVerifiedCatalogProjection(
          tx, locked, undefined, request.recheckSurvey ? 'publication' : 'projection_only',
        );
        const obsolete = request.recheckSurvey ? await obsoleteChangedNotices(tx, locked) : 0;
        const completed = (await tx.execute<{ completed: boolean }>(sql`
          select file_publication_complete(${locked.profileId},${request.id}) as completed`)).rows[0]?.completed;
        // The source may have changed again before commit. Roll back the whole publication and
        // retry the newer request, preserving both the latest marker and pending notice effects.
        if (!completed) throw new FilePublicationRequestChanged('File publication request changed while reconciling');
        return { visible, obsolete };
      });
    } catch (error) {
      if (!(error instanceof FilePublicationRequestChanged) || attempt >= 2) throw error;
    }
  }
}

async function listPendingScopes(db: Database, cursor: string | null, limit: number) {
  return (await db.execute<Scope>(sql`
    select profile_id as "profileId",organization_id as "organizationId"
    from file_publication_refresh_pending
    ${cursor === null ? sql`` : sql`where profile_id>${cursor}::uuid`}
    order by profile_id limit ${limit}`)).rows;
}

/** Strict pass used by the migrator before the read-only catalog backfill and by normal startup. */
export async function reconcileMigratedFilePublications(db: Database): Promise<FilePublicationReconciliationResult> {
  const result = emptyResult();
  const installed = (await db.execute<{ installed: boolean }>(sql`
    select to_regclass('public.file_publication_refresh_pending') is not null as installed`)).rows[0]?.installed;
  if (!installed) return result;
  await assertCutoverFinalized(db);
  let cursor: string | null = null;
  for (;;) {
    const scopes: Scope[] = await listPendingScopes(db, cursor, 100);
    if (!scopes.length) return result;
    for (const scope of scopes) {
      addResult(result, await reconcilePendingScope(db, scope));
      cursor = scope.profileId;
    }
  }
}

@Injectable()
export class FilePublicationReconciliationService implements OnApplicationBootstrap {
  private readonly logger = new Logger(FilePublicationReconciliationService.name);
  private ready = false;
  private usesPending = false;
  private runtimeCursor: string | null = null;
  private completion: Promise<FilePublicationReconciliationResult> | undefined;
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) private readonly env?: Pick<Env, 'DEPLOYMENT_ENV'>,
  ) {}

  isReady(): boolean {
    return this.ready;
  }

  async reconcilePending({ runtime = false } = {}): Promise<FilePublicationReconciliationResult> {
    const result = emptyResult();
    if (!this.usesPending) return result;
    if (!runtime) return reconcileMigratedFilePublications(this.db);
    const batchSize = 16;
    const scopes = await listPendingScopes(this.db, this.runtimeCursor, batchSize);
    for (const scope of scopes) {
      try {
        addResult(result, await reconcilePendingScope(this.db, scope));
      } catch (error) {
        this.logger.warn(
          databaseErrorSummary(error) ?? { error: error instanceof Error ? error.name : 'Error' },
          'File publication recovery scope failed; durable request will be retried',
        );
      }
    }
    // A failing scope keeps its marker, but cannot keep later profiles behind it forever.
    this.runtimeCursor = scopes.length === batchSize ? scopes.at(-1)!.profileId : null;
    return result;
  }

  initialize(): Promise<FilePublicationReconciliationResult> {
    if (!this.completion) {
      this.completion = this.initializePublication().then((result) => {
        this.ready = true;
        return result;
      });
    }
    return this.completion;
  }

  private async initializePublication(): Promise<FilePublicationReconciliationResult> {
    await assertCutoverFinalized(this.db);
    const state = (await this.db.execute<{ legacy: boolean; complete: boolean }>(sql`
      select not exists(select 1 from pg_attribute
          where attrelid=to_regclass('public.catalog_visible') and attname='projection_version' and not attisdropped)
        and to_regclass('public.catalog_projection_section') is null
        and to_regclass('public.catalog_profile_facet') is null
        and to_regclass('public.profile_update_status') is null
        and to_regclass('public.imbc_request') is null
        and to_regclass('public.file_publication_refresh_pending') is null as legacy,
        to_regclass('public.catalog_projection_section') is not null
        and to_regclass('public.catalog_profile_facet') is not null
        and to_regprocedure('public.catalog_replace_projection(uuid,uuid,jsonb,jsonb,jsonb)') is not null
        and to_regclass('public.file_publication_refresh_pending') is not null
        and to_regclass('public.file_survey_availability') is not null
        and coalesce(has_function_privilege(to_regprocedure('public.file_publication_survey_covers_cutoff(uuid,uuid,date,timestamptz)'), 'EXECUTE'), false)
        and to_regprocedure('public.file_publication_affected_profiles(uuid,uuid,uuid)') is not null
        and coalesce(has_function_privilege(to_regprocedure('public.file_publication_complete(uuid,uuid)'), 'EXECUTE'), false)
        and exists(select 1 from pg_trigger where tgrelid=to_regclass('public.file_version')
          and tgname='file_version_publication_refresh' and tgenabled in ('O','A')
          and tgfoid=to_regprocedure('public.file_publication_enqueue_on_availability()'))
        and exists(select 1 from pg_trigger where tgrelid=to_regclass('public.file_object')
          and tgname='file_object_publication_refresh' and tgenabled in ('O','A')
          and tgfoid=to_regprocedure('public.file_publication_enqueue_on_availability()'))
        and exists(select 1 from pg_trigger where tgrelid=to_regclass('public.file_version')
          and tgname='file_version_survey_availability' and tgenabled in ('O','A')
          and tgfoid=to_regprocedure('public.file_publication_enqueue_on_availability()'))
        and exists(select 1 from pg_trigger where tgrelid=to_regclass('public.file_version')
          and tgname='file_version_survey_availability_cleanup' and tgenabled in ('O','A')
          and tgfoid=to_regprocedure('public.file_publication_enqueue_on_availability()')) as complete`)).rows[0];
    // Historic local cutover checks can still exercise their original recovery on 0033–0037.
    // A production process must never claim readiness on the historical schema.
    if (state?.legacy && this.env?.DEPLOYMENT_ENV !== 'production') return reconcileFilePublications(this.db);
    if (!state?.complete) throw new Error('Exact file publication migration has not been installed');
    const legacy = (await this.db.execute<{ pending: boolean }>(sql`
      select exists(select 1 from catalog_visible where projection_version=1) as pending`)).rows[0]?.pending;
    if (legacy) throw new Error('Catalog projection migration backfill has not completed');
    this.usesPending = true;
    return this.reconcilePending();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.initialize();
  }
}
