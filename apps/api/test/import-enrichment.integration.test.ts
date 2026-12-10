import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { catalogFilterSchema, CATALOG_REGION_UNSPECIFIED } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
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
import { rowPlanSchema } from '../src/modules/initial-import/import-plan.js';
import { IMPORT_ENRICHMENT_ACTION } from '../src/modules/initial-import/import-enrichment.js';
import { InitialImportService } from '../src/modules/initial-import/initial-import.service.js';
import {
  publishOne,
  revertOne,
  TEST_PUBLICATION_OBJECT,
  TEST_PUBLICATION_ACTIONS,
} from '../src/modules/initial-import/test-publication.js';
import { writeTierSelection } from '../src/modules/profiles/profile-tier.service.js';
import { importEnrichCli } from '../src/import-enrich-cli.js';
import { testPublishImportedCli } from '../src/test-publish-imported-cli.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { fixtureWorkbook, inline } from './support/initial-workbook.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { nativeContext } from './support/native-cohort.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// MIG-09/10, MAN-11, MAN-23, owner's decision 01.12.2026: the test-published initial import gets its region (workbook
// confirmed production sites only) and commodity group A–E (workbook Commodity group column) through
// revert → enrich → publish. Invented workbook, companies and addresses only; the commands run as the application role.
const databaseUrl = process.env.TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('import-enrich: регион и товарная группа импорта (MIG-09/10, MAN-11, MAN-23)', () => {
  vi.setConfig({ testTimeout: 180000, hookTimeout: 300000 });
  type Staff = 'operator' | 'observer' | 'expert' | 'director' | 'administrator';
  const actors = {} as Record<Staff, AuthUser>;
  const role = 'import_enrich_' + randomUUID().replaceAll('-', '');
  const password = randomUUID();
  let pool: pg.Pool;
  let db: Database;
  let appUrl: string;
  let catalog: CatalogService;
  let workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  let regular: Awaited<ReturnType<typeof seedSubmissionProfile>>;
  /** Imported companies by BIN (invented, checksum not required). */
  const companies = {
    atyrau: '001100000101', // amber; Region column twice; groups A (type Valves exists) and C
    adata: '001100000102', // amber; Region empty, the Adata address names Mangystau; group OUT OF
    red: '001100000103', // red; Region Astana; group D
    tiered: '001100000104', // amber; a person chose a Tier after the test publication
    split: '001100000105', // amber; two rows with different regions, no address; group E twice
    abay: '001100000106', // amber; Region Abay, which this dictionary does not have; group A (type Pumps exists)
  };
  type Company = keyof typeof companies;
  const profile = {} as Record<Company, { profile: string; org: string }>;
  let othersBefore: unknown;

  const appRole = { DATABASE_URL: '' };
  const enrich = (mode: 'plan' | 'apply') => importEnrichCli([mode], appRole);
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
    const email = `${randomUUID()}@import-enrich.local`;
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

  const columns = (nonempty: string[]) =>
    Array.from({ length: 38 }, (_, i) =>
      i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(65 + i - 26),
    ).map((column) => ({
      column,
      disposition:
        column === 'A'
          ? 'metadata'
          : ['C', 'D', 'O'].includes(column)
            ? 'mapped'
            : nonempty.includes(column)
              ? 'unresolved'
              : 'empty',
      reason: 'Invented SME column reconciliation.',
    }));
  /** Workbook rows: company, Commodity type (E), Commodity group (F), Region (G); as in the analyst's book, E–G stay unresolved. */
  const rows: { company: Company; type: string | null; group: string | null; region: string | null }[] = [
    { company: 'atyrau', type: 'Valves', group: 'A', region: 'Atyrau region' },
    { company: 'atyrau', type: 'Chemical / Oils / Paints', group: 'C', region: 'Atyrau region' },
    { company: 'adata', type: 'N/A', group: 'OUT OF', region: null },
    { company: 'red', type: 'Steel/ Metal materials', group: 'D', region: 'Astana' },
    { company: 'tiered', type: 'Electrical', group: 'B', region: 'Almaty' },
    { company: 'split', type: 'Process Filters', group: 'E', region: 'Almaty' },
    { company: 'split', type: 'Process Filters', group: 'E', region: 'Atyrau region' },
    { company: 'abay', type: 'Pumps', group: 'A', region: 'Abay region' },
  ];
  const name = (c: Company) => `Invented enrichment company ${c}`;

  /** The regular one-time import: stage → resolve → seal → acceptance → apply (initial-import.service.ts). */
  async function runImport() {
    // Explicit, synthetic evidence in the accepted site mapping; the other companies have no such confirmation.
    const confirmedAddress = 'Атырау, тестовая площадка 1';
    const siteRegion = (
      await pool.query(
        "select e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id where d.code='region' and e.code='KZ-ATY'",
      )
    ).rows[0].id;
    const service = new InitialImportService(pool, new AuditService(db));
    const book = fixtureWorkbook(
      'manufacturer',
      rows.map((r, i) => {
        const n = i + 2;
        return (
          inline(`C${n}`, name(r.company)) +
          inline(`D${n}`, companies[r.company]) +
          (r.type ? inline(`E${n}`, r.type) : '') +
          (r.group ? inline(`F${n}`, r.group) : '') +
          (r.region ? inline(`G${n}`, r.region) : '') +
          (r.company === 'atyrau' ? inline(`H${n}`, confirmedAddress) : '') +
          inline(`O${n}`, `Invented product ${n}`)
        );
      }),
    );
    const { batchId } = await service.stage(actors.expert, 'manufacturer', 'invented-enrichment.xlsx', book);
    const staged = (
      await pool.query<{ id: string; row: number }>(
        'select id,excel_row_number as row from import_row where batch_id=$1 order by excel_row_number',
        [batchId],
      )
    ).rows;
    for (const { id, row } of staged) {
      const r = rows[row - 2]!;
      const plan = rowPlanSchema.parse({
        outcome: 'flagged',
        reason: 'Invented SME reconciliation; type, group and region stay in the source evidence.',
        evidenceCells: ['C' + row, 'D' + row, ...(r.company === 'atyrau' ? ['G' + row, 'H' + row] : [])],
        columnDecisions: columns(
          ['E', 'F', 'G'].filter((c) => (c === 'E' ? r.type : c === 'F' ? r.group : r.region)),
        ).map((d) => (r.company === 'atyrau' && ['G', 'H'].includes(d.column) ? { ...d, disposition: 'mapped' } : d)),
        manufacturer: {
          company: {
            bin: companies[r.company],
            legalName: name(r.company),
            ...(r.company === 'atyrau'
              ? {
                  sites: [
                    {
                      scopeKey: 'factory',
                      address: confirmedAddress,
                      city: 'Атырау',
                      regionId: siteRegion,
                      confirmedProduction: true,
                    },
                  ],
                }
              : {}),
          },
          products: [{ scopeKey: `product-${row}`, nameEn: `Invented product ${row}` }],
          identityDecision: 'Invented BIN accepted by the SME.',
        },
      });
      await service.resolve(actors.expert, batchId, id, { supersedesId: null, plan });
    }
    const seal = await service.seal(actors.expert, batchId);
    const accepted = await service.accept(actors.director, batchId, {
      reviewedRowIds: staged.map((r) => r.id),
      fieldsCompared: staged.length * 38,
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
  /** Region and product types of the verified (published) revisions. */
  async function published(c: Company) {
    const sites = (
      await pool.query<{ region: string | null; address: string | null; city: string | null; owner: string }>(
        `select e.code as region,ps.address,ps.city,o.region_owner as owner from profile_section s
         join main_information m on m.section_revision_id=s.verified_revision_id
         join production_site ps on ps.main_information_id=m.id
         join main_site_ownership o on o.main_information_id=m.id and o.identity_id=ps.identity_id
         left join dictionary_entry e on e.id=ps.region_id
         where s.profile_id=$1 and s.kind='main_information'`,
        [profile[c].profile],
      )
    ).rows;
    const lines = (
      await pool.query<{ type: string | null; group: string | null }>(
        `select t.code as type,g.code as "group" from profile_section s
         join product_line p on p.section_revision_id=s.verified_revision_id
         left join dictionary_entry t on t.id=p.commodity_type_id left join dictionary_entry g on g.id=t.parent_entry_id
         where s.profile_id=$1 and s.kind='products' order by p.position_in_list`,
        [profile[c].profile],
      )
    ).rows;
    return { sites, lines };
  }
  const overview = async (reader: AuthUser) =>
    (await catalog.overview(filter(), reader)) as unknown as {
      total: number;
      unknownRegionCount: number;
      byRegion: { region: string; count: number }[];
      byCommodityGroup: { group: string; count: number }[];
    };
  const regionCount = (o: Awaited<ReturnType<typeof overview>>, code: string) =>
    o.byRegion.find((r) => r.region === code)?.count ?? 0;
  const groupCount = (o: Awaited<ReturnType<typeof overview>>, group: string) =>
    o.byCommodityGroup.find((g) => g.group === group)?.count ?? 0;
  let overviewBefore: Awaited<ReturnType<typeof overview>>;

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Database;
    for (const kind of ['operator', 'observer', 'expert', 'director', 'administrator'] as const) await staff(kind);
    // Provisional dictionaries as the seed loads them: nine regions (no Abai) and five commodity types (valves, pumps…).
    const reference = async (file: string) => JSON.parse(await readFile(join(REFERENCE_DATA_DIR, file), 'utf8'));
    await loadReferenceFile(db, await reference('release/commodity_group.json'), 'release');
    for (const file of ['region.json', 'commodity_type.json'])
      await loadReferenceFile(db, await reference(join('provisional', file)), 'provisional');
    workflow = await createVerifiedFixtureWorkflow(pool);
    await runImport();
    for (const [c, bin] of Object.entries(companies) as [Company, string][])
      profile[c] = (
        await pool.query<{ profile: string; org: string }>(
          'select p.id as profile,p.organization_id as org from manufacturer_profile p join organizations o on o.id=p.organization_id where o.bin=$1',
          [bin],
        )
      ).rows[0]!;
    // The Adata source materializer filled the legal address of one draft (system revision, no author).
    await pool.query(
      `update main_information m set legal_address=$2 from profile_section s
       where s.profile_id=$1 and s.kind='main_information' and m.section_revision_id=s.working_revision_id`,
      [profile.adata.profile, 'Казахстан, Мангистауская обл., г. Актау, мкр. Вымышленный, зд. 1'],
    );
    // ABAY-OP-02: two profiles have exactly the same legal city; only one has a known factory region.
    await pool.query(
      `update main_information m set legal_address=$2 from profile_section s
      where s.profile_id=$1 and s.kind='main_information' and m.section_revision_id=s.working_revision_id`,
      [profile.atyrau.profile, 'Казахстан, Мангистауская обл., г. Актау'],
    );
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
    appUrl = url.href;
    appRole.DATABASE_URL = appUrl;
    catalog = new CatalogService(db, {} as never, new AuditService(db));
    expect(await testPublish('apply')).toMatchObject({ published: 6, failed: {} });
    // A person chose a Tier for one published profile: enrichment leaves it as it is.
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
    othersBefore = { regular: await profileState(regular), tiered: await profileState(profile.tiered) };
    overviewBefore = await overview(actors.operator);
  });
  afterAll(async () => {
    await workflow?.close();
    await pool?.query(`drop owned by ${pg.escapeIdentifier(role)}`).catch(() => undefined);
    await pool?.query(`drop role if exists ${pg.escapeIdentifier(role)}`).catch(() => undefined);
    await pool?.end();
  });

  it('до исправления только подтверждённая площадка даёт регион', async () => {
    expect(overviewBefore.unknownRegionCount).toBeGreaterThanOrEqual(3);
    for (const c of ['adata', 'split', 'abay', 'red'] as const) expect((await published(c)).sites).toEqual([]);
    expect((await published('atyrau')).lines).toEqual([
      { type: null, group: null },
      { type: null, group: null },
    ]);
  });

  it('plan печатает только числа и ничего не пишет', async () => {
    const before = await tableCounts();
    const plan = await enrich('plan');
    expect(changedTables(before, await tableCounts())).toEqual([]);
    expect(plan).toEqual({
      mode: 'plan',
      testPublished: 6,
      kept: expect.objectContaining({ tier_selected: 1, edited_by_person: 0 }),
      toEnrich: 4,
      unchanged: 1,
      region: {
        workbook: 0,
        adata: 0,
        ambiguous: 1,
        unknown: 1,
        not_in_dictionary: 0,
        has_site: 1,
        legacy_unconfirmed_removed: 0,
        unconfirmed_workbook: 2,
      },
      byRegion: {},
      productLines: {
        existing_type: 2,
        provisional_type: 4,
        no_group: 1,
        group_conflict: 0,
        type_unavailable: 0,
        already_typed: 0,
        no_source_row: 0,
      },
      byGroup: { A: 2, B: 0, C: 1, D: 1, E: 2 },
      provisionalTypes: { present: 0, toAdd: 5 },
    });
    const printed = JSON.stringify(plan);
    for (const c of Object.keys(companies) as Company[])
      for (const value of [profile[c].profile, profile[c].org, companies[c], name(c)])
        expect(printed).not.toContain(value);
    expect(printed).not.toContain('Актау');
  });

  it('apply: revert → регион и группа → повторная публикация, без писем, уведомлений и новостей', async () => {
    const before = await tableCounts();
    const result = await enrich('apply');
    expect(result).toMatchObject({
      mode: 'apply',
      testPublished: 6,
      kept: { tier_selected: 1 },
      enriched: 4,
      unchanged: 1,
      region: { workbook: 0, adata: 0, ambiguous: 1, unconfirmed_workbook: 2, has_site: 1 },
      byRegion: {},
      productLines: { existing_type: 2, provisional_type: 4, no_group: 1 },
      byGroup: { A: 2, C: 1, D: 1, E: 2 },
      provisionalTypesAdded: 5,
      catalogVisible: 3,
      refused: {},
      failed: {},
    });
    const changed = changedTables(before, await tableCounts());
    expect(changed.filter(notifying)).toEqual([]);
    // Revert copies every section into new working revisions (content tables grow); nothing that notifies changes.
    expect(changed).toEqual(
      expect.arrayContaining(['public.test_publication', 'public.production_site', 'public.dictionary_entry']),
    );
    expect(changed).not.toContain('public.production_site_identity');
    // Only the explicitly confirmed import site remains. Never invent another site for G or for a legal city.
    expect((await published('atyrau')).sites).toEqual([
      { region: 'KZ-ATY', address: 'Атырау, тестовая площадка 1', city: 'Атырау', owner: 'legacy_unknown' },
    ]);
    expect((await published('adata')).sites).toEqual([]);
    expect((await published('red')).sites).toEqual([]);
    expect((await published('split')).sites).toEqual([]);
    expect((await published('abay')).sites).toEqual([]);
    expect((await published('atyrau')).lines).toEqual([
      { type: 'valves', group: 'A' },
      { type: 'other_group_c', group: 'C' },
    ]);
    expect((await published('adata')).lines).toEqual([{ type: null, group: null }]);
    expect((await published('split')).lines).toEqual([
      { type: 'other_group_e', group: 'E' },
      { type: 'other_group_e', group: 'E' },
    ]);
    expect((await published('abay')).lines).toEqual([{ type: 'pumps', group: 'A' }]);
    // The provisional types are marked as such in all three languages.
    const names = (
      await pool.query<{ language: string; name: string }>(
        `select t.language,t.name from dictionary_entry e join dictionary_entry_translation t on t.dictionary_entry_id=e.id
         where e.code='other_group_c' order by t.language::text`,
      )
    ).rows;
    expect(names).toEqual([
      { language: 'en', name: 'Other (Group C), provisional' },
      { language: 'kk', name: 'Басқа (C тобы), уақытша' },
      { language: 'ru', name: 'Прочее (группа C), временно' },
    ]);
    // No news item: the cursor of the feed follows the republished revision.
    expect(
      (
        await pool.query('select count(*)::int n from portal_news_item where profile_id=any($1::uuid[])', [
          Object.values(profile).map((p) => p.profile),
        ])
      ).rows[0].n,
    ).toBe(0);
    expect({ regular: await profileState(regular), tiered: await profileState(profile.tiered) }).toEqual(othersBefore);
    const run = (
      await pool.query<{ userId: string | null; diff: Record<string, unknown> }>(
        'select user_id as "userId",diff from audit_entries where action=$1',
        [IMPORT_ENRICHMENT_ACTION],
      )
    ).rows;
    expect(run).toHaveLength(1);
    expect(run[0]).toMatchObject({ userId: null, diff: { enriched: 4, catalogVisible: 3 } });
    const printed = JSON.stringify(run[0]!.diff);
    for (const c of Object.keys(companies) as Company[]) expect(printed).not.toContain(companies[c]);
  });

  it('оператор и наблюдатель видят регион и группу на обзоре и в каталоге; красный по-прежнему скрыт (OPR-01)', async () => {
    for (const reader of [actors.operator, actors.observer]) {
      const after = await overview(reader);
      expect(after.total).toBe(overviewBefore.total);
      expect(after.unknownRegionCount).toBe(overviewBefore.unknownRegionCount);
      expect(regionCount(after, 'KZ-ATY') - regionCount(overviewBefore, 'KZ-ATY')).toBe(0);
      expect(regionCount(after, 'KZ-MAN') - regionCount(overviewBefore, 'KZ-MAN')).toBe(0);
      expect(regionCount(after, 'KZ-AST')).toBe(regionCount(overviewBefore, 'KZ-AST'));
      for (const [group, added] of [
        ['A', 2],
        ['C', 1],
        ['E', 1],
        ['D', 0],
        ['B', 0],
      ] as const)
        expect(groupCount(after, group) - groupCount(overviewBefore, group)).toBe(added);
      expect(ids(await catalog.search(filter({ region: 'KZ-ATY' }), 'visible', reader))).toContain(
        profile.atyrau.profile,
      );
      expect(ids(await catalog.search(filter({ region: 'KZ-MAN' }), 'visible', reader))).toEqual([]);
      expect(await catalog.overview(filter({ region: 'KZ-ATY' }), reader)).toMatchObject({
        total: 1,
        byRegion: [{ region: 'KZ-ATY', count: 1 }],
      });
      expect(await catalog.overview(filter({ region: 'KZ-MAN' }), reader)).toMatchObject({ total: 0 });
      // ABAY-OP-03b: dashboard counts visible lines, while the catalogue deduplicates their companies.
      const outside = filter({group:'none'}), visibleOutside = await catalog.search(outside,'visible',reader);
      expect(ids(visibleOutside)).toContain(profile.adata.profile);
      expect(ids(visibleOutside)).not.toContain(profile.atyrau.profile);
      expect(ids(await catalog.search(filter({group:'A,none'}),'visible',reader))).toEqual(expect.arrayContaining([profile.adata.profile,profile.atyrau.profile]));
      const {production:allLines}=await catalog.overview(filter(),reader) as unknown as {production:{products:number;groups:{count:number}[]}};
      expect(await catalog.overview(outside,reader)).toMatchObject({total:visibleOutside.total,production:{groups:[],products:allLines.products-allLines.groups.reduce((n,b)=>n+b.count,0)}});
      expect(await catalog.overview(filter({group:'none',region:'KZ-ATY'}),reader)).toMatchObject({total:0});
      expect(ids(await catalog.search(filter({ region: CATALOG_REGION_UNSPECIFIED }), 'visible', reader))).toContain(
        profile.adata.profile,
      );
      expect(await catalog.company(profile.atyrau.profile, reader.role, reader)).toMatchObject({
        regions: ['KZ-ATY'],
        verifiedSections: {
          main_information: {
            legalInformation: { legalAddress: 'Казахстан, Мангистауская обл., г. Актау' },
            sites: [{ regionCode: 'KZ-ATY', city: 'Атырау', address: 'Атырау, тестовая площадка 1' }],
          },
        },
      });
      const groupE = ids(await catalog.search(filter({ group: 'E' }), 'visible', reader));
      expect(groupE).toContain(profile.split.profile);
      expect(ids(await catalog.search(filter({ group: 'A' }), 'visible', reader))).toEqual(
        expect.arrayContaining([profile.atyrau.profile, profile.abay.profile]),
      );
      const visible = ids(await catalog.search(filter(), 'visible', reader));
      expect(visible).not.toContain(profile.red.profile);
      const card = await catalog.company(profile.atyrau.profile, reader.role, reader);
      expect(card).toMatchObject({ regions: ['KZ-ATY'] });
      expect((card as unknown as { commodityGroups: string[] }).commodityGroups).toEqual(
        expect.arrayContaining(['A', 'C']),
      );
    }
    // Local browser replay consumes responses of the actual operator query on this disposable PostgreSQL,
    // so map/list/drill-down checks do not manufacture their own region counts.
    const regions = ['', 'KZ-ATY', 'KZ-MAN'];
    const samples = await Promise.all(
      regions.map(async (region) => {
        const f = filter({ ...(region ? { region } : {}), updateStatus: 'active,outdated' });
        return [
          region,
          {
            overview: await catalog.overview(f, actors.operator, 'ru'),
            list: await catalog.search(f, 'visible', actors.operator),
          },
        ] as const;
      }),
    );
    writeNativeArtifact(
      'abay-operator-regions.json',
      JSON.stringify({
        samples: Object.fromEntries(samples),
        producer: profile.atyrau.profile,
        legalOnly: profile.adata.profile,
        productionRegion: 'KZ-ATY',
        legalRegion: 'KZ-MAN',
      }),
    );
    const all = ids(await catalog.search(filter({ region: 'KZ-AST' }), 'all', actors.expert));
    expect(all).not.toContain(profile.red.profile);
  });

  it('повтор ничего не меняет', async () => {
    const before = await tableCounts();
    const states = await Promise.all((Object.keys(companies) as Company[]).map((c) => profileState(profile[c])));
    expect(await enrich('plan')).toMatchObject({
      toEnrich: 0,
      unchanged: 5,
      provisionalTypes: { present: 5, toAdd: 0 },
    });
    expect(await enrich('apply')).toMatchObject({
      enriched: 0,
      unchanged: 5,
      kept: { tier_selected: 1 },
      region: { workbook: 0, adata: 0, ambiguous: 1, not_in_dictionary: 0, has_site: 1, unconfirmed_workbook: 2 },
      productLines: { already_typed: 6, no_group: 1, provisional_type: 0, existing_type: 0 },
      provisionalTypesAdded: 0,
      refused: {},
      failed: {},
    });
    expect(changedTables(before, await tableCounts())).toEqual(['public.audit_entries']);
    expect(await Promise.all((Object.keys(companies) as Company[]).map((c) => profileState(profile[c])))).toEqual(
      states,
    );
    const perProfile = (
      await pool.query('select count(*)::int n from audit_entries where action=$1', [
        TEST_PUBLICATION_ACTIONS.published,
      ])
    ).rows[0].n;
    expect(perProfile).toBe(6 + 4);
  });

  it.each([
    ['adata', 'KZ-MAN', 'adata'],
    ['red', 'KZ-AST', 'workbook'],
  ] as const)(
    'ABAY-OP-02: repairs only attested old inference for %s; keeps frozen and confirmed sites',
    async (key, region, source) => {
      const run = randomUUID(),
        scope = { profileId: profile[key].profile, organizationId: profile[key].org },
        audit = new AuditService(db);
      const { id: marker } = (
        await pool.query('select id from test_publication where profile_id=$1 and reverted_at is null', [
          scope.profileId,
        ])
      ).rows[0];
      // Recreate the persisted evidence produced by the old importer, using the actual revert/publication pipeline.
      await db.transaction(async (raw) => {
        const tx = raw as unknown as Database;
        expect((await revertOne(tx, marker, run, audit)).outcome).toBe('reverted');
        const { id: main } = (
          await tx.execute<{ id: string }>(sql`select m.id from main_information m join profile_section s
        on s.working_revision_id=m.section_revision_id where s.profile_id=${scope.profileId} and s.kind='main_information'`)
        ).rows[0]!;
        const { id } = (
          await tx.execute<{ id: string }>(sql`insert into production_site_identity(profile_id,organization_id)
        values(${scope.profileId},${scope.organizationId}) returning id`)
        ).rows[0]!;
        await tx.execute(sql`insert into production_site(main_information_id,organization_id,identity_id,region_id)
        select ${main},${scope.organizationId},${id},e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id
        where d.code='region' and e.code=${region}`);
        await tx.execute(sql`insert into main_site_ownership(main_information_id,organization_id,identity_id,address_owner,city_owner,region_owner,deleted)
        values(${main},${scope.organizationId},${id},'unclaimed','unclaimed','legacy_unknown',false)`);
        expect((await publishOne(tx, scope, run, audit)).outcome).toBe('published');
      });
      expect((await published(key)).sites.map((s) => s.region)).toEqual([region]);
      if (key === 'adata')
        expect(ids(await catalog.search(filter({ region }), 'visible', actors.operator))).toContain(scope.profileId);
      // Looking like the old blank site is not proof. Even a matching previous legal city and revision pair are insufficient.
      expect(await enrich('plan')).toMatchObject({ toEnrich: 0 });
      await audit.record({
        action: IMPORT_ENRICHMENT_ACTION,
        objectType: TEST_PUBLICATION_OBJECT,
        objectId: run,
        diff: { region: { [source]: 1 } },
      });
      const before = await tableCounts();
      expect(await enrich('plan')).toMatchObject({ toEnrich: 1, region: { legacy_unconfirmed_removed: 1 } });
      expect(changedTables(before, await tableCounts())).toEqual([]);
      expect(await enrich('apply')).toMatchObject({
        enriched: 1,
        failed: {},
        refused: {},
        region: { legacy_unconfirmed_removed: 1 },
      });
      expect((await published(key)).sites).toEqual([]);
      expect(ids(await catalog.search(filter({ region }), 'visible', actors.operator))).not.toContain(scope.profileId);
      if (key === 'adata')
        expect(
          ids(await catalog.search(filter({ region: CATALOG_REGION_UNSPECIFIED }), 'visible', actors.operator)),
        ).toContain(scope.profileId);
      expect((await published('atyrau')).sites[0]?.region).toBe('KZ-ATY');
      expect(await enrich('plan')).toMatchObject({ toEnrich: 0, region: { legacy_unconfirmed_removed: 0 } });
      expect(
        (
          await pool.query(
            `select count(*)::int n from test_publication born join main_information m on m.section_revision_id=(born.revisions->>'main_information')::uuid
      join production_site s on s.main_information_id=m.id where born.profile_id=$1 and born.run_id=$2 and born.reverted_at is not null`,
            [scope.profileId, run],
          )
        ).rows[0].n,
      ).toBe(1);
    },
  );

  it('revert тестовой публикации оставляет исправление в черновике', async () => {
    expect(await testPublish('revert')).toMatchObject({ reverted: 5, kept: { tier_selected: 1 }, failed: {} });
    const draftSites = (
      await pool.query<{ region: string }>(
        `select e.code as region from profile_section s join main_information m on m.section_revision_id=s.working_revision_id
         join production_site ps on ps.main_information_id=m.id join dictionary_entry e on e.id=ps.region_id
         where s.profile_id=$1 and s.kind='main_information'`,
        [profile.atyrau.profile],
      )
    ).rows;
    expect(draftSites).toEqual([{ region: 'KZ-ATY' }]);
    expect(await testPublish('plan')).toMatchObject({ toPublish: 5, alreadyPublished: 1 });
  });
});
