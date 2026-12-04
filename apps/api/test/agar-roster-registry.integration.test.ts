import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { catalogFilterSchema } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { importEnrichCli } from '../src/import-enrich-cli.js';
import { AgarRosterService } from '../src/modules/agar-cdp/agar-roster.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { AGAR_ROSTER_ACTION, AGAR_ROSTER_MARKER } from '../src/modules/initial-import/agar-roster-workbook.js';
import { InitialImportService } from '../src/modules/initial-import/initial-import.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { fixtureWorkbook, inline } from './support/initial-workbook.js';
import { nativeContext } from './support/native-cohort.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// IMBC-23/24, OP-01, OPR-01, MIG-09/10, GEN-08; SME comment 03.12.2026, owner's decision 04.12.2026:
// `import-enrich agar-roster` loads the AGAR/CDP programme roster from column AF of the analyst's workbook (owner only,
// one audit event, no notifications, repeat changes nothing, a new source updates its own rows), and the AGAR/CDP
// register reads the roster of all companies for the SME and the IMBC General Director only. Invented companies only.
const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('AGAR/CDP: участники из книги и реестр (IMBC-23/24, OP-01)', () => {
  vi.setConfig({ testTimeout: 180000, hookTimeout: 300000 });
  type Staff = 'operator' | 'expert' | 'director' | 'administrator';
  const actors = {} as Record<Staff, AuthUser>;
  const role = 'agar_roster_' + randomUUID().replaceAll('-', '');
  const password = randomUUID();
  const year = 2026;
  let pool: pg.Pool;
  let appPool: pg.Pool;
  let db: Database;
  let appUrl: string;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  /** visible: published, green; hidden: published, red DD; draft: not published; other: row of the owner's CSV. */
  const kinds = ['recommended', 'implementation', 'hidden', 'draft', 'other'] as const;
  type Kind = (typeof kinds)[number];
  const company = {} as Record<Kind, { profile: string; org: string; bin: string }>;
  const missingBin = '990000000001';
  const statusText: Record<Kind, string> = {
    recommended: 'Completed – Recommended',
    implementation: 'Completed - Implementation in Progress',
    hidden: 'Shortlisted – Pre-CDP Stage',
    draft: 'Engagements started.\nManufacturer disengaged from CDP activities.',
    other: 'Completed - Recommended',
  };
  const owner = { DATABASE_URL: '' };
  const app = { DATABASE_URL: '' };

  async function staff(kind: Staff) {
    const type = kind === 'operator' ? kind : 'imbc';
    let org = (await pool.query<{ id: string }>('select id from organizations where type=$1 limit 1', [type])).rows[0]?.id;
    if (!org)
      org = (
        await pool.query<{ id: string }>('insert into organizations(type,name) values($1,$2) returning id', [type, 'QA ' + kind])
      ).rows[0]!.id;
    const email = `${randomUUID()}@agar-roster.local`;
    const account = (
      await pool.query<{ id: string }>(
        "insert into user_accounts(organization_id,role,state,email,full_name) values($1,$2,'active',$3,$4) returning id",
        [org, kind, email, 'QA ' + kind],
      )
    ).rows[0]!;
    actors[kind] = { id: account.id, organizationId: org, organizationType: type, role: kind, email, fullName: null, locale: 'en' } as AuthUser;
  }
  /** A workbook of the analyst's form: BIN in D, AGAR/CDP status in AF; two product rows for one company. */
  const book = (rows: { bin: string; status: string }[]) =>
    fixtureWorkbook(
      'manufacturer',
      rows.map((r, i) => inline(`C${i + 2}`, 'Invented company ' + i) + inline(`D${i + 2}`, r.bin) + inline(`AF${i + 2}`, r.status)),
    );
  const roster = async () =>
    Object.fromEntries(
      (
        await pool.query<{ profile_id: string; status: string; source_reference: string | null }>(
          'select profile_id,status,source_reference from agar_program_participant where program_year=$1',
          [year],
        )
      ).rows.map((r) => [r.profile_id, r]),
    );
  const events = async () =>
    (await pool.query<{ diff: Record<string, unknown>; user_id: string | null }>(
      'select diff,user_id from audit_entries where action=$1 order by at,id',
      [AGAR_ROSTER_ACTION],
    )).rows;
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

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
    for (const kind of ['operator', 'expert', 'director', 'administrator'] as const) await staff(kind);
    workflow = await createVerifiedFixtureWorkflow(pool);
    for (const kind of kinds) {
      const g = await seedSubmissionProfile(pool);
      if (kind !== 'draft') await workflow.verify(g);
      if (kind === 'hidden') await workflow.red!(g);
      else if (kind !== 'draft') await workflow.green(g);
      const { bin } = (await pool.query<{ bin: string }>('select bin from organizations where id=$1', [g.org])).rows[0]!;
      company[kind] = { profile: g.profile, org: g.org, bin };
    }
    // An approved owner CSV already listed one company with another status: the workbook command never overrides it.
    await pool.query(
      "insert into agar_program_participant(program_year,profile_id,status,source_reference) values($1,$2,'under_assessment','Approved decision 7/2026')",
      [year, company.other.profile],
    );
    const staged = await new InitialImportService(pool, new AuditService(db)).stage(
      actors.expert,
      'manufacturer',
      'invented-agar.xlsx',
      book([
        ...kinds.map((k) => ({ bin: company[k].bin, status: statusText[k] })),
        { bin: company.recommended.bin, status: 'Completed - Recommended' },
        { bin: missingBin, status: 'Shortlisted – Pre-CDP Stage' },
      ]),
    );
    expect(staged.rows).toBe(7);
    await pool.query(`create role ${pg.escapeIdentifier(role)} login password '${password}'`);
    await applyAppRoleGrants(pool, role);
    const url = new URL(nativeContext().connectionString);
    owner.DATABASE_URL = url.href;
    url.username = role;
    url.password = password;
    appUrl = url.href;
    app.DATABASE_URL = appUrl;
    appPool = new pg.Pool({ connectionString: appUrl, max: 2 });
  });
  afterAll(async () => {
    await appPool?.end();
    await workflow?.close();
    await pool?.query(`drop owned by ${pg.escapeIdentifier(role)}`).catch(() => undefined);
    await pool?.query(`drop role if exists ${pg.escapeIdentifier(role)}`).catch(() => undefined);
    await pool?.end();
  });

  it('роль приложения: plan и apply отказаны, состав не меняется; дата изменения читается, метка источника — нет', async () => {
    for (const mode of ['plan', 'apply'] as const)
      await expect(importEnrichCli(['agar-roster', mode, '--year', String(year)], app)).rejects.toThrow('database_owner_required');
    expect(Object.keys(await roster())).toEqual([company.other.profile]);
    const check = new pg.Client({ connectionString: appUrl });
    await check.connect();
    try {
      await expect(check.query('select program_year,profile_id,status,updated_at from agar_program_participant')).resolves.toBeDefined();
      await expect(check.query('select source_reference from agar_program_participant')).rejects.toMatchObject({ code: '42501' });
      await expect(check.query("update agar_program_participant set status='ceased' where false")).rejects.toMatchObject({ code: '42501' });
    } finally {
      await check.end();
    }
  });

  it('plan только читает и печатает числа: по статусам, найдено, опубликовано, видно оператору', async () => {
    const before = await tableCounts();
    const plan = await importEnrichCli(['agar-roster', 'plan', '--year', String(year)], owner);
    expect(changedTables(before, await tableCounts())).toEqual([]);
    expect(plan).toMatchObject({
      mode: 'agar-roster-plan',
      year,
      source: 'import_row',
      book: {
        rowsWithStatus: 7,
        bins: 6,
        invalidBin: 0,
        unmappedStatus: 0,
        conflictingStatuses: 0,
        byStatus: { recommendations_issued: 2, in_implementation: 1, under_assessment: 2, ceased: 1 },
      },
      database: {
        found: 5,
        notFound: 1,
        published: 4,
        visibleToOperators: 3,
        visibleByStatus: { recommendations_issued: 2, in_implementation: 1, under_assessment: 0, ceased: 0 },
      },
      changes: { inserted: 4, updated: 0, unchanged: 0, keptOtherSource: 1, keptPersonChange: 0, notFound: 1, missingFromSource: 0, removed: 0 },
      rosterAfter: {
        total: 5,
        byStatus: { recommendations_issued: 1, in_implementation: 1, under_assessment: 2, ceased: 1 },
        visibleToOperators: 3,
        visibleByStatus: { recommendations_issued: 1, in_implementation: 1, under_assessment: 1, ceased: 0 },
      },
    });
    const text = JSON.stringify(plan);
    for (const k of kinds) expect(text).not.toContain(company[k].bin);
    expect(text).not.toContain(missingBin);
    expect(text).not.toMatch(/Invented|Approved|Completed|Shortlisted/);
  });

  it('apply: одна транзакция, одно событие журнала с числами, без писем и уведомлений; повтор ничего не меняет', async () => {
    const before = await tableCounts();
    const applied = await importEnrichCli(['agar-roster', 'apply', '--year', String(year)], owner);
    expect(applied).toMatchObject({ mode: 'agar-roster-apply', changes: { inserted: 4, keptOtherSource: 1, notFound: 1 } });
    const changed = changedTables(before, await tableCounts());
    expect(changed).toEqual(expect.arrayContaining(['public.agar_program_participant', 'public.audit_entries']));
    expect(changed.filter((t) => !t.startsWith('public.') || /notification|notice|news|outbox|mail|subscription|export|digest|job/.test(t))).toEqual([]);
    const rows = await roster();
    expect(rows[company.recommended.profile]).toMatchObject({ status: 'recommendations_issued' });
    expect(rows[company.implementation.profile]).toMatchObject({ status: 'in_implementation' });
    expect(rows[company.hidden.profile]).toMatchObject({ status: 'under_assessment' });
    expect(rows[company.draft.profile]).toMatchObject({ status: 'ceased' });
    expect(rows[company.other.profile]).toEqual({ profile_id: company.other.profile, status: 'under_assessment', source_reference: 'Approved decision 7/2026' });
    expect(rows[company.draft.profile]!.source_reference).toMatch(new RegExp(`^${AGAR_ROSTER_MARKER} status=ceased source=[0-9a-f]{16}$`));
    const [event] = await events();
    expect(await events()).toHaveLength(1);
    expect(event!.user_id).toBeNull();
    expect(event!.diff).toMatchObject({ year, changes: { inserted: 4 }, database: { found: 5, visibleToOperators: 3 } });
    for (const k of kinds) expect(JSON.stringify(event!.diff)).not.toContain(company[k].bin);
    // The operator's overview counts only visible participants (OPR-01): red DD and draft are not in it.
    const catalog = new CatalogService(db, {} as never, new AuditService(db));
    const overview = (await catalog.overview(catalogFilterSchema.parse({ agarYear: year }), actors.operator)) as unknown as {
      agar: { year: number; total: number; counts: Record<string, number> };
    };
    expect(overview.agar).toMatchObject({ year, total: 3, counts: { recommendations_issued: 1, in_implementation: 1, under_assessment: 1, ceased: 0 } });

    const stamp = await pool.query('select profile_id,updated_at from agar_program_participant order by profile_id');
    const repeat = await importEnrichCli(['agar-roster', 'apply', '--year', String(year)], owner);
    expect(repeat).toMatchObject({ changes: { inserted: 0, updated: 0, unchanged: 4, keptOtherSource: 1 } });
    expect((await pool.query('select profile_id,updated_at from agar_program_participant order by profile_id')).rows).toEqual(stamp.rows);
    expect(await events()).toHaveLength(2);
  });

  it('новый источник и новое сопоставление обновляют свои записи; правку SME и чужую запись не трогают; --prune убирает отсутствующих', async () => {
    // A person changed one status after the command (as an SME assessment decision does, 0089).
    await pool.query("update agar_program_participant set status='in_implementation' where program_year=$1 and profile_id=$2", [
      year,
      company.hidden.profile,
    ]);
    const updated = book([
      { bin: company.recommended.bin, status: 'Completed - Implementation in Progress' },
      { bin: company.hidden.bin, status: 'Completed - Recommended' },
      { bin: company.draft.bin, status: 'Engagements started. No SME currently to address CDP per commodity type.' },
      { bin: company.other.bin, status: 'Completed - Recommended' },
    ]);
    const { writeFile, mkdtemp, rm } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = await mkdtemp(join(tmpdir(), 'agar-roster-'));
    try {
      await writeFile(join(dir, 'book.xlsx'), updated);
      // The owner moves «No SME currently» to under assessment instead of ceased.
      await writeFile(
        join(dir, 'map.json'),
        JSON.stringify([
          { match: 'completed - recommended', status: 'recommendations_issued' },
          { match: 'implementation in progress', status: 'in_implementation' },
          { match: 'no sme currently', status: 'under_assessment' },
          { match: 'disengaged', status: 'ceased' },
        ]),
      );
      const args = ['agar-roster', 'plan', '--year', String(year), '--book', join(dir, 'book.xlsx'), '--map', join(dir, 'map.json')];
      expect(await importEnrichCli(args, owner)).toMatchObject({
        source: 'book',
        changes: { inserted: 0, updated: 2, unchanged: 0, keptOtherSource: 1, keptPersonChange: 1, missingFromSource: 1, removed: 0 },
      });
      const applied = await importEnrichCli([...args.slice(0, 1), 'apply', ...args.slice(2), '--prune'], owner);
      expect(applied).toMatchObject({ prune: true, changes: { updated: 2, keptPersonChange: 1, missingFromSource: 1, removed: 1 } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    const rows = await roster();
    expect(rows[company.recommended.profile]).toMatchObject({ status: 'in_implementation' });
    expect(rows[company.draft.profile]).toMatchObject({ status: 'under_assessment' });
    expect(rows[company.hidden.profile]).toMatchObject({ status: 'in_implementation' });
    expect(rows[company.other.profile]).toMatchObject({ status: 'under_assessment', source_reference: 'Approved decision 7/2026' });
    expect(rows[company.implementation.profile]).toBeUndefined();
    expect(await events()).toHaveLength(3);
  });

  it('реестр: SME и ГД видят всех участников с датой изменения; сводка, фильтры, поиск; оператор и администратор — 403', async () => {
    const service = new AgarRosterService(appPool, new AuditService(drizzle(appPool, { schema, casing: 'snake_case' }) as unknown as Database));
    for (const reader of [actors.expert, actors.director]) {
      const page = await service.participants(reader, { year: String(year) }, null);
      expect(page).toMatchObject({
        year,
        years: [year],
        summaryTotal: 4,
        total: 4,
        counts: { under_assessment: 2, recommendations_issued: 0, in_implementation: 2, ceased: 0 },
      });
      const byProfile = Object.fromEntries(page.items.map((i) => [i.profileId, i]));
      expect(byProfile[company.hidden.profile]).toMatchObject({ bin: company.hidden.bin, status: 'in_implementation', catalogued: false, records: 0 });
      expect(byProfile[company.draft.profile]).toMatchObject({ catalogued: false });
      expect(byProfile[company.recommended.profile]).toMatchObject({ catalogued: true });
      expect(Date.parse(byProfile[company.recommended.profile]!.updatedAt)).toBeGreaterThan(0);
      expect(JSON.stringify(page)).not.toMatch(/Approved|imbc:import-enrich/);
    }
    const filtered = await service.participants(actors.expert, { year: String(year), status: 'under_assessment' }, null);
    expect(filtered).toMatchObject({ total: 2, summaryTotal: 4, counts: { under_assessment: 2 } });
    expect(filtered.items.every((i) => i.status === 'under_assessment')).toBe(true);
    const byBin = await service.participants(actors.expert, { q: company.draft.bin.slice(0, 12) }, null);
    expect(byBin).toMatchObject({ year, total: 1, summaryTotal: 1 });
    expect(byBin.items[0]!.profileId).toBe(company.draft.profile);
    expect(await service.participants(actors.expert, { q: '%' }, null)).toMatchObject({ total: 0 });
    expect(await service.participants(actors.expert, { year: '2019' }, null)).toMatchObject({ year: 2019, total: 0, summaryTotal: 0, items: [] });
    const paged = await service.participants(actors.expert, { limit: '1', offset: '1' }, null);
    expect(paged).toMatchObject({ total: 4, limit: 1, offset: 1 });
    expect(paged.items).toHaveLength(1);
    for (const reader of [actors.operator, actors.administrator])
      await expect(service.participants(reader, {}, null)).rejects.toMatchObject({ code: 'forbidden' });
    expect(
      (await pool.query("select count(*)::int as n from audit_entries where action='imbc_records.read' and outcome='denied' and object_id='/v1/imbc/agar-participants'"))
        .rows[0].n,
    ).toBe(2);
  });
});
