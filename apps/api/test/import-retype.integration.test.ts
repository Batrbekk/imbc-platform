import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { catalogFilterSchema } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import { loadReferenceFile, REFERENCE_DATA_DIR } from '../src/database/reference-data.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { DiligenceService } from '../src/modules/due-diligence/diligence.service.js';
import { IMPORT_RETYPE_ACTION } from '../src/modules/initial-import/commodity-retype.js';
import { rowPlanSchema } from '../src/modules/initial-import/import-plan.js';
import { InitialImportService } from '../src/modules/initial-import/initial-import.service.js';
import { LPS_REGIONS_ACTION } from '../src/modules/initial-import/lps-region-fill.js';
import { WORKBOOK_TYPES } from '../src/modules/initial-import/workbook-commodity-types.js';
import { writeTierSelection } from '../src/modules/profiles/profile-tier.service.js';
import { importEnrichCli } from '../src/import-enrich-cli.js';
import { testPublishImportedCli } from '../src/test-publish-imported-cli.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { fixtureWorkbook, inline } from './support/initial-workbook.js';
import { nativeContext } from './support/native-cohort.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// MIG-09/10, MAN-23, LPS-05; designer's audit 02.12.2026 («Товарные виды», «Проекты по локализации»):
// `import-enrich retype` moves test-published import lines from the provisional «Other (Group X)» to the analyst's
// workbook commodity types and retires the provisional types nothing uses; `import-enrich lps-regions` gives imported
// LPS projects the region of the workbook's Region column. Invented workbooks, companies and projects only; the
// commands run as the application role.
const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('import-enrich retype и lps-regions (MIG-09/10, MAN-23, LPS-05)', () => {
  vi.setConfig({ testTimeout: 180000, hookTimeout: 300000 });
  type Staff = 'operator' | 'observer' | 'expert' | 'director' | 'administrator';
  const actors = {} as Record<Staff, AuthUser>;
  const role = 'import_retype_' + randomUUID().replaceAll('-', '');
  const password = randomUUID();
  let pool: pg.Pool;
  let db: Database;
  let catalog: CatalogService;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  let regular: Awaited<ReturnType<typeof seedSubmissionProfile>>;
  const companies = {
    mixed: '001200000101', // amber; Valves (exists), «Electrical equipment» (alias of Electrical), steel spelling
    chem: '001200000102', // amber; group C
    red: '001200000103', // red; group E — retyped, still hidden from the operator (OPR-01)
    tiered: '001200000104', // amber; a person chose a Tier after the enrichment: kept on «Other (Group B)»
    outof: '001200000105', // amber; OUT OF — no group, nothing to retype
  };
  type Company = keyof typeof companies;
  const profile = {} as Record<Company, { profile: string; org: string }>;
  const rows: { company: Company; type: string; group: string }[] = [
    { company: 'mixed', type: 'Valves', group: 'A' },
    { company: 'mixed', type: 'Electrical equipment', group: 'A' },
    { company: 'mixed', type: 'Steel/ Metal Materials', group: 'D' },
    { company: 'chem', type: 'Chemical / Oils / Paints', group: 'C' },
    { company: 'red', type: 'Tanks/ Vessels/ Columns', group: 'E' },
    { company: 'tiered', type: 'Process Filters', group: 'B' },
    { company: 'outof', type: 'Clothes', group: 'OUT OF' },
  ];
  const name = (c: Company) => `Invented retype company ${c}`;
  /** LPS projects: City (M), Region (N), as the SME left them on 30.11 (city mapped, region unresolved). */
  const projects = {
    single: { city: 'Atyrau', region: 'Atyrau Region', location: 'Atyrau' },
    aksai: { city: 'Aksai', region: 'West Kazakhstan Region', location: 'Aksai' },
    pair: { city: 'Almaty; Atyrau', region: 'Almaty (city); Atyrau Region', location: null },
    none: { city: null, region: null, location: null },
    conflict: { city: 'Aktobe', region: 'Atyrau Region', location: 'Aktobe' },
    edited: { city: 'Atyrau', region: 'Atyrau Region', location: 'Atyrau' },
    missing: { city: 'Semey', region: 'Abay Region', location: 'Semey' }, // no Abai in this dictionary
  };
  type Project = keyof typeof projects;
  const entry = {} as Record<Project, string>;
  let manualEntry: string;

  const appRole = { DATABASE_URL: '' };
  const run = (...args: string[]) => importEnrichCli(args, appRole);
  const testPublish = (mode: 'plan' | 'apply' | 'revert') => testPublishImportedCli([mode], appRole);
  const filter = (q: Record<string, unknown> = {}) => catalogFilterSchema.parse(q);
  const ids = (page: { items: { profileId: string }[] }) => page.items.map((item) => item.profileId);

  async function staff(kind: Staff) {
    const type = kind === 'operator' || kind === 'observer' ? kind : 'imbc';
    let org = (await pool.query<{ id: string }>('select id from organizations where type=$1 limit 1', [type])).rows[0]
      ?.id;
    if (!org)
      org = (
        await pool.query<{ id: string }>('insert into organizations(type,name) values($1,$2) returning id', [
          type,
          'QA ' + kind,
        ])
      ).rows[0]!.id;
    const email = `${randomUUID()}@import-retype.local`;
    const {
      rows: [account],
    } = await pool.query<{ id: string }>(
      "insert into user_accounts(organization_id,role,state,email,full_name) values($1,$2,'active',$3,$4) returning id",
      [org, kind, email, 'QA ' + kind],
    );
    actors[kind] = {
      id: account!.id,
      organizationId: org,
      organizationType: type,
      role: kind,
      email,
      fullName: null,
      locale: 'en',
    } as AuthUser;
  }

  const columns = (count: number, mapped: string[], nonempty: string[]) =>
    Array.from({ length: count }, (_, i) =>
      i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(65 + i - 26),
    ).map((column) => ({
      column,
      disposition:
        column === 'A'
          ? 'metadata'
          : mapped.includes(column)
            ? 'mapped'
            : nonempty.includes(column)
              ? 'unresolved'
              : 'empty',
      reason: 'Invented SME column reconciliation.',
    }));

  /** The regular one-time import: stage → resolve → seal → acceptance → apply (initial-import.service.ts). */
  async function runImport(
    kind: 'manufacturer' | 'lps',
    cells: string[],
    plan: (row: number) => ReturnType<typeof rowPlanSchema.parse>,
  ) {
    const service = new InitialImportService(pool, new AuditService(db));
    const { batchId } = await service.stage(
      actors.expert,
      kind,
      `invented-retype-${kind}.xlsx`,
      fixtureWorkbook(kind, cells),
    );
    const staged = (
      await pool.query<{ id: string; row: number }>(
        'select id,excel_row_number as row from import_row where batch_id=$1 order by excel_row_number',
        [batchId],
      )
    ).rows;
    for (const { id, row } of staged)
      await service.resolve(actors.expert, batchId, id, { supersedesId: null, plan: plan(row) });
    const seal = await service.seal(actors.expert, batchId);
    const accepted = await service.accept(actors.director, batchId, {
      reviewedRowIds: staged.map((r) => r.id),
      fieldsCompared: staged.length * (kind === 'manufacturer' ? 38 : 19),
      mismatchedFields: 0,
      conclusion: 'All invented rows reviewed',
    });
    const sha = (await pool.query('select source_sha256 from import_batch where id=$1', [batchId])).rows[0]
      .source_sha256;
    await service.apply(actors.expert, batchId, {
      sourceSha256: sha,
      sealId: seal.sealId,
      acceptanceId: accepted.acceptanceId,
      manifestSha256: seal.manifestSha256,
    });
    return batchId;
  }

  async function tableCounts(): Promise<Record<string, number>> {
    const { rows: tables } = await pool.query<{
      name: string;
    }>(`select quote_ident(schemaname)||'.'||quote_ident(tablename) as name
      from pg_tables where schemaname not in ('pg_catalog','information_schema') order by 1`);
    const out: Record<string, number> = {};
    for (const { name: table } of tables)
      out[table] = Number((await pool.query(`select count(*) as n from ${table}`)).rows[0].n);
    return out;
  }
  const changedTables = (before: Record<string, number>, after: Record<string, number>) =>
    [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => before[k] !== after[k]).sort();
  const notifying = (table: string) =>
    !table.startsWith('public.') ||
    /notification|notice|news_item|outbox|mail|subscription_run|export_request|certificate_expiry|digest/.test(table);
  async function profileState(p: { profile: string }) {
    const {
      rows: [state],
    } = await pool.query(
      `select (select to_jsonb(x) from manufacturer_profile x where x.id=$1) as profile,
        (select jsonb_agg(to_jsonb(s) order by s.kind) from profile_section s where s.profile_id=$1) as sections,
        (select to_jsonb(c) from catalog_visible c where c.profile_id=$1) as catalog,
        (select count(*)::int from section_revision r join profile_section s on s.id=r.profile_section_id where s.profile_id=$1) as revisions`,
      [p.profile],
    );
    return state;
  }
  /** Commodity type codes of the lines of the given products revision pointer. */
  async function lineTypes(
    c: Company,
    pointer: 'verified_revision_id' | 'working_revision_id' = 'verified_revision_id',
  ) {
    return (
      await pool.query<{ type: string | null; group: string | null }>(
        `select t.code as type,g.code as "group" from profile_section s
         join product_line p on p.section_revision_id=s.${pointer}
         left join dictionary_entry t on t.id=p.commodity_type_id left join dictionary_entry g on g.id=t.parent_entry_id
         where s.profile_id=$1 and s.kind='products' order by p.position_in_list`,
        [profile[c].profile],
      )
    ).rows;
  }
  const retired = async () =>
    (
      await pool.query<{ code: string; retired: boolean }>(
        `select e.code,e.retired_at is not null as retired from dictionary_entry e join dictionary d on d.id=e.dictionary_id
         where d.code='commodity_type' and e.code like 'other_group_%' order by e.code`,
      )
    ).rows;
  async function locations(p: Project) {
    return (
      await pool.query<{ city: string | null; region: string | null }>(
        `select l.city,r.code as region from lps_location l left join dictionary_entry r on r.id=l.region_id
         where l.lps_entry_id=$1 order by l.sort_order,l.id`,
        [entry[p]],
      )
    ).rows;
  }
  const entryStamps = async () =>
    (
      await pool.query('select id,updated_at,updated_by from lps_entry where id=any($1::uuid[]) order by id', [
        Object.values(entry),
      ])
    ).rows;

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
    for (const kind of ['operator', 'observer', 'expert', 'director', 'administrator'] as const) await staff(kind);
    const reference = async (file: string) => JSON.parse(await readFile(join(REFERENCE_DATA_DIR, file), 'utf8'));
    for (const file of ['commodity_group.json', 'programme.json', 'lps_status.json'])
      await loadReferenceFile(db, await reference(join('release', file)), 'release');
    for (const file of ['region.json', 'commodity_type.json'])
      await loadReferenceFile(db, await reference(join('provisional', file)), 'provisional');
    workflow = await createVerifiedFixtureWorkflow(pool);
    await runImport(
      'manufacturer',
      rows.map((r, i) => {
        const n = i + 2;
        return (
          inline(`C${n}`, name(r.company)) +
          inline(`D${n}`, companies[r.company]) +
          inline(`E${n}`, r.type) +
          inline(`F${n}`, r.group) +
          inline(`O${n}`, `Invented product ${n}`)
        );
      }),
      (row) => {
        const r = rows[row - 2]!;
        return rowPlanSchema.parse({
          outcome: 'flagged',
          reason: 'Invented SME reconciliation; type and group stay in the source evidence.',
          evidenceCells: ['C' + row, 'D' + row],
          columnDecisions: columns(38, ['C', 'D', 'O'], ['E', 'F']),
          manufacturer: {
            company: { bin: companies[r.company], legalName: name(r.company) },
            products: [{ scopeKey: `product-${row}`, nameEn: `Invented product ${row}` }],
            identityDecision: 'Invented BIN accepted by the SME.',
          },
        });
      },
    );
    for (const [c, bin] of Object.entries(companies) as [Company, string][])
      profile[c] = (
        await pool.query<{ profile: string; org: string }>(
          'select p.id as profile,p.organization_id as org from manufacturer_profile p join organizations o on o.id=p.organization_id where o.bin=$1',
          [bin],
        )
      ).rows[0]!;
    const diligence = new DiligenceService(pool, new AuditService(db));
    for (const c of Object.keys(companies) as Company[])
      await diligence.override({ actor: actors.expert }, profile[c].profile, {
        result: c === 'red' ? 'red' : 'amber',
        comment: null,
        reportFileId: null,
        expectedUpdatedAt: null,
      });
    regular = await seedSubmissionProfile(pool);
    await workflow.verify(regular);
    await workflow.green(regular);
    await pool.query(`create role ${pg.escapeIdentifier(role)} login password '${password}'`);
    await applyAppRoleGrants(pool, role);
    const url = new URL(nativeContext().connectionString);
    url.username = role;
    url.password = password;
    appRole.DATABASE_URL = url.href;
    catalog = new CatalogService(db, {} as never, new AuditService(db));
    // The stand's state of 02.12.2026: test-published, then enriched with the provisional «Other (Group X)».
    expect(await testPublish('apply')).toMatchObject({ published: 5, failed: {} });
    expect(await run('apply')).toMatchObject({ enriched: 4, provisionalTypesAdded: 5, refused: {}, failed: {} });
    await db.transaction(async (tx) => {
      await writeTierSelection(tx as unknown as Database, {
        profileId: profile.tiered.profile,
        organizationId: profile.tiered.org,
        tier: 'tier_2',
        actor: actors.expert,
        source: 'manual',
        ip: null,
      });
    });

    // LPS: the imported projects and one created in the portal.
    const refs = Object.fromEntries(
      (
        await pool.query<{ code: string; id: string }>(
          `select e.code,e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id
           where (d.code='programme' and e.code='LPS') or (d.code='lps_status' and e.code='planning')`,
        )
      ).rows.map((r) => [r.code, r.id]),
    );
    const order = Object.keys(projects) as Project[];
    const lpsBatch = await runImport(
      'lps',
      order.map((p, i) => {
        const n = i + 2;
        const { city, region } = projects[p];
        return (
          inline(`B${n}`, `Invented LPS company ${p}`) +
          inline(`G${n}`, `Invented scope ${p}`) +
          (city ? inline(`M${n}`, city) : '') +
          (region ? inline(`N${n}`, region) : '')
        );
      }),
      (row) => {
        const p = order[row - 2]!;
        const { city, region, location } = projects[p];
        return rowPlanSchema.parse({
          outcome: 'flagged',
          reason: 'Invented SME reconciliation; the region stays in the source evidence.',
          evidenceCells: ['B' + row, 'G' + row],
          columnDecisions: columns(
            19,
            ['B', 'G', ...(location ? ['M'] : [])],
            [...(city ? ['M'] : []), ...(region ? ['N'] : [])],
          ),
          measureDecision: 'unresolved',
          lps: [
            {
              companyKey: `company-${p}`,
              companyName: `Invented LPS company ${p}`,
              countryIds: [],
              scopeKey: 'scope',
              scopeDescription: `Invented scope ${p}`,
              sourceTypeId: refs.LPS,
              statusId: refs.planning,
              commodityTypeIds: [],
              locations: location ? [{ city: location }] : [],
              plannedLaunch: null,
              comment: null,
            },
          ],
        });
      },
    );
    for (const p of order)
      entry[p] = (
        await pool.query<{ id: string }>('select id from lps_entry where migration_key=$1', [
          `${lpsBatch}:company-${p}:scope`,
        ])
      ).rows[0]!.id;
    // A person edited one imported project afterwards.
    await pool.query('update lps_entry set updated_by=$2,updated_at=clock_timestamp() where id=$1', [
      entry.edited,
      actors.director.id,
    ]);
    const company = (
      await pool.query<{ id: string }>(
        'insert into lps_company(name,created_by,updated_by) values($1,$2,$2) returning id',
        ['Invented portal LPS company', actors.director.id],
      )
    ).rows[0]!.id;
    manualEntry = (
      await pool.query<{ id: string }>(
        `insert into lps_entry(lps_company_id,source_type_id,scope_description,status_id,localization_potential,created_by,updated_by)
         values($1,$2,'Invented portal scope',$3,'high',$4,$4) returning id`,
        [company, refs.LPS, refs.planning, actors.director.id],
      )
    ).rows[0]!.id;
  });
  afterAll(async () => {
    await workflow?.close();
    await pool?.query(`drop owned by ${pg.escapeIdentifier(role)}`).catch(() => undefined);
    await pool?.query(`drop role if exists ${pg.escapeIdentifier(role)}`).catch(() => undefined);
    await pool?.end();
  });

  describe('retype: товарные виды книги вместо «Прочее (группа X)»', () => {
    let regularBefore: unknown;
    let tieredBefore: unknown;

    it('до переноса позиции на временных типах', async () => {
      expect(await lineTypes('mixed')).toEqual([
        { type: 'valves', group: 'A' },
        { type: 'other_group_a', group: 'A' },
        { type: 'other_group_d', group: 'D' },
      ]);
      expect(await lineTypes('tiered')).toEqual([{ type: 'other_group_b', group: 'B' }]);
      regularBefore = await profileState(regular);
      tieredBefore = await profileState(profile.tiered);
    });

    it('plan печатает только числа и ничего не пишет', async () => {
      const before = await tableCounts();
      const plan = await run('retype', 'plan');
      expect(changedTables(before, await tableCounts())).toEqual([]);
      expect(plan).toEqual({
        mode: 'retype-plan',
        testPublished: 5,
        kept: expect.objectContaining({ tier_selected: 1, edited_by_person: 0 }),
        toRetype: 3,
        unchanged: 1,
        productLines: { retype: 4, no_source_row: 0, group_conflict: 0, unmapped_type: 0, type_unavailable: 0 },
        byType: { electrical: 1, chemicals_oils_paints: 1, steel_metal_materials: 1, tanks_vessels_columns: 1 },
        workbookTypes: { present: 0, toAdd: 22 },
        provisionalTypes: { active: 5, toRetire: 4, stayInUse: 1, retired: 0 },
      });
      const printed = JSON.stringify(plan);
      for (const c of Object.keys(companies) as Company[])
        for (const value of [profile[c].profile, profile[c].org, companies[c], name(c)])
          expect(printed).not.toContain(value);
    });

    it('apply: виды в справочнике, позиции перенесены revert → правка → публикация, без писем и новостей', async () => {
      const before = await tableCounts();
      const result = await run('retype', 'apply');
      expect(result).toMatchObject({
        mode: 'retype-apply',
        testPublished: 5,
        kept: { tier_selected: 1 },
        retyped: 3,
        unchanged: 1,
        productLines: { retype: 4, group_conflict: 0, unmapped_type: 0, type_unavailable: 0 },
        byType: { electrical: 1, chemicals_oils_paints: 1, steel_metal_materials: 1, tanks_vessels_columns: 1 },
        workbookTypesAdded: 22,
        catalogVisible: 2,
        provisionalTypes: { retired: 4, stayInUse: 1, alreadyRetired: 0 },
        refused: {},
        failed: {},
      });
      const changed = changedTables(before, await tableCounts());
      expect(changed.filter(notifying)).toEqual([]);
      expect(changed).toEqual(
        // Revert copies every section into new working revisions; the facets are replaced row for row (same count).
        expect.arrayContaining(['public.dictionary_entry', 'public.test_publication', 'public.product_line']),
      );
      expect(await lineTypes('mixed')).toEqual([
        { type: 'valves', group: 'A' },
        { type: 'electrical', group: 'A' },
        { type: 'steel_metal_materials', group: 'D' },
      ]);
      expect(await lineTypes('chem')).toEqual([{ type: 'chemicals_oils_paints', group: 'C' }]);
      expect(await lineTypes('red')).toEqual([{ type: 'tanks_vessels_columns', group: 'E' }]);
      expect(await lineTypes('outof')).toEqual([{ type: null, group: null }]);
      // The person's profile is not touched; its provisional type stays in use, the others are retired (DATA-04).
      expect(await lineTypes('tiered')).toEqual([{ type: 'other_group_b', group: 'B' }]);
      expect({ regular: await profileState(regular), tiered: await profileState(profile.tiered) }).toEqual({
        regular: regularBefore,
        tiered: tieredBefore,
      });
      expect(await retired()).toEqual([
        { code: 'other_group_a', retired: true },
        { code: 'other_group_b', retired: false },
        { code: 'other_group_c', retired: true },
        { code: 'other_group_d', retired: true },
        { code: 'other_group_e', retired: true },
      ]);
      // Three languages, provisional, after the prototype values; the existing values are not changed.
      const names = (
        await pool.query<{ language: string; name: string }>(
          `select t.language,t.name from dictionary_entry e join dictionary_entry_translation t on t.dictionary_entry_id=e.id
           where e.code='electrical' order by t.language::text`,
        )
      ).rows;
      expect(names).toEqual([
        { language: 'en', name: 'Electrical' },
        { language: 'kk', name: 'Электр техникалық жабдықтар' },
        { language: 'ru', name: 'Электротехническое оборудование' },
      ]);
      expect(
        (
          await pool.query<{ name: string }>(
            `select t.name from dictionary_entry e join dictionary_entry_translation t on t.dictionary_entry_id=e.id and t.language='ru'
             where e.code='valves'`,
          )
        ).rows,
      ).toEqual([{ name: 'Трубопроводная арматура' }]);
      const loaded = (
        await pool.query<{ code: string; group: string; retired: boolean }>(
          `select e.code,p.code as "group",e.retired_at is not null as retired from dictionary_entry e
           join dictionary d on d.id=e.dictionary_id and d.code='commodity_type' join dictionary_entry p on p.id=e.parent_entry_id
           where e.code=any($1::text[]) order by e.sort_order`,
          [WORKBOOK_TYPES.map((t) => t.code)],
        )
      ).rows;
      expect(loaded).toEqual(WORKBOOK_TYPES.map((t) => ({ code: t.code, group: t.group, retired: false })));
      expect(
        (
          await pool.query('select count(*)::int n from portal_news_item where profile_id=any($1::uuid[])', [
            Object.values(profile).map((p) => p.profile),
          ])
        ).rows[0].n,
      ).toBe(0);
      const runs = (
        await pool.query<{ userId: string | null; diff: Record<string, unknown> }>(
          'select user_id as "userId",diff from audit_entries where action=$1',
          [IMPORT_RETYPE_ACTION],
        )
      ).rows;
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ userId: null, diff: { retyped: 3, catalogVisible: 2 } });
      const printed = JSON.stringify(runs[0]!.diff);
      for (const c of Object.keys(companies) as Company[]) expect(printed).not.toContain(companies[c]);
      const retirements = (
        await pool.query<{ userId: string | null }>(
          `select user_id as "userId" from audit_entries where action='dictionary.entry_retired'`,
        )
      ).rows;
      expect(retirements).toEqual(Array.from({ length: 4 }, () => ({ userId: null })));
    });

    it('оператор и наблюдатель находят компанию по новому виду; красная скрыта (OPR-01, OPR-02)', async () => {
      for (const reader of [actors.operator, actors.observer]) {
        expect(ids(await catalog.search(filter({ type: 'electrical' }), 'visible', reader))).toEqual([
          profile.mixed.profile,
        ]);
        expect(ids(await catalog.search(filter({ type: 'other_group_a' }), 'visible', reader))).toEqual([]);
        expect(ids(await catalog.search(filter({ group: 'C' }), 'visible', reader))).toContain(profile.chem.profile);
        expect(ids(await catalog.search(filter({ type: 'tanks_vessels_columns' }), 'visible', reader))).toEqual([]);
      }
      expect(ids(await catalog.search(filter({ type: 'tanks_vessels_columns' }), 'all', actors.expert))).toEqual([
        profile.red.profile,
      ]);
    });

    it('повтор ничего не меняет', async () => {
      const before = await tableCounts();
      const states = await Promise.all((Object.keys(companies) as Company[]).map((c) => profileState(profile[c])));
      expect(await run('retype', 'plan')).toMatchObject({
        toRetype: 0,
        unchanged: 4,
        workbookTypes: { present: 22, toAdd: 0 },
        provisionalTypes: { active: 1, toRetire: 0, stayInUse: 1, retired: 4 },
      });
      expect(await run('retype', 'apply')).toMatchObject({
        retyped: 0,
        unchanged: 4,
        kept: { tier_selected: 1 },
        workbookTypesAdded: 0,
        provisionalTypes: { retired: 0, stayInUse: 1, alreadyRetired: 4 },
        refused: {},
        failed: {},
      });
      expect(changedTables(before, await tableCounts())).toEqual(['public.audit_entries']);
      expect(await Promise.all((Object.keys(companies) as Company[]).map((c) => profileState(profile[c])))).toEqual(
        states,
      );
      // import-enrich itself has nothing left to add.
      expect(await run('plan')).toMatchObject({ toEnrich: 0 });
    });

    it('revert тестовой публикации оставляет виды в черновике', async () => {
      expect(await testPublish('revert')).toMatchObject({ reverted: 4, kept: { tier_selected: 1 }, failed: {} });
      expect(await lineTypes('mixed', 'working_revision_id')).toEqual([
        { type: 'valves', group: 'A' },
        { type: 'electrical', group: 'A' },
        { type: 'steel_metal_materials', group: 'D' },
      ]);
      expect(await testPublish('apply')).toMatchObject({ published: 4, failed: {} });
    });
  });

  describe('lps-regions: регион проектов LPS из столбца Region', () => {
    it('plan печатает только числа и ничего не пишет; сверка реестра и потенциала', async () => {
      const before = await tableCounts();
      const plan = await run('lps-regions', 'plan');
      expect(changedTables(before, await tableCounts())).toEqual([]);
      expect(plan).toEqual({
        mode: 'lps-regions-plan',
        checked: 7,
        outcomes: {
          filled: 2,
          added: 1,
          has_region: 0,
          no_region: 1,
          ambiguous: 0,
          conflict: 1,
          not_in_dictionary: 1,
          edited_by_person: 1,
          no_source_row: 0,
        },
        byRegion: { 'KZ-ALA': 1, 'KZ-ATY': 2, 'KZ-ZAP': 1 },
        entries: { imported: 7, createdInPortal: 1, deleted: 0 },
        potential: { high: 1, medium: 0, low: 0, notAssessed: 7 },
        importedNotAssessed: 7,
      });
      const printed = JSON.stringify(plan);
      for (const p of Object.keys(projects) as Project[]) {
        expect(printed).not.toContain(entry[p]);
        expect(printed).not.toContain(`Invented LPS company ${p}`);
      }
      expect(printed).not.toContain('Atyrau');
    });

    it('apply: регион на локации, без писем и уведомлений, проект остаётся импортным', async () => {
      const stamps = await entryStamps();
      const before = await tableCounts();
      expect(await run('lps-regions', 'apply')).toMatchObject({
        mode: 'lps-regions-apply',
        checked: 7,
        outcomes: { filled: 2, added: 1, conflict: 1, not_in_dictionary: 1, edited_by_person: 1, no_region: 1 },
        byRegion: { 'KZ-ALA': 1, 'KZ-ATY': 2, 'KZ-ZAP': 1 },
        locations: { updated: 2, inserted: 2 },
        failed: {},
      });
      expect(changedTables(before, await tableCounts())).toEqual(['public.audit_entries', 'public.lps_location']);
      expect(await locations('single')).toEqual([{ city: 'Atyrau', region: 'KZ-ATY' }]);
      expect(await locations('aksai')).toEqual([{ city: 'Aksai', region: 'KZ-ZAP' }]);
      // Region only: the SME did not confirm the cities of a two-place row.
      expect(await locations('pair')).toEqual([
        { city: null, region: 'KZ-ALA' },
        { city: null, region: 'KZ-ATY' },
      ]);
      expect(await locations('none')).toEqual([]);
      expect(await locations('conflict')).toEqual([{ city: 'Aktobe', region: null }]);
      expect(await locations('edited')).toEqual([{ city: 'Atyrau', region: null }]);
      expect(await locations('missing')).toEqual([{ city: 'Semey', region: null }]);
      expect(await entryStamps()).toEqual(stamps);
      // The observer's open projection shows the region; the potential is not invented.
      const open = (
        await pool.query<{ regions: string[]; potential: string | null }>(
          `select (select array_agg(r.code order by r.code) from dictionary_entry r where r.id=any(v.regions)) as regions,
             v.localization_potential as potential from lps_observer_open_project v where v.id=$1`,
          [entry.pair],
        )
      ).rows;
      expect(open).toEqual([{ regions: ['KZ-ALA', 'KZ-ATY'], potential: null }]);
      const runs = (
        await pool.query<{ userId: string | null; diff: Record<string, unknown> }>(
          'select user_id as "userId",diff from audit_entries where action=$1',
          [LPS_REGIONS_ACTION],
        )
      ).rows;
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ userId: null, diff: { locations: { updated: 2, inserted: 2 } } });
      expect(JSON.stringify(runs[0]!.diff)).not.toContain(manualEntry);
    });

    it('повтор ничего не меняет', async () => {
      const before = await tableCounts();
      expect(await run('lps-regions', 'apply')).toMatchObject({
        outcomes: { filled: 0, added: 0, has_region: 3, conflict: 1, not_in_dictionary: 1, edited_by_person: 1 },
        locations: { updated: 0, inserted: 0 },
        failed: {},
      });
      expect(changedTables(before, await tableCounts())).toEqual(['public.audit_entries']);
    });
  });
});
