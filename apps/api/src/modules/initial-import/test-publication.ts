/**
 * Тестовая публикация профилей начального импорта на стенде (MIG-09/10, решение владельца 01.12.2026).
 *
 * apply переводит черновик начального импорта в проверенную опубликованную редакцию из его текущих данных тем же
 * способом, каким её фиксирует публикация специалиста (profile-submit + profile-review submitResult): файлы и требования
 * фиксируются, рабочие редакции семи разделов становятся проверенными, профиль — verified, каталог пересобирается
 * rebuildVerifiedCatalogProjection (catalog_visible, catalog_replace_projection). Видимость каталога не меняется:
 * красный результат DD оператору и наблюдателю не показывается (OPR-01), IMBC видит все профили.
 *
 * Чего команда не делает (только здесь): назначения проверки, решений эксперта и подтверждения точности нет — их
 * никто не принимал; Tier не выбирается (IMBC-19…21 остаются в силе); заполненность считается честно, не 100.
 * Писем, уведомлений NOT-*, заданий в очереди и новостей нет: курсор новостной ленты ставится на публикуемую редакцию
 * (0115). Каждая публикация отмечена строкой test_publication; revert возвращает в черновик только неизменённые
 * людьми профили. В консоль и журнал — только числа.
 */
import { randomUUID } from 'node:crypto';
import {
  SECTION_KINDS,
  displayCompleteness,
  profileCompleteness,
  sectionCompleteness,
  type SectionKind,
} from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import * as schema from '../../database/schema/index.js';
import { rebuildVerifiedCatalogProjection } from '../due-diligence/catalog-projection.js';
import { revisionOwnedFiles } from '../files/file-owner.js';
import { captureRevisionFileVersions } from '../files/revision-file-snapshot.js';
import { CertificatesHandler } from '../profiles/certificates.handler.js';
import { ContactsHandler } from '../profiles/contacts.handler.js';
import { DocumentsHandler } from '../profiles/documents.handler.js';
import { MainInformationHandler } from '../profiles/main-information.handler.js';
import { PersonnelHandler } from '../profiles/personnel.handler.js';
import { ProductionHandler } from '../profiles/production.handler.js';
import { ProductsHandler } from '../profiles/products.handler.js';
import { validateProfileRevisionGraph, type ExactProfileRevisionMap } from '../profiles/profile-publication-graph.js';
import { copyRevisionContent } from '../profiles/revision-copy.js';
import { defineSectionHandler, type SectionHandler } from '../profiles/section-handler.js';
import {
  captureSubmissionRequirements,
  lockCurrentSubmissionRequirements,
} from '../profiles/submission-requirements.js';

export const TEST_PUBLICATION_NOTE = 'тестовая публикация для приёмки';
export const TEST_PUBLICATION_DECISION = 'решение владельца 01.12.2026';
export const TEST_PUBLICATION_OBJECT = 'test_publication';
export const TEST_PUBLICATION_ACTIONS = {
  applied: 'migration.test_publication_applied',
  reverted: 'migration.test_publication_reverted',
  published: 'profile.test_published',
  unpublished: 'profile.test_unpublished',
} as const;

/** Почему профиль начального импорта не публикуется. */
export const SKIP_REASONS = [
  'not_draft',
  'organization_deleted',
  'archived',
  'review_history',
  'sections_not_draft',
  'edited_by_person',
  'quarter_notice_due',
  'survey_notice_pending',
  'graph_invalid',
  'file_unavailable',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];
/** Почему revert оставляет профиль опубликованным: его изменил человек после тестовой публикации. */
export const KEEP_REASONS = [
  'status_changed',
  'review_started',
  'revisions_changed',
  'edited_by_person',
  'tier_selected',
  'update_confirmed',
] as const;
export type KeepReason = (typeof KEEP_REASONS)[number];
export const DILIGENCE_BUCKETS = ['green', 'amber', 'red', 'none'] as const;
export type DiligenceBucket = (typeof DILIGENCE_BUCKETS)[number];

type Scope = { profileId: string; organizationId: string };
type Counts<K extends string> = Record<K, number>;
const zero = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Counts<K>;
const add = (c: Record<string, number>, k: string, by = 1) => {
  c[k] = (c[k] ?? 0) + by;
};
const sqlState = (error: unknown) => {
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'unknown';
};
const bucket = (result: string | null): DiligenceBucket =>
  result === 'green' || result === 'amber' || result === 'red' ? result : 'none';

