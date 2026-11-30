import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { catalogFilterSchema, catalogObserverCompanySchema, type CatalogFilter } from '@imbc/contracts';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as s from '../src/database/schema/index.js';
import { QUEUES } from '../src/jobs/queues.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CATALOG_EXPORT_COLUMNS } from '../src/modules/catalog/catalog-export.js';
import { readCatalogExportRows } from '../src/modules/catalog/catalog-export-facts.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { DiligenceService } from '../src/modules/due-diligence/diligence.service.js';
import { profileCandidateRevisions, profileSubmissionRevisions } from '../src/modules/profiles/profile-candidate.js';
import { ProfileReviewService, profileReviewEvidence } from '../src/modules/profiles/profile-review.service.js';
import { ProfileSubmitService } from '../src/modules/profiles/profile-submit.service.js';
import { ProfileTierController, ProfileTierService } from '../src/modules/profiles/profile-tier.service.js';
import { ProfilesService } from '../src/modules/profiles/profiles.service.js';
import { SiteSurveyService } from '../src/modules/site-survey/site-survey.service.js';
import { SiteSurveyPublicationService } from '../src/modules/site-survey/site-survey-publication.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { seedSubmissionProfile, submissionHandlers } from './support/profile-submit.js';

/**
 * Решение владельца 30.11.2026: Tier компании выбирает эксперт IMBC вручную (вместо вычисления по IMBC-19…21),
 * выбор пишется в аудит. Если выбора нет, действует прежнее правило обследования (РЗ-02, IMBC-20).
 */
