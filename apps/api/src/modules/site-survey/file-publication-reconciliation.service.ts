import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits } from '../../database/lock-waits.js';
import { rebuildVerifiedCatalogProjection } from '../due-diligence/catalog-projection.js';
import { obsoleteSiteSurveyNotices } from './site-survey-notice-obsolescence.js';

type Scope = { profileId: string; organizationId: string };
export type FilePublicationReconciliationResult = { checked: number; visible: number; obsolete: number };

/**
 * The file migration preserves evidence; it cannot leave current catalog cards and dispatch tokens
 * derived from the old storage model. Each profile's catalog, Survey state and NOT11 obsolescence
 * commit together. This path never dispatches mail or changes an immutable receipt or audit.
 */
export async function reconcileFilePublications(
  db: Database,
  options: { batchSize?: number } = {},
): Promise<FilePublicationReconciliationResult> {
  const batchSize = options.batchSize ?? 100;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new Error('Invalid file publication reconciliation batch size');
  }
  const cutover = (
    await db.execute<{ phase: string; finalized: boolean }>(sql`
    select phase,finalized_at is not null as finalized from file_cutover_state where id='073fe16'`)
  ).rows;
  if (cutover.length !== 1 || cutover[0]?.phase !== 'finalized' || !cutover[0].finalized) {
    throw new Error('File storage cutover must be finalized before publication reconciliation');
  }
  const result: FilePublicationReconciliationResult = { checked: 0, visible: 0, obsolete: 0 };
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
        await boundLockWaits(tx);
        const locked = (
          await tx.execute<Scope>(sql`
          select id as "profileId",organization_id as "organizationId" from manufacturer_profile
          where id=${scope.profileId} and organization_id=${scope.organizationId} for no key update`)
        ).rows[0];
        if (!locked) return null;
        const visible = await rebuildVerifiedCatalogProjection(tx, locked);
        const publication = (
          await tx.execute<{ generation: string; siteSurveyed: boolean }>(sql`
          select generation::text as generation,site_surveyed as "siteSurveyed"
          from site_survey_publication_state
          where profile_id=${locked.profileId} and organization_id=${locked.organizationId}`)
        ).rows[0];
        if (!publication) throw new Error('Survey publication missing after reconciliation');
        const obsolete = await obsoleteSiteSurveyNotices(tx, locked, publication);
        return { visible, obsolete };
      });
      if (outcome) {
        result.checked++;
        result.visible += Number(outcome.visible);
        result.obsolete += outcome.obsolete;
      }
      cursor = scope.profileId;
    }
  }
}

@Injectable()
export class FilePublicationReconciliationService implements OnApplicationBootstrap {
  private ready = false;
  private completion: Promise<FilePublicationReconciliationResult> | undefined;
  constructor(@Inject(DB) private readonly db: Database) {}

  isReady(): boolean {
    return this.ready;
  }

  reconcileAll(): Promise<FilePublicationReconciliationResult> {
    if (!this.completion) {
      this.completion = reconcileFilePublications(this.db).then((result) => {
        this.ready = true;
        return result;
      });
    }
    return this.completion;
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.reconcileAll();
  }
}