class Skip extends Error {
  constructor(readonly reason: SkipReason) {
    super(reason);
  }
}

const handlers = (): Map<SectionKind, SectionHandler> =>
  new Map(
    [
      defineSectionHandler(new MainInformationHandler()),
      defineSectionHandler(new ContactsHandler()),
      defineSectionHandler(new PersonnelHandler()),
      defineSectionHandler(new ProductsHandler()),
      defineSectionHandler(new ProductionHandler()),
      defineSectionHandler(new CertificatesHandler()),
      defineSectionHandler(new DocumentsHandler()),
    ].map((handler) => [handler.kind, handler]),
  );

const database = (pool: pg.Pool) => drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;

/**
 * Профили начального импорта: source migration, связь с пакетом производителей (initial-targets.ts пишет
 * migration_flags.sourceBatchId). Любой статус — чтобы повтор показывал уже опубликованные.
 */
async function importedProfiles(db: Database): Promise<Scope[]> {
  return (
    await db.execute<Scope>(sql`
    select p.id as "profileId",p.organization_id as "organizationId"
    from manufacturer_profile p join organizations o on o.id=p.organization_id and o.type='manufacturer'
    join import_batch b on b.source_kind='manufacturer' and b.id::text=(case when jsonb_typeof(p.migration_flags)='object'
      then p.migration_flags->>'sourceBatchId' end)
    where p.source='migration' and p.migrated
    order by p.id`)
  ).rows;
}

type DraftSection = { id: string; kind: SectionKind; revisionId: string };
type Inspection =
  | { state: 'published' }
  | { state: 'skip'; reason: SkipReason }
  | { state: 'ready'; sections: DraftSection[]; diligence: DiligenceBucket; quarterOn: string | null };

/** Общая проверка plan и apply. apply вызывает её под блокировкой профиля; plan — в транзакции только для чтения. */
async function inspect(tx: Database, scope: Scope, lock: boolean): Promise<Inspection> {
  const p = (
    await tx.execute<{
      status: string;
      marked: boolean;
      deleted: boolean;
      archived: boolean;
      reviewed: boolean;
      catalogued: boolean;
      result: string | null;
      quarterOn: string | null;
      quarterDue: boolean;
      surveyNotice: boolean;
    }>(sql`
    select p.status,
      exists(select 1 from test_publication t where t.profile_id=p.id and t.reverted_at is null) as marked,
      exists(select 1 from admin_organization_deletion d where d.organization_id=p.organization_id) as deleted,
      exists(select 1 from admin_registry_state a where a.profile_id=p.id and a.archived) as archived,
      exists(select 1 from review_assignment r where r.profile_id=p.id) as reviewed,
      exists(select 1 from catalog_visible c where c.profile_id=p.id) as catalogued,
      d.result::text as result,u.current_quarter_on::text as "quarterOn",
      coalesce(u.current_quarter_on<=quarterly_today() or u.response_due_on is not null,false) as "quarterDue",
      exists(select 1 from site_survey_notice_outbox n where n.profile_id=p.id and n.state in ('pending','queued')) as "surveyNotice"
    from manufacturer_profile p
    left join due_diligence_record d on d.profile_id=p.id and d.organization_id=p.organization_id
    left join profile_update_status u on u.profile_id=p.id
    where p.id=${scope.profileId} and p.organization_id=${scope.organizationId}`)
  ).rows[0];
  if (!p) return { state: 'skip', reason: 'not_draft' };
  if (p.marked) return { state: 'published' };
  if (p.status !== 'draft' || p.catalogued) return { state: 'skip', reason: 'not_draft' };
  if (p.deleted) return { state: 'skip', reason: 'organization_deleted' };
  if (p.archived) return { state: 'skip', reason: 'archived' };
  if (p.reviewed) return { state: 'skip', reason: 'review_history' };
  const sections = (
    await tx.execute<{
      id: string;
      kind: SectionKind;
      workingRevisionId: string | null;
      revisionId: string | null;
      frozen: boolean;
      authored: boolean;
    }>(sql`
    select s.id,s.kind,s.working_revision_id as "workingRevisionId",r.id as "revisionId",
      (s.verified_revision_id is not null or s.pending_revision_id is not null) as frozen,
      coalesce(r.author_id is not null,false) as authored
    from profile_section s left join section_revision r on r.id=s.working_revision_id and r.profile_section_id=s.id
      and r.organization_id=s.organization_id and r.state='working'
    where s.profile_id=${scope.profileId} and s.organization_id=${scope.organizationId}
    order by s.id ${lock ? sql`for update of s` : sql``}`)
  ).rows;
  if (
    sections.length !== SECTION_KINDS.length ||
    new Set(sections.map((s) => s.kind)).size !== SECTION_KINDS.length ||
    sections.some((s) => s.frozen || !s.workingRevisionId || !s.revisionId)
  )
    return { state: 'skip', reason: 'sections_not_draft' };
  // A saved draft carries its author: a person's unsent edits are not published on their behalf.
  if (sections.some((s) => s.authored)) return { state: 'skip', reason: 'edited_by_person' };
  // The quarterly tick writes a reminder for a verified profile whose quarter has come (NOT-12): skip those.
  if (p.quarterDue) return { state: 'skip', reason: 'quarter_notice_due' };
  // A deferred survey notice (NOT-11) goes to every operator once the company is visible: not for a test publication.
  if (p.surveyNotice) return { state: 'skip', reason: 'survey_notice_pending' };
  const drafts = sections.map((s) => ({ id: s.id, kind: s.kind, revisionId: s.revisionId! }));
  const revisions = Object.fromEntries(drafts.map((s) => [s.kind, s.revisionId])) as ExactProfileRevisionMap;
  if (!(await validateProfileRevisionGraph(tx, { ...scope, revisions })).valid)
    return { state: 'skip', reason: 'graph_invalid' };
  return { state: 'ready', sections: drafts, diligence: bucket(p.result), quarterOn: p.quarterOn };
}

