import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { catalogFilterSchema } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { ProblemException } from '../src/common/problem.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { importEnrichCli } from '../src/import-enrich-cli.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { ASSESSMENT_ACTION, ASSESSMENT_MARKER } from '../src/modules/initial-import/imbc-assessment-workbook.js';
import { InitialImportService } from '../src/modules/initial-import/initial-import.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { fixtureWorkbook, inline, numeric } from './support/initial-workbook.js';
import { nativeContext } from './support/native-cohort.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// «Оценка IMBC» (просьба IMBC 03.12.2026, B12; решение команды 05.12.2026), MIG-09, OPR-01, GEN-08:
// `import-enrich assessment` загружает историческую оценку из столбца AA книги аналитика — только владелец таблицы, одно
// событие журнала, без писем и уведомлений, повтор ничего не меняет, правку человека и оценку SME не трогает; «Обзор»
// считает только видимые компании, отбор по диапазону — только роли IMBC. Только выдуманные компании.
const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('«Оценка IMBC»: история из книги аналитика и «Обзор» (B12, MIG-09, OPR-01)', () => {
  vi.setConfig({ testTimeout: 180000, hookTimeout: 300000 });
  type Staff = 'operator' | 'observer' | 'expert' | 'director' | 'administrator';
  const actors = {} as Record<Staff, AuthUser>;
  const role = 'imbc_assessment_' + randomUUID().replaceAll('-', '');
  const password = randomUUID();
  let pool: pg.Pool;
  let db: Database;
  let appUrl: string;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  /**
   * attached: видна, обследование 05.03.2025 совпадает с датой книги; alone: видна, обследований нет; draft: не
   * опубликована, без дат, два значения; hidden: красный DD; scored: видна, у её обследования уже есть оценка SME.
   */
  const kinds = ['attached', 'alone', 'draft', 'hidden', 'scored'] as const;
  type Kind = (typeof kinds)[number];
  const company = {} as Record<Kind, { profile: string; org: string; bin: string; survey?: string }>;
  const missingBin = '990000000002';
  const owner = { DATABASE_URL: '' };
  const app = { DATABASE_URL: '' };

  async function staff(kind: Staff) {
    const type = kind === 'operator' || kind === 'observer' ? kind : 'imbc';
    let org = (await pool.query<{ id: string }>('select id from organizations where type=$1 limit 1', [type])).rows[0]?.id;
    if (!org)
      org = (await pool.query<{ id: string }>('insert into organizations(type,name) values($1,$2) returning id', [type, 'QA ' + kind])).rows[0]!.id;
    const email = `${randomUUID()}@assessment.local`;
    const account = (
      await pool.query<{ id: string }>(
        "insert into user_accounts(organization_id,role,state,email,full_name) values($1,$2,'active',$3,$4) returning id",
        [org, kind, email, 'QA ' + kind],
      )
    ).rows[0]!;
    actors[kind] = { id: account.id, organizationId: org, organizationType: type, role: kind, email, fullName: null, locale: 'en' } as AuthUser;
  }
  /** Книга формы аналитика: БИН в D, визит в X, даты в Y, оценка (доля) в AA. */
  const book = (rows: { bin: string; aa: string; x?: string; y?: string; text?: boolean }[]) =>
    fixtureWorkbook(
      'manufacturer',
      rows.map(
        (r, i) =>
          inline(`C${i + 2}`, 'Invented company ' + i) +
          inline(`D${i + 2}`, r.bin) +
          inline(`X${i + 2}`, r.x ?? 'Yes') +
          (r.y ? inline(`Y${i + 2}`, r.y) : '') +
          (r.text ? inline(`AA${i + 2}`, r.aa) : numeric(`AA${i + 2}`, r.aa)),
      ),
    );
  const stored = async () =>
    Object.fromEntries(
      (
        await pool.query<{ profile_id: string; percent: number; source: string; survey_record_id: string | null; visit_on: string | null; source_reference: string | null; updated_at: Date }>(
          'select profile_id,percent::float8 as percent,source,survey_record_id,visit_on::text as visit_on,source_reference,updated_at from imbc_assessment order by profile_id,source',
        )
      ).rows.map((r) => [r.profile_id + ':' + r.source, r]),
    );
  const events = async () =>
    (await pool.query<{ diff: Record<string, unknown>; user_id: string | null }>('select diff,user_id from audit_entries where action=$1 order by at,id', [ASSESSMENT_ACTION])).rows;
  async function tableCounts() {
    const tables = (
      await pool.query<{ name: string }>(`select quote_ident(schemaname)||'.'||quote_ident(tablename) as name
        from pg_tables where schemaname not in ('pg_catalog','information_schema') order by 1`)
    ).rows;
    const out: Record<string, number> = {};
    for (const { name } of tables) out[name] = Number((await pool.query(`select count(*) as n from ${name}`)).rows[0].n);
    return out;
  }
  const changedTables = (before: Record<string, number>, after: Record<string, number>) =>
    [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).sort();
  const filter = (q: Record<string, unknown> = {}) => catalogFilterSchema.parse(q);

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
    for (const kind of ['operator', 'observer', 'expert', 'director', 'administrator'] as const) await staff(kind);
    workflow = await createVerifiedFixtureWorkflow(pool);
    for (const kind of kinds) {
      const g = await seedSubmissionProfile(pool);
      if (kind !== 'draft') await workflow.verify(g);
      if (kind === 'hidden') await workflow.red!(g);
      else if (kind !== 'draft') await workflow.green(g);
      const { bin } = (await pool.query<{ bin: string }>('select bin from organizations where id=$1', [g.org])).rows[0]!;
      company[kind] = { profile: g.profile, org: g.org, bin };
      if (kind === 'attached') company[kind].survey = (await workflow.addSurvey(g, null, '2025-03-05')).id;
      if (kind === 'scored') {
        company[kind].survey = (await workflow.addSurvey(g, null, '2025-06-01')).id;
        // The SME already assessed that visit (0122 trigger: the assessor's own expert record).
        await pool.query(
          `insert into imbc_assessment(profile_id,organization_id,survey_record_id,percent,source,recorded_by) values($1,$2,$3,55,'expert',$4)`,
          [g.profile, g.org, company[kind].survey, workflow.expert.id],
        );
      }
    }
    const staged = await new InitialImportService(pool, new AuditService(db)).stage(
      actors.expert,
      'manufacturer',
      'invented-assessment.xlsx',
      book([
        { bin: company.attached.bin, aa: '0.85', y: '05.03.2025' },
        { bin: company.alone.bin, aa: '0.4', y: '01.10.2024' },
        { bin: company.draft.bin, aa: '0.6', x: 'No' },
        { bin: company.draft.bin, aa: '0.7', x: 'No' },
        { bin: company.hidden.bin, aa: '0.2', y: '15.01.2024' },
        { bin: company.scored.bin, aa: '0.9', y: '01.06.2025' },
        { bin: missingBin, aa: '0.5', y: '02.02.2024' },
        { bin: company.alone.bin, aa: '-', text: true },
        { bin: company.alone.bin, aa: '1.5' },
      ]),
    );
    expect(staged.rows).toBe(9);
    await pool.query(`create role ${pg.escapeIdentifier(role)} login password '${password}'`);
    await applyAppRoleGrants(pool, role);
    const url = new URL(nativeContext().connectionString);
    owner.DATABASE_URL = url.href;
    url.username = role;
    url.password = password;
    appUrl = url.href;
    app.DATABASE_URL = appUrl;
  });
  afterAll(async () => {
    await workflow?.close();
    await pool?.query(`drop owned by ${pg.escapeIdentifier(role)}`).catch(() => undefined);
    await pool?.query(`drop role if exists ${pg.escapeIdentifier(role)}`).catch(() => undefined);
    await pool?.end();
  });

  it('роль приложения: plan и apply отказаны; историческую оценку не вставить, оценки не изменить и не удалить', async () => {
    for (const mode of ['plan', 'apply'] as const)
      await expect(importEnrichCli(['assessment', mode], app)).rejects.toThrow('database_owner_required');
    const check = new pg.Client({ connectionString: appUrl });
    await check.connect();
    try {
      await expect(check.query('select profile_id,percent from imbc_assessment_current')).resolves.toBeDefined();
      await expect(
        check.query(`insert into imbc_assessment(profile_id,organization_id,visit_on,percent,source,source_reference) values($1,$2,'2024-01-01',50,'analyst_workbook','x')`, [
          company.alone.profile,
          company.alone.org,
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      // An expert row only on the assessor's own expert survey record.
      await expect(
        check.query(`insert into imbc_assessment(profile_id,organization_id,survey_record_id,percent,source,recorded_by) values($1,$2,$3,50,'expert',$4)`, [
          company.attached.profile,
          company.attached.org,
          company.attached.survey,
          actors.expert.id,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(check.query('update imbc_assessment set percent=1 where false')).rejects.toMatchObject({ code: '42501' });
      await expect(check.query('delete from imbc_assessment where false')).rejects.toMatchObject({ code: '42501' });
    } finally {
      await check.end();
    }
  });

  it('plan только читает и печатает числа: книга, найдено, куда ляжет оценка, видимые по диапазонам', async () => {
    const before = await tableCounts();
    const plan = await importEnrichCli(['assessment', 'plan'], owner);
    expect(changedTables(before, await tableCounts())).toEqual([]);
    expect(plan).toMatchObject({
      mode: 'assessment-plan',
      source: 'import_row',
      rules: { column: 'AA', scale: 'fraction', pick: 'latest_visit' },
      book: { rowsWithValue: 9, nonNumeric: 1, outOfRange: 1, invalidBin: 0, bins: 6, multipleValues: 1, withVisitYes: 5, withoutVisitDate: 1 },
      database: {
        found: 5,
        notFound: 1,
        published: 4,
        visibleToOperators: 3,
        attachedByImportLink: 0,
        attachedByVisitDate: 2,
        standaloneWithVisitDate: 2,
        standaloneWithImportDate: 1,
      },
      changes: { inserted: 4, updated: 0, unchanged: 0, keptOtherSource: 1, keptPersonChange: 0, notFound: 1 },
      // attached 85 (80–100), alone 40 (40–60), scored — оценка SME 55 (40–60); красный DD и черновик не видны.
      visibleAfter: { assessed: 3, byBand: { '0-20': 0, '20-40': 0, '40-60': 2, '60-80': 0, '80-100': 1 } },
    });
    const text = JSON.stringify(plan);
    for (const k of kinds) expect(text).not.toContain(company[k].bin);
    expect(text).not.toContain(missingBin);
    expect(text).not.toMatch(/Invented/);
  });

  it('apply: к обследованию той же даты или отдельно с датой визита либо импорта; одно событие журнала, без уведомлений; повтор ничего не меняет', async () => {
    const before = await tableCounts();
    const applied = await importEnrichCli(['assessment', 'apply'], owner);
    expect(applied).toMatchObject({ mode: 'assessment-apply', changes: { inserted: 4, keptOtherSource: 1, notFound: 1 } });
    const changed = changedTables(before, await tableCounts());
    expect(changed).toEqual(['public.audit_entries', 'public.imbc_assessment']);
    const rows = await stored();
    expect(rows[company.attached.profile + ':analyst_workbook']).toMatchObject({ percent: 85, survey_record_id: company.attached.survey, visit_on: null });
    expect(rows[company.alone.profile + ':analyst_workbook']).toMatchObject({ percent: 40, survey_record_id: null, visit_on: '2024-10-01' });
    const day = (await pool.query("select (started_at at time zone 'Asia/Almaty')::date::text d from import_batch order by started_at desc limit 1")).rows[0].d;
    expect(rows[company.draft.profile + ':analyst_workbook']).toMatchObject({ percent: 70, survey_record_id: null, visit_on: day });
    expect(rows[company.hidden.profile + ':analyst_workbook']).toMatchObject({ percent: 20, visit_on: '2024-01-15' });
    expect(rows[company.scored.profile + ':analyst_workbook']).toBeUndefined();
    expect(rows[company.scored.profile + ':expert']).toMatchObject({ percent: 55 });
    expect(rows[company.alone.profile + ':analyst_workbook']!.source_reference).toMatch(new RegExp(`^${ASSESSMENT_MARKER} percent=40\\.0 source=[0-9a-f]{16}$`));
    const [event] = await events();
    expect(await events()).toHaveLength(1);
    expect(event!.user_id).toBeNull();
    expect(event!.diff).toMatchObject({ changes: { inserted: 4 }, database: { found: 5, visibleToOperators: 3 } });
    for (const k of kinds) expect(JSON.stringify(event!.diff)).not.toContain(company[k].bin);

    const stamp = await stored();
    expect(await importEnrichCli(['assessment', 'apply'], owner)).toMatchObject({ changes: { inserted: 0, updated: 0, unchanged: 4, keptOtherSource: 1 } });
    expect(await stored()).toEqual(stamp);
    expect(await events()).toHaveLength(2);
  });

  it('новая книга обновляет свои нетронутые оценки; правку человека не трогает; правило выбора — параметр', async () => {
    // A person corrected one historical value after the load.
    await pool.query("update imbc_assessment set percent=45,updated_at=now() where profile_id=$1 and source='analyst_workbook'", [company.alone.profile]);
    const { writeFile, mkdtemp, rm } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'imbc-assessment-'));
    try {
      await writeFile(
        join(dir, 'book.xlsx'),
        book([
          { bin: company.attached.bin, aa: '0.9', y: '05.03.2025' },
          { bin: company.alone.bin, aa: '0.5', y: '01.10.2024' },
          { bin: company.draft.bin, aa: '0.6', x: 'No' },
          { bin: company.draft.bin, aa: '0.7', x: 'No' },
        ]),
      );
      const args = ['assessment', 'apply', '--book', join(dir, 'book.xlsx'), '--pick', 'min'];
      expect(await importEnrichCli(args, owner)).toMatchObject({
        source: 'book',
        rules: { pick: 'min' },
        changes: { inserted: 0, updated: 2, unchanged: 0, keptPersonChange: 1 },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const rows = await stored();
    expect(rows[company.attached.profile + ':analyst_workbook']).toMatchObject({ percent: 90 });
    expect(rows[company.alone.profile + ':analyst_workbook']).toMatchObject({ percent: 45 });
    expect(rows[company.draft.profile + ':analyst_workbook']).toMatchObject({ percent: 60 });
    expect(await events()).toHaveLength(3);
  });

  it('«Обзор»: распределение видят все роли «Обзора»; отбор по диапазону — только роли IMBC; проценты в ответ не попадают', async () => {
    const catalog = new CatalogService(db, {} as never, new AuditService(db));
    const bands = { '0-20': 0, '20-40': 0, '40-60': 2, '60-80': 0, '80-100': 1 };
    for (const reader of ['operator', 'observer', 'director', 'administrator'] as const) {
      const overview = await catalog.overview(filter(), actors[reader], 'en');
      expect(overview.assessment, reader).toEqual({ assessed: 3, bands });
      expect(JSON.stringify(overview.assessment)).not.toMatch(/45|55|90/);
    }
    expect((await catalog.smeOverview(filter(), actors.expert, 'en')).assessment).toEqual({ assessed: 3, bands });
    for (const reader of ['operator', 'observer'] as const) {
      await expect(catalog.overview(filter({ assessment: '40-60' }), actors[reader], 'en')).rejects.toSatisfy(
        (e: unknown) => e instanceof ProblemException && e.getStatus() === 403,
      );
      await expect(catalog.search(filter({ assessment: '40-60' }), 'visible', actors[reader])).rejects.toSatisfy(
        (e: unknown) => e instanceof ProblemException && e.getStatus() === 403,
      );
    }
    const chosen = await catalog.overview(filter({ assessment: '40-60' }), actors.director, 'en');
    expect(chosen).toMatchObject({ total: 2, assessment: { assessed: 2, bands: { ...bands, '80-100': 0 } } });
    expect((await catalog.smeOverview(filter({ assessment: '80-100,20-40' }), actors.expert, 'en')).total).toBe(1);
    expect((await catalog.search(filter({ assessment: '80-100', register: 'published' }), 'all', actors.director)).total).toBe(1);
  });
});