describe.skipIf(!process.env.TEST_DATABASE_URL)('Ручной Tier компании: запись экспертом, аудит, чтение каталогом', () => {
  vi.setConfig({ hookTimeout: 60_000, testTimeout: 30_000 });
  type Fixture = Awaited<ReturnType<typeof seedSubmissionProfile>>;
  type Kind = 'operator' | 'observer' | 'director' | 'administrator' | 'expert';
  let pool: pg.Pool, appPool: pg.Pool, db: Database, boss: PgBoss, http: HttpStand;
  let review: ProfileReviewService, submit: ProfileSubmitService, tiers: ProfileTierService, catalog: CatalogService;
  let diligence: DiligenceService, surveys: SiteSurveyService;
  const actors = {} as Record<Kind, AuthUser>;
  const role = `profile_tier_${randomUUID().replaceAll('-', '')}`;
  const filter = (f: Record<string, string> = {}): CatalogFilter => catalogFilterSchema.parse(f);
  const ids = (page: { items: { profileId: string }[] }) => page.items.map((item) => item.profileId);

  async function actor(kind: Kind) {
    const type = kind === 'operator' || kind === 'observer' ? kind : 'imbc';
    let org = (await pool.query('select id from organizations where type=$1 limit 1', [type])).rows[0]?.id;
    if (!org) org = (await pool.query('insert into organizations(type,name) values($1,$2) returning id', [type, 'Tier ' + kind])).rows[0].id;
    const email = `${randomUUID()}@tier.local`;
    const a = (await pool.query("insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id", [org, kind, email])).rows[0];
    actors[kind] = { id: a.id, organizationId: org, organizationType: type, role: kind, email, fullName: null, locale: 'en' } as AuthUser;
  }

  /** Настоящие отправка, решения по разделам и итог проверки (как support/verified-fixture), с выбором Tier. */
  async function reviewed(g: Fixture, options: { tier?: 'tier_1' | 'tier_2' | 'tier_3'; reject?: boolean } = {}) {
    const candidates = await profileCandidateRevisions(db, { profileId: g.profile, organizationId: g.org });
    const revisions = await db.select().from(s.sectionRevision).where(eq(s.sectionRevision.organizationId, g.org));
    const sent = await submit.submit(g.actor, {
      operationKey: randomUUID(),
      accuracyConfirmed: true,
      expectedSections: candidates.map((c) => ({ kind: c.kind, revisionId: c.revisionId!, editVersion: revisions.find((r) => r.id === c.revisionId)!.editVersion })),
    });
    await review.take(actors.expert, sent.assignmentId);
    const profile = (await db.select().from(s.manufacturerProfile).where(eq(s.manufacturerProfile.id, g.profile)))[0]!;
    const map = await profileSubmissionRevisions(db, { assignmentId: sent.assignmentId, profileId: g.profile, organizationId: g.org });
    const facts = await profileReviewEvidence(db, { profile, map });
    for (const fact of facts.filter((f) => f.subject.kind !== 'file' && f.subject.kind !== 'section'))
      await review.decide(actors.expert, sent.assignmentId, { subject: fact.subject, outcome: 'verified', comment: null });
    const sections = facts.filter((f) => f.subject.kind === 'section');
    for (const [index, fact] of sections.entries())
      await review.decide(actors.expert, sent.assignmentId, options.reject && index === 0
        ? { subject: fact.subject, outcome: 'rejected', comment: 'Синтетическое замечание' }
        : { subject: fact.subject, outcome: 'verified', comment: null });
    return { assignmentId: sent.assignmentId, result: () => review.submitResult(actors.expert, sent.assignmentId, {}, options.tier) };
  }
  async function green(g: Fixture) {
    const current = await diligence.read({ actor: actors.expert }, g.profile);
    await diligence.override({ actor: actors.expert }, g.profile, { result: 'green', comment: null, reportFileId: null, expectedUpdatedAt: current.record?.updatedAt ?? null });
  }
  async function survey(g: Fixture) {
    const [file] = await db.insert(s.fileObject).values({ organizationId: g.org, purpose: 'site_survey_report', dataClass: 'c_imbc' }).returning();
    await db.insert(s.fileVersion).values({ fileObjectId: file!.id, versionNumber: 1, originalName: 'signed.pdf', byteSize: 1,
      declaredMediaType: 'application/pdf', detectedMediaType: 'application/pdf', checksum: 'fixture', storageKey: randomUUID(),
      storageVerifiedAt: sql`now()`, uploadedBy: actors.expert.id });
    return surveys.create(actors.expert, g.profile, { visitStartedOn: '2020-01-01', visitEndedOn: null, result: 'yes', expiresOn: null, comment: null, reportFileId: file!.id }, randomUUID());
  }
  const selection = async (g: Fixture) =>
    (await pool.query('select tier::text,source,chosen_by as "chosenBy" from profile_tier_selection where profile_id=$1', [g.profile])).rows[0];
  const tierAudits = async (g: Fixture, outcome = 'ok') =>
    (await pool.query("select user_id as \"userId\",organization_id as \"organizationId\",diff from audit_entries where action='tier.edit' and object_id=$1 and outcome=$2 order by at,id", [g.profile, outcome])).rows;
  const exportTier = async (g: Fixture) => {
    const today = (await pool.query("select (current_timestamp at time zone 'Asia/Almaty')::date::text as d")).rows[0].d as string;
    const { rows } = await db.transaction(async (raw) => readCatalogExportRows(raw as unknown as Database, 'visible',
      sql`catalog_visible.profile_id=${g.profile} and catalog_projection_current(catalog_visible.profile_id)`, today, { focal: false, tier3: false }));
    return [...new Set(rows.map((row) => row[CATALOG_EXPORT_COLUMNS.indexOf('profile_tier')]))];
  };

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    for (const kind of ['operator', 'observer', 'director', 'administrator', 'expert'] as const) await actor(kind);
    await pool.query(`create role "${role}" nologin`);
    await applyAppRoleGrants(pool, role);
    boss = new PgBoss({ connectionString: process.env.TEST_DATABASE_URL, schema: 'pgboss_auth_test', supervise: false, schedule: false });
    await boss.start();
    await boss.createQueue(QUEUES.notify);
    await pool.query(`grant usage on schema pgboss_auth_test to "${role}";grant select,insert,update,delete on all tables in schema pgboss_auth_test to "${role}"`);
    appPool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 5 });
    db = drizzle(appPool, { schema: s, casing: 'snake_case' });
    const audit = new AuditService(db);
    review = new ProfileReviewService(appPool, audit, boss);
    submit = new ProfileSubmitService(appPool, audit, boss, submissionHandlers());
    tiers = new ProfileTierService(appPool, audit);
    http = await startHttp({
      controllers: [ProfileTierController],
      providers: [{ provide: ProfileTierService, useValue: tiers }],
      actors,
    });
    catalog = new CatalogService(db, {} as never, audit);
    diligence = new DiligenceService(appPool, audit);
    surveys = new SiteSurveyService(appPool, audit, new SiteSurveyPublicationService());
  });
  afterAll(async () => {
    await http?.close();
    await boss?.stop();
    await appPool?.end();
    if (pool) {
      await pool.query(`drop owned by "${role}";drop role "${role}"`);
      await pool.end();
    }
  });

  it('миграция добавочная: tier_3 последним, прежняя колонка catalog_visible.tier и права роли приложения (NFR-06)', async () => {
    expect((await pool.query('select enum_range(null::profile_tier)::text[] as v')).rows[0].v).toEqual(['tier_1', 'tier_2', 'tier_3']);
    const grants = (await pool.query(`select has_table_privilege($1,'profile_tier_selection','SELECT') as r,
      has_table_privilege($1,'profile_tier_selection','INSERT') as i,has_table_privilege($1,'profile_tier_selection','UPDATE') as u,
      has_table_privilege($1,'profile_tier_selection','DELETE') as d,has_table_privilege($1,'profile_tier_selection','TRUNCATE') as t`, [role])).rows[0];
    expect(grants).toEqual({ r: true, i: true, u: true, d: false, t: false });
    // Профиль без выбора эксперта (прежний клиент шлёт {}) — прежнее вычисленное значение, переноса данных нет.
    const g = await seedSubmissionProfile(pool);
    await (await reviewed(g)).result();
    await green(g);
    expect(await selection(g)).toBeUndefined();
    expect(await tierAudits(g)).toEqual([]);
    expect((await new ProfilesService(db).own(g.org)).tier).toBe('tier_1');
    expect((await catalog.company(g.profile, 'operator', actors.operator) as { tier: string }).tier).toBe('tier_1');
  });

  it('«Одобрить и опубликовать» с Tier 3: выбор, аудит, свой профиль, каталог, счётчики и выгрузка', async () => {
    const g = await seedSubmissionProfile(pool);
    const run = await reviewed(g, { tier: 'tier_3' });
    expect(await run.result()).toMatchObject({ profileStatus: 'verified' });
    expect(await selection(g)).toEqual({ tier: 'tier_3', source: 'initial_review', chosenBy: actors.expert.id });
    expect(await tierAudits(g)).toEqual([{ userId: actors.expert.id, organizationId: g.org, diff: {
      source: 'initial_review', assignmentId: run.assignmentId, selectedBefore: null, selectedAfter: 'tier_3',
      tierBefore: 'tier_1', tierAfter: 'tier_3', siteSurveyed: false } }]);
    const result = (await pool.query("select diff from audit_entries where action='review.submit_result' and object_id=$1", [run.assignmentId])).rows[0];
    expect(result.diff.tier).toBe('tier_3');
    // Свой профиль производителя видит ручной Tier и до видимости в каталоге (IMBC-22, GEN-11).
    expect((await new ProfilesService(db).own(g.org)).tier).toBe('tier_3');
    await green(g);
    // Прежняя сгенерированная колонка для старой версии приложения не меняется.
    expect((await pool.query('select tier::text from catalog_visible where profile_id=$1', [g.profile])).rows[0].tier).toBe('tier_1');
    for (const kind of ['operator', 'observer'] as const) {
      expect(ids(await catalog.search(filter({ tier: 'tier_3' }), 'visible', actors[kind]))).toContain(g.profile);
      expect(ids(await catalog.search(filter({ tier: 'tier_1' }), 'visible', actors[kind]))).not.toContain(g.profile);
    }
    // «Tier 3» прототипа у оператора: уровень компании или продукция Tier 3 (tierMatches).
    expect(ids(await catalog.search(filter({ tier: 'tier_3', productTier3: 'true' }), 'visible', actors.operator))).toContain(g.profile);
    expect(ids(await catalog.search(filter({ productTier3: 'true' }), 'visible', actors.operator))).not.toContain(g.profile);
    const internal = await catalog.search(filter({ tier: 'tier_3' }), 'all', actors.expert);
    expect(internal.items.find((item) => item.profileId === g.profile)?.tier).toBe('tier_3');
    expect((await catalog.company(g.profile, 'operator', actors.operator) as { tier: string }).tier).toBe('tier_3');
    const observerCard = catalogObserverCompanySchema.parse(await catalog.company(g.profile, 'observer', actors.observer));
    expect(observerCard.tier).toBe('tier_3');
    expect(observerCard).not.toHaveProperty('tier3Products');
    expect(observerCard).not.toHaveProperty('focalPoint');
    await expect(catalog.search(filter({ productTier3: 'true' }), 'visible', actors.observer))
      .rejects.toMatchObject({ status: 403, code: 'forbidden' });
    const observerOverview = await catalog.overview(filter(), actors.observer);
    expect(observerOverview.tier.tier_3).toBeGreaterThanOrEqual(1);
    expect(observerOverview).not.toHaveProperty('tier3Manufacturers');
    expect((await catalog.dashboard(filter(), actors.operator)).tier.tier_3).toBeGreaterThanOrEqual(1);
    expect((await catalog.overview(filter(), actors.operator)).tier3Manufacturers).toBeGreaterThanOrEqual(1);
    expect(await exportTier(g)).toEqual(['tier_3']);
  });

  it('возврат первичной анкеты на доработку Tier не записывает, даже если клиент его прислал', async () => {
    const g = await seedSubmissionProfile(pool);
    const run = await reviewed(g, { tier: 'tier_2', reject: true });
    expect(await run.result()).toMatchObject({ profileStatus: 'returned' });
    expect(await selection(g)).toBeUndefined();
    expect(await tierAudits(g)).toEqual([]);
    const result = (await pool.query("select diff from audit_entries where action='review.submit_result' and object_id=$1", [run.assignmentId])).rows[0];
    expect(result.diff).not.toHaveProperty('tier');
    expect((await new ProfilesService(db).own(g.org)).tier).toBeNull();
  });

  it('cannot write a tier through initial review after tier.edit is revoked; the same assignment remains actionable', async () => {
    const g = await seedSubmissionProfile(pool);
    const run = await reviewed(g, {tier:'tier_3'});
    const rule = "role='expert' and action='tier.edit' and data_class='c_imbc' and condition='none'";
    const changed = await pool.query("update policy_rule set effect='deny' where "+rule+" and effect='allow'");
    expect(changed.rowCount).toBe(1);
    try {
      await expect(run.result()).rejects.toMatchObject({status:403});
      expect(await selection(g)).toBeUndefined();
      expect(await tierAudits(g)).toEqual([]);
      expect((await pool.query('select closed_at from review_assignment where id=$1',[run.assignmentId])).rows[0].closed_at).toBeNull();
    } finally {
      await pool.query("update policy_rule set effect='allow' where "+rule);
    }
    await run.result();
    expect((await selection(g)).tier).toBe('tier_3');
  });

  it('«Изменить Tier»: только эксперт IMBC, аудит старого и нового значения, ручной выбор имеет приоритет над обследованием', async () => {
    const g = await seedSubmissionProfile(pool);
    await (await reviewed(g)).result();
    await green(g);
    expect(await tiers.change(actors.expert, g.profile, { tier: 'tier_2' })).toMatchObject({ profileId: g.profile, tier: 'tier_2', selected: 'tier_2', siteSurveyed: false });
    expect(ids(await catalog.search(filter({ tier: 'tier_2' }), 'visible', actors.operator))).toContain(g.profile);
    expect(await exportTier(g)).toEqual(['tier_2']);
    await survey(g);
    // The inspection remains valid even when the expert explicitly chooses Tier 1.
    expect(await tiers.change(actors.expert, g.profile, { tier: 'tier_1' })).toMatchObject({ tier: 'tier_1', selected: 'tier_1', siteSurveyed: true });
    expect((await new ProfilesService(db).own(g.org)).tier).toBe('tier_1');
    expect(await exportTier(g)).toEqual(['tier_1']);
    expect(ids(await catalog.search(filter({ tier: 'tier_1' }), 'visible', actors.operator))).toContain(g.profile);
    expect((await tierAudits(g)).map((row) => row.diff)).toEqual([
      { source: 'manual', selectedBefore: null, selectedAfter: 'tier_2', tierBefore: 'tier_1', tierAfter: 'tier_2', siteSurveyed: false },
      { source: 'manual', selectedBefore: 'tier_2', selectedAfter: 'tier_1', tierBefore: 'tier_2', tierAfter: 'tier_1', siteSurveyed: true },
    ]);
    // GEN-08: сервер отказывает остальным ролям (и производителю) и пишет отказ в аудит.
    for (const kind of ['operator', 'observer', 'director', 'administrator'] as const)
      await expect(tiers.change(actors[kind], g.profile, { tier: 'tier_3' })).rejects.toMatchObject({ status: 403 });
    await expect(tiers.change(g.actor, g.profile, { tier: 'tier_3' })).rejects.toMatchObject({ status: 403 });
    const denied = (await pool.query("select count(*)::int as n from audit_entries where action='tier.edit' and outcome='denied' and object_id='/v1/profiles/:profileId/tier'")).rows[0].n;
    expect(denied).toBeGreaterThanOrEqual(5);
    expect(await selection(g)).toMatchObject({ tier: 'tier_1', source: 'manual' });
    const invalid = await http.send('PUT', `/api/v1/profiles/${g.profile}/tier`, 'expert', { tier: 'Tier 3' });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ code: 'validation', errors: [{ path: 'tier' }] });
    expect(await selection(g)).toMatchObject({ tier: 'tier_1', source: 'manual' });
    await expect(tiers.change(actors.expert, randomUUID(), { tier: 'tier_3' })).rejects.toMatchObject({ status: 404 });
    const draft = await seedSubmissionProfile(pool);
    await expect(tiers.change(actors.expert, draft.profile, { tier: 'tier_3' })).rejects.toMatchObject({ status: 409, code: 'profile_not_verified' });
    expect(await db.select().from(s.profileTierSelection).where(and(eq(s.profileTierSelection.profileId, draft.profile)))).toEqual([]);
  });
});