/** plan: то же условие, что captureRevisionFileVersions, без записи. */
async function filesReady(tx: Database, scope: Scope, revisionId: string): Promise<boolean> {
  const owned = await revisionOwnedFiles(tx, revisionId, scope.organizationId);
  if (owned.some((file) => !file.valid)) return false;
  const ids = [...new Set(owned.map((file) => file.fileObjectId))];
  if (!ids.length) return true;
  const { rows } = await tx.execute<{ ready: boolean }>(sql`
    select count(*)=${ids.length} as ready from file_object o
    join file_version v on v.file_object_id=o.id and v.version_number=(select max(l.version_number) from file_version l where l.file_object_id=o.id)
    where o.id=any(${sql.param(ids)}::uuid[]) and o.organization_id=${scope.organizationId} and o.purge_requested_at is null
      and v.storage_verified_at is not null`);
  return rows[0]?.ready === true;
}

async function completeness(tx: Database, scope: Scope, sections: DraftSection[]) {
  const registry = handlers();
  const values = new Map<SectionKind, number>();
  for (const section of sections)
    values.set(
      section.kind,
      sectionCompleteness(
        await registry
          .get(section.kind)!
          .mandatoryInputs(tx, { ...scope, sectionId: section.id, revisionId: section.revisionId }),
      ).percent,
    );
  const profile = profileCompleteness(
    SECTION_KINDS.map((kind) => ({ kind, available: true, completeness: { percent: values.get(kind)!, missing: [] } })),
  );
  return { sections: values, profile };
}

export interface TestPublicationPlan {
  mode: 'plan';
  importedProfiles: number;
  toPublish: number;
  alreadyPublished: number;
  skipped: Counts<SkipReason>;
  /** Automatic DD result of the profiles to publish: operators and observers see green and amber only (OPR-01). */
  diligence: Counts<DiligenceBucket>;
  visibleToOperators: number;
  /** Earliest quarterly reminder date among them (NOT-12 to the manufacturer and focal point): revert before it. */
  earliestQuarterReminder: string | null;
}

export async function planTestPublication(pool: pg.Pool): Promise<TestPublicationPlan> {
  const db = database(pool);
  const plan: TestPublicationPlan = {
    mode: 'plan',
    importedProfiles: 0,
    toPublish: 0,
    alreadyPublished: 0,
    skipped: zero(SKIP_REASONS),
    diligence: zero(DILIGENCE_BUCKETS),
    visibleToOperators: 0,
    earliestQuarterReminder: null,
  };
  await db.transaction(
    async (tx) => {
      const profiles = await importedProfiles(tx);
      plan.importedProfiles = profiles.length;

      for (const scope of profiles) {
        const found = await inspect(tx, scope, false);
        if (found.state === 'published') plan.alreadyPublished++;
        else if (found.state === 'skip') add(plan.skipped, found.reason);
        else {
          let ready = true;
          for (const section of found.sections) if (!(await filesReady(tx, scope, section.revisionId))) ready = false;
          if (!ready) {
            add(plan.skipped, 'file_unavailable');
            continue;
          }
          plan.toPublish++;
          add(plan.diligence, found.diligence);
          if (found.quarterOn && (!plan.earliestQuarterReminder || found.quarterOn < plan.earliestQuarterReminder))
            plan.earliestQuarterReminder = found.quarterOn;
        }
      }
    },
    { accessMode: 'read only' },
  );
  plan.visibleToOperators = plan.diligence.green + plan.diligence.amber;
  return plan;
}

/** One profile under its lock; the caller owns the transaction (also import-enrichment.ts, revert → enrich → publish). */
export async function publishOne(
  tx: Database,
  scope: Scope,
  runId: string,
  audit: AuditService,
): Promise<{
  outcome: 'published' | 'already_published' | SkipReason;
  diligence?: DiligenceBucket;
  visible?: boolean;
}> {
  await tx.execute(sql`set local lock_timeout = '5s'`);
  const locked = (
    await tx.execute<{
      updateStatus: string | null;
    }>(sql`select update_status::text as "updateStatus" from manufacturer_profile
      where id=${scope.profileId} and organization_id=${scope.organizationId} for no key update`)
  ).rows[0];
  if (!locked) return { outcome: 'not_draft' };
  const found = await inspect(tx, scope, true);
  if (found.state === 'published') return { outcome: 'already_published' };
  if (found.state === 'skip') return { outcome: found.reason };
  const { sections } = found;
  // Same order as a Send: dictionary requirement lock, then the exact revisions.
  const requirements = await lockCurrentSubmissionRequirements(tx);
  await tx.execute(sql`select id from section_revision where id=any(${sql.param(sections.map((s) => s.revisionId))}::uuid[])
    and organization_id=${scope.organizationId} order by id for update`);
  const filled = await completeness(tx, scope, sections);
  const at = new Date();
  for (const section of sections) {
    const context = { ...scope, sectionId: section.id, revisionId: section.revisionId };
    if (section.kind === 'certificates' || section.kind === 'documents')
      await captureSubmissionRequirements(tx, context, requirements[section.kind], at);
    try {
      await captureRevisionFileVersions(tx, {
        sectionRevisionId: section.revisionId,
        organizationId: scope.organizationId,
      });
    } catch (error) {
      if (error instanceof ProblemException) throw new Skip('file_unavailable');
      throw error;
    }
  }
  for (const section of sections) {
    const percent = String(filled.sections.get(section.kind)!);
    await tx.execute(
      sql`update profile_section set working_revision_id=null where id=${section.id} and organization_id=${scope.organizationId}`,
    );
    await tx.execute(sql`update section_revision set state='verified',completeness_percent=${percent}
      where id=${section.revisionId} and organization_id=${scope.organizationId} and state='working'`);
    await tx.execute(sql`update profile_section set verified_revision_id=${section.revisionId},completeness_percent=${percent},updated_at=${at}
      where id=${section.id} and organization_id=${scope.organizationId}`);
  }
  // Freshness fields mirror profile_update_status exactly (quarterly_profile_consistency); the quarter is not moved.
  await tx.execute(sql`update manufacturer_profile p set status='verified',has_pending_changes=false,verified_at=${at},updated_at=${at},
      completeness_percent=${String(filled.profile)},completeness_pct=${displayCompleteness(filled.profile)},
      update_status=coalesce(u.state,'active'),
      quarter_anchor_at=coalesce(u.anchor_on,p.quarter_anchor_at,(p.created_at at time zone 'Asia/Almaty')::date),
      missed_quarters=coalesce(u.missed_quarters,p.missed_quarters),final_notice_due_at=u.response_due_on
    from (select 1) one left join profile_update_status u on u.profile_id=${scope.profileId}
    where p.id=${scope.profileId} and p.organization_id=${scope.organizationId}`);
  const revisions = Object.fromEntries(sections.map((s) => [s.kind, s.revisionId])) as ExactProfileRevisionMap;
  const marker = (
    await tx.execute<{ id: string }>(sql`insert into test_publication
      (profile_id,organization_id,run_id,published_at,verified_at,revisions,update_status_before)
      select p.id,p.organization_id,${runId}::uuid,${at},p.verified_at,${JSON.stringify(revisions)}::jsonb,
        ${locked.updateStatus}::update_status
      from manufacturer_profile p where p.id=${scope.profileId}
      returning id`)
  ).rows[0]!;
  await tx.execute(sql`select test_publication_seed_news_cursor(${marker.id}::uuid)`);
  await audit.record(
    {
      organizationId: scope.organizationId,
      action: TEST_PUBLICATION_ACTIONS.published,
      objectType: 'manufacturer_profile',
      objectId: scope.profileId,
      diff: {
        note: TEST_PUBLICATION_NOTE,
        decision: TEST_PUBLICATION_DECISION,
        runId,
        status: { before: 'draft', after: 'verified' },
        verifiedAfter: revisions,
        completenessPercent: filled.profile,
      },
    },
    tx,
  );
  const visible = await rebuildVerifiedCatalogProjection(tx, scope, undefined, 'projection_only');
  return { outcome: 'published', diligence: found.diligence, visible };
}

export interface TestPublicationApply {
  mode: 'apply';
  runId: string;
  importedProfiles: number;
  published: number;
  alreadyPublished: number;
  skipped: Counts<SkipReason>;
  diligence: Counts<DiligenceBucket>;
  catalogVisible: number;
  failed: Record<string, number>;
}

export async function applyTestPublication(pool: pg.Pool): Promise<TestPublicationApply> {
  const db = database(pool);
  const audit = new AuditService(db);
  const runId = randomUUID();
  const result: TestPublicationApply = {
    mode: 'apply',
    runId,
    importedProfiles: 0,
    published: 0,
    alreadyPublished: 0,
    skipped: zero(SKIP_REASONS),
    diligence: zero(DILIGENCE_BUCKETS),
    catalogVisible: 0,
    failed: {},
  };
  const profiles = await importedProfiles(db);
  result.importedProfiles = profiles.length;
  for (const scope of profiles) {
    try {
      // The profile's state is decided under its lock before any write; a late file refusal rolls the whole profile back.
      const done = await db
        .transaction((tx) => publishOne(tx, scope, runId, audit))
        .catch((error: unknown) => {
          if (error instanceof Skip) return { outcome: error.reason };
          throw error;
        });
      if (done.outcome === 'published') {
        result.published++;
        add(result.diligence, done.diligence!);
        if (done.visible) result.catalogVisible++;
      } else if (done.outcome === 'already_published') result.alreadyPublished++;
      else add(result.skipped, done.outcome);
    } catch (error) {
      // Only SQLSTATE: a database message could quote profile data.
      add(result.failed, sqlState(error));
    }
  }
  await audit.record({
    action: TEST_PUBLICATION_ACTIONS.applied,
    objectType: TEST_PUBLICATION_OBJECT,
    objectId: runId,
    outcome: Object.keys(result.failed).length ? 'failed' : 'ok',
    diff: { note: TEST_PUBLICATION_NOTE, decision: TEST_PUBLICATION_DECISION, ...withoutMode(result) },
  });
  return result;
}

const withoutMode = <T extends { mode: string; runId: string }>(value: T) => {
  const { mode: _mode, runId: _run, ...rest } = value;
  return rest;
};

export type Marker = {
  id: string;
  profileId: string;
  organizationId: string;
  publishedAt: string;
  verifiedAt: string;
  revisions: Record<SectionKind, string>;
  updateStatusBefore: string | null;
  newsCursorSeeded: boolean;
};

/** Изменения людей после тестовой публикации: такой профиль revert оставляет как есть и пересчитывает. */
async function humanChange(
  tx: Database,
  marker: Marker,
  sections: Pick<MarkerSection, 'kind' | 'verified' | 'pending' | 'authored'>[],
): Promise<KeepReason | null> {
  const p = (
    await tx.execute<{ same: boolean; reviewed: boolean; tier: boolean; confirmed: boolean }>(sql`
    select (p.status='verified' and p.verified_at=${marker.verifiedAt}::timestamptz) as same,
      exists(select 1 from review_assignment r where r.profile_id=p.id) as reviewed,
      exists(select 1 from profile_tier_selection t where t.profile_id=p.id) as tier,
      exists(select 1 from update_confirmation c where c.profile_id=p.id and c.confirmed_at>=${marker.publishedAt}::timestamptz) as confirmed
    from manufacturer_profile p where p.id=${marker.profileId}`)
  ).rows[0]!;
  if (!p.same) return 'status_changed';
  if (p.reviewed || sections.some((s) => s.pending)) return 'review_started';
  if (sections.length !== SECTION_KINDS.length || sections.some((s) => s.verified !== marker.revisions[s.kind]))
    return 'revisions_changed';
  if (sections.some((s) => s.authored)) return 'edited_by_person';
  if (p.tier) return 'tier_selected';
  if (p.confirmed) return 'update_confirmed';
  return null;
}

type MarkerSection = {
  id: string;
  kind: SectionKind;
  working: string | null;
  verified: string | null;
  pending: string | null;
  authored: boolean;
};

/**
 * Active test publication of one profile and whether a person changed it since (revert keeps such a profile).
 * With `lock` the profile, marker and sections are locked in revert's order; without it the read fits a read-only plan.
 */
export async function markerState(
  tx: Database,
  markerId: string,
  lock: boolean,
): Promise<{ scope: Scope; marker: Marker; sections: MarkerSection[]; keep: KeepReason | null } | null> {
  const head = (
    await tx.execute<{ profileId: string; organizationId: string }>(sql`
    select profile_id as "profileId",organization_id as "organizationId" from test_publication where id=${markerId}`)
  ).rows[0];
  if (!head) return null;
  const scope = { profileId: head.profileId, organizationId: head.organizationId };
  if (lock)
    await tx.execute(
      sql`select id from manufacturer_profile where id=${scope.profileId} and organization_id=${scope.organizationId} for no key update`,
    );
  const marker = (
    await tx.execute<Marker>(sql`
    select id,profile_id as "profileId",organization_id as "organizationId",published_at::text as "publishedAt",
      verified_at::text as "verifiedAt",revisions,update_status_before::text as "updateStatusBefore",news_cursor_seeded as "newsCursorSeeded"
    from test_publication where id=${markerId} and reverted_at is null ${lock ? sql`for update` : sql``}`)
  ).rows[0];
  if (!marker) return null;
  const sections = (
    await tx.execute<MarkerSection>(sql`
    select s.id,s.kind,s.working_revision_id as working,s.verified_revision_id as verified,s.pending_revision_id as pending,
      coalesce(w.author_id is not null,false) as authored
    from profile_section s left join section_revision w on w.id=s.working_revision_id and w.organization_id=s.organization_id
    where s.profile_id=${scope.profileId} and s.organization_id=${scope.organizationId} order by s.id ${lock ? sql`for update of s` : sql``}`)
  ).rows;
  return { scope, marker, sections, keep: await humanChange(tx, marker, sections) };
}

/** One profile under its lock; the caller owns the transaction (also import-enrichment.ts, revert → enrich → publish). */
export async function revertOne(
  tx: Database,
  markerId: string,
  runId: string,
  audit: AuditService,
): Promise<{ outcome: 'reverted' | 'not_published' | KeepReason }> {
  await tx.execute(sql`set local lock_timeout = '5s'`);
  const state = await markerState(tx, markerId, true);
  if (!state) return { outcome: 'not_published' };
  const { scope, marker, sections, keep } = state;
  if (keep) return { outcome: keep };
  const at = new Date();
  for (const section of sections) {
    // A system draft written after the publication (source refresh, author null) stays the draft.
    if (section.working) {
      await tx.execute(sql`update profile_section set verified_revision_id=null,updated_at=${at}
        where id=${section.id} and organization_id=${scope.organizationId}`);
      continue;
    }
    const source = (
      await tx.execute<{ id: string; origin: string; editVersion: number; completeness: string; next: number }>(sql`
      select r.id,r.origin::text as origin,r.edit_version as "editVersion",r.completeness_percent::text as completeness,
        (select max(x.revision_number)+1 from section_revision x where x.profile_section_id=r.profile_section_id) as next
      from section_revision r where r.id=${section.verified} and r.organization_id=${scope.organizationId}`)
    ).rows[0]!;
    // The same copy a manufacturer's first edit of a published profile makes (DATA-01): the draft gets its data back.
    const working = (
      await tx.execute<{ id: string }>(sql`insert into section_revision
        (profile_section_id,organization_id,revision_number,state,origin,author_id,completeness_percent,edit_version)
      values (${section.id},${scope.organizationId},${source.next},'working',${source.origin}::revision_origin,null,
        ${source.completeness},${source.editVersion}) returning id`)
    ).rows[0]!;
    await copyRevisionContent(tx, section.kind, source.id, working.id, scope.organizationId);
    await tx.execute(sql`update profile_section set working_revision_id=${working.id},verified_revision_id=null,updated_at=${at}
      where id=${section.id} and organization_id=${scope.organizationId}`);
  }
  // update_status keeps the freshness mirror; the pre-publication value returns when the mirror still allows it.
  await tx.execute(sql`update manufacturer_profile p set status='draft',verified_at=null,has_pending_changes=false,updated_at=${at},
      update_status=case when u.profile_id is null or u.state=coalesce(${marker.updateStatusBefore}::update_status,'active')
        then ${marker.updateStatusBefore}::update_status else u.state end
    from (select 1) one left join profile_update_status u on u.profile_id=${scope.profileId}
    where p.id=${scope.profileId} and p.organization_id=${scope.organizationId}`);
  await tx.execute(
    sql`update test_publication set reverted_at=${at},revert_run_id=${runId}::uuid where id=${marker.id}`,
  );
  // Hides: the profile is no longer verified. catalog_visible, its map, facets and Tier 3 products go.
  await rebuildVerifiedCatalogProjection(tx, scope, undefined, 'projection_only');
  if (marker.newsCursorSeeded) await tx.execute(sql`select test_publication_drop_news_cursor(${marker.id}::uuid)`);
  await audit.record(
    {
      organizationId: scope.organizationId,
      action: TEST_PUBLICATION_ACTIONS.unpublished,
      objectType: 'manufacturer_profile',
      objectId: scope.profileId,
      diff: {
        note: TEST_PUBLICATION_NOTE,
        decision: TEST_PUBLICATION_DECISION,
        runId,
        publishedRunMarker: marker.id,
        status: { before: 'verified', after: 'draft' },
        verifiedBefore: marker.revisions,
      },
    },
    tx,
  );
  return { outcome: 'reverted' };
}

export interface TestPublicationRevert {
  mode: 'revert';
  runId: string;
  published: number;
  reverted: number;
  /** Changed by a person after the test publication: left as is (and counted). */
  kept: Counts<KeepReason>;
  failed: Record<string, number>;
}

export async function revertTestPublication(pool: pg.Pool): Promise<TestPublicationRevert> {
  const db = database(pool);
  const audit = new AuditService(db);
  const runId = randomUUID();
  const result: TestPublicationRevert = {
    mode: 'revert',
    runId,
    published: 0,
    reverted: 0,
    kept: zero(KEEP_REASONS),
    failed: {},
  };
  const markers = (
    await db.execute<{ id: string }>(sql`select id from test_publication where reverted_at is null order by profile_id`)
  ).rows;
  result.published = markers.length;
  for (const { id } of markers) {
    try {
      // A kept profile is decided under its lock before any write.
      const done = await db.transaction((tx) => revertOne(tx, id, runId, audit));
      if (done.outcome === 'reverted') result.reverted++;
      else if (done.outcome !== 'not_published') add(result.kept, done.outcome);
    } catch (error) {
      add(result.failed, sqlState(error));
    }
  }
  await audit.record({
    action: TEST_PUBLICATION_ACTIONS.reverted,
    objectType: TEST_PUBLICATION_OBJECT,
    objectId: runId,
    outcome: Object.keys(result.failed).length ? 'failed' : 'ok',
    diff: { note: TEST_PUBLICATION_NOTE, decision: TEST_PUBLICATION_DECISION, ...withoutMode(result) },
  });
  return result;
}
