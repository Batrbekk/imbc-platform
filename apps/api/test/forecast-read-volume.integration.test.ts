import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { forecastPreparationStatement, forecastPublicationStatement } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { ForecastIntakeService } from '../src/modules/forecast/forecast-intake.service.js';
import { ForecastPublicationService } from '../src/modules/forecast/forecast-publication.service.js';
import { ManufacturerForecastService } from '../src/modules/forecast/forecast-read.service.js';
import { writeNativeArtifact } from './support/native-artifacts.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// NFR (stand 01.12.2026): a published edition of the approved book's size is read within the request budget
// on a small PostgreSQL (work_mem 4 MB). Synthetic rows with the book's shape: 225 categories, ~21 000
// subcategories, 5 groups A–E, 80 units, 510 KPVED and 1 275 TN VED codes.
const ROWS = 77_000;
const LIMIT_MS = 2_000;
const ip = '192.0.2.72';

// P1-№3 (0129): the hot statements of the readers with the frozen names only (as before), with the current
// translations joined to the rows through a CTE (rejected) and with the map 0129 builds once per request ($2).
// Prepared under the generic plan a PL/pgSQL function gets after five calls. Plans are recorded, not asserted.
type Mode = 'frozen' | 'join' | 'map';
const live = `live as materialized (select el.entry_id,t.name from forecast_edition_label el join dictionary_entry_translation t
  on t.dictionary_entry_id=el.entry_id and t.language::text='ru' where el.version_id=$1 and t.name ~ '[^[:space:]]')`;
const liveMap = `select coalesce(jsonb_object_agg(el.entry_id::text,t.name),'{}'::jsonb) m from forecast_edition_label el
  join dictionary_entry_translation t on t.dictionary_entry_id=el.entry_id and t.language::text='ru' and t.name ~ '[^[:space:]]' where el.version_id=$1`;
const liveJoins = (alias: string) => `left join live lc on lc.entry_id=${alias}.commodity_id left join live ls on ls.entry_id=${alias}.subcommodity_id
  left join live lu on lu.entry_id=${alias}.unit_id`;
const named = (mode: Mode, alias: string, key: string, frozen: string) =>
  mode === 'join' ? `coalesce(l${key[0]}.name,${frozen})` : mode === 'map' ? `coalesce($2->>${alias}.${key}_id::text,${frozen})` : frozen;
const catalog = (mode: Mode, search: boolean) => `${mode === 'join' ? 'with ' + live + ' ' : ''}select l.line_id,n.* from forecast_edition_lines l
  ${mode === 'join' ? liveJoins('l') : ''} cross join lateral (select ${['commodity', 'subcommodity', 'unit'].map((k) =>
    named(mode, 'l', k, `forecast_local_label(l.${k}_labels,'ru')`) + ' ' + k).join(',')}) n
  where l.is_current and l.version_id=$1${search ? " and (strpos(lower(l.description),'category 7')>0 or strpos(lower(n.commodity),'category 7')>0 or strpos(lower(n.subcommodity),'category 7')>0 or strpos(lower(n.unit),'category 7')>0)" : ''}
  order by l.line_id limit 51`;
const workspace = (mode: Mode) => `with ${mode === 'join' ? live + ',' : ''} named as (select r.line_id,r.row_number,
  ${['commodity', 'subcommodity', 'unit'].map((k) => named(mode, 'r', k, `r.${k}_ru`) + ' ' + k).join(',')}
  from forecast_edition_row r ${mode === 'join' ? liveJoins('r') : ''} where r.version_id=$1), matches as materialized (
  select x.line_id,x.row_number,lower(x.commodity) sort_text from named x where strpos(lower(x.commodity),'category')>0 or strpos(lower(x.unit),'category')>0)
  select (select count(*) from matches),(select array_agg(line_id) from (select m.line_id from matches m order by m.sort_text collate "C",m.row_number limit 10) p)`;
const liveNamePlans = (['frozen', 'join', 'map'] as const).flatMap((mode) => [
  [`catalog_first_page:${mode}`, catalog(mode, false)], [`catalog_search:${mode}`, catalog(mode, true)],
  [`workspace_commodity_sort:${mode}`, workspace(mode)],
] as const);

async function book() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Synthetic sheet');
  sheet.addRow(['Commodity_group', 'KPVED_code', 'KPVED_name', 'TNVED_code', 'FPAL_code', 'Commodity_name', 'Sub_commodity_name',
    'Full_Description', 'Unit_of_Measure', 'Total_Estimated_until_2031']);
  const text = 'carbon steel body, flanged ends, pressure class and material grade per synthetic datasheet, ';
  for (let i = 0; i < ROWS; i++) {
    const k = i % 510, t = i % 1275;
    sheet.addRow([
      'ABCDE'[i % 5],
      `${String(10 + (k % 80)).padStart(2, '0')}.${String(k % 99).padStart(2, '0')}.${String(k % 37).padStart(2, '0')}`,
      'Synthetic KPVED class ' + k,
      `84${String(t).padStart(4, '0')} 519 0`,
      'FP' + (i % 228),
      'Synthetic category ' + (i % 225),
      'Synthetic subcategory ' + (i % 21_000),
      'Synthetic item ' + i + ': ' + text.repeat(1 + (i % 3)),
      'Unit ' + (i % 80),
      1 + (i % 997) / 8,
    ]);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

it.skipIf(!process.env.TEST_DATABASE_URL)('NFR: every forecast read path answers a 77 000-row edition within the request budget at work_mem 4 MB', async () => {
  const owner = openTestPool();
  const role = 'forecast_volume_' + randomUUID().replaceAll('-', '');
  let runtime: pg.Pool | undefined;
  let roleCreated = false;
  try {
    await resetDatabase(owner);
    await migrateThrough(owner);
    const imbc = (await owner.query<{ id: string }>("select id from organizations where type='imbc'")).rows[0]!.id;
    async function staff(kind: 'expert' | 'director' | 'administrator'): Promise<AuthUser> {
      const email = `${kind}@forecast-volume.local`;
      const id = (await owner.query<{ id: string }>(
        "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id", [imbc, kind, email])).rows[0]!.id;
      return { id, organizationId: imbc, organizationType: 'imbc', email, role: kind, locale: 'ru', fullName: null };
    }
    const expert = await staff('expert'), director = await staff('director'), admin = await staff('administrator');
    const maker = await seedSubmissionProfile(owner);
    const workflow = await createVerifiedFixtureWorkflow(owner);
    try { await workflow.verify(maker); } finally { await workflow.close(); }
    const nda = (await owner.query<{ id: string }>('select id from nda_version where is_current')).rows[0]?.id
      ?? (await owner.query<{ id: string }>("insert into nda_version(version_number,body,is_current) values(1,'Synthetic NDA',true) returning id")).rows[0]!.id;
    const consent = (await owner.query<{ id: string }>(
      'insert into account_nda_acceptance(user_account_id,organization_id,nda_version_id,accepted_at,ip_address) values($1,$2,$3,now(),$4) returning id',
      [maker.actor.id, maker.org, nda, ip])).rows[0]!.id;
    await owner.query(`insert into nda_acceptance(profile_id,organization_id,nda_version_id,account_nda_acceptance_id,accepted_at,ip_address)
      select $1,c.organization_id,c.nda_version_id,c.id,c.accepted_at,c.ip_address from account_nda_acceptance c where c.id=$2`, [maker.profile, consent]);

    await owner.query(`create role ${pg.escapeIdentifier(role)} nologin`);
    roleCreated = true;
    await applyAppRoleGrants(owner, role);
    // The stand's small PostgreSQL: work_mem 4 MB.
    runtime = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role} -c work_mem=4MB -c statement_timeout=10s`, max: 4 });
    const db = drizzle(runtime, { schema, casing: 'snake_case' });
    const audit = new AuditService(db);
    const intake = new ForecastIntakeService(runtime, audit);
    const editions = new ForecastPublicationService(runtime, audit);
    const forecast = new ManufacturerForecastService(db, audit);

    const bytes = await book();
    const references = await intake.prepareBookReferences(expert, bytes, { horizonEndYear: 2031 }, ip);
    const input = { horizonEndYear: 2031, approvedAliases: references.approvedAliases };
    const review = await intake.reviewPreparation(expert, bytes, input, ip);
    const approval = await intake.approvePreparation(expert, bytes, {
      ...input, reviewedSourceSha256: review.sourceSha256, reviewedReferenceSha256: review.referenceSha256, statement: forecastPreparationStatement,
    }, ip);
    const staged = await intake.stage(expert, bytes, { ...input, preparationApprovalId: approval.approvalId }, ip);
    expect(staged.draftRows).toBe(ROWS);
    const version = staged.versionId;
    await runtime.query('select portal_forecast_save($1,$2,$3,0,$4,$5,null)', [expert.id, imbc, version, 'Volume', '']);
    const preview = await editions.preview(expert, version, ip);
    const publishStarted = Date.now();
    await runtime.query('select portal_forecast_publish($1,$2,$3,$4,$5,$6,$7,1,null,null)', [
      expert.id, imbc, version, randomUUID(), preview.expectedCurrentVersionId, preview.scopeSha256, forecastPublicationStatement]);
    const publishMs = Date.now() - publishStarted;
    console.log(`FORECAST_VOLUME_PATH publish ${publishMs}`);
    // P1-№3 (0129): the reference gets Russian names of categories and units after publication, as on the stand;
    // every Russian read below joins these current names instead of the frozen English ones.
    await owner.query(`insert into dictionary_entry_translation(dictionary_entry_id,language,name)
      select el.entry_id,'ru','Синтетическая '||e.code from forecast_edition_label el join dictionary_entry e on e.id=el.entry_id
        join dictionary d on d.id=e.dictionary_id where el.version_id=$1 and d.code in ('forecast_commodity','unit') on conflict do nothing`, [version]);
    // P2 (0132): the KPVED codes of the edition get official Russian and Kazakh names after publication, as on the
    // stand on 06.12.2026; the readers below show, search and sort the current KPVED names instead of the book's.
    await owner.query(`insert into dictionary_entry_translation(dictionary_entry_id,language,name)
      select distinct r.kpved_entry_id,x.language::locale,x.prefix||e.code from forecast_edition_row r join dictionary_entry e on e.id=r.kpved_entry_id
        cross join (values ('ru','Синтетический КПВЭД '),('kk','Синтетикалық ЭЖЖ ')) x(language,prefix)
      where r.version_id=$1 on conflict do nothing`, [version]);
    await owner.query('analyze');

    const timings: Record<string, number> = {};
    // Best of three: a busy shared test machine must not fail the bound, a slow plan still does.
    async function measure(name: string, run: () => Promise<unknown>) {
      let best = Infinity;
      for (let i = 0; i < 3 && best > LIMIT_MS / 4; i++) {
        const started = performance.now();
        try {
          await run();
        } catch (error) {
          // A cancelled statement is recorded as the cap (statement_timeout below) and not repeated.
          if ((error as { code?: string }).code !== '57014') throw error;
          best = 10_000;
          break;
        }
        best = Math.min(best, performance.now() - started);
        if (best > LIMIT_MS * 3) break;
      }
      timings[name] = Math.round(best);
      console.log(`FORECAST_VOLUME_PATH ${name} ${timings[name]}`);
    }
    const call = async (text: string, values: unknown[]) => (await runtime!.query(text, values)).rows[0]?.v;
    const read = (fn: string, actor: AuthUser, locale: string, args: { text?: string; commodity?: string; tn?: string; after?: string; context?: string } = {}) =>
      call(`select public.${fn}($1,$2,$3,$4,$5,null,null,null,null,$6,null,50,$7,$8,$1,$2) v`,
        [actor.id, actor.organizationId, locale, args.text ?? null, args.commodity ?? null, args.tn ?? null, args.after ?? null, args.context ?? null]);
    const commodity = references.approvedAliases.commodities[7]!.dictionaryEntryId;
    for (const [fn, actor] of [['forecast_expert_read', expert], ['forecast_director_read', director], ['forecast_administrator_read', admin], ['forecast_manufacturer_read', maker.actor]] as const) {
      await measure(fn + ':first', () => read(fn, actor, 'ru'));
      await measure(fn + ':search', () => read(fn, actor, 'en', { text: 'subcategory 1999' }));
      // P2 (0132): a text search that reads the current KPVED names of every row (the KPVED map of the request).
      await measure(fn + ':search:kpved:kk', () => read(fn, actor, 'kk', { text: 'эжж 12.' }));
      await measure(fn + ':commodity', () => read(fn, actor, 'ru', { commodity }));
      await measure(fn + ':tnved', () => read(fn, actor, 'ru', { tn: '8412' }));
      let page = await read(fn, actor, 'ru');
      for (let i = 0; i < 20 && page.next; i++) page = await read(fn, actor, 'ru', { after: page.next.after, context: page.next.context });
      await measure(fn + ':page21', () => read(fn, actor, 'ru', { after: page.next.after, context: page.next.context }));
    }
    const edition = (await read('forecast_expert_read', expert, 'ru')).edition.id as string;
    const options = (fn: string, actor: AuthUser, dimension: string) =>
      call(`select public.${fn}($1,$2,$1,$2,'ru',$3,$4,null,null,null,25,null,null) v`, [actor.id, actor.organizationId, edition, dimension]);
    for (const dimension of ['commodity', 'subcommodity', 'unit', 'group']) {
      await measure('forecast_expert_options:' + dimension, () => options('forecast_expert_options', expert, dimension));
      await measure('forecast_manufacturer_options:' + dimension, () => options('forecast_manufacturer_options', maker.actor, dimension));
    }
    const grid = (actor: AuthUser, query: Record<string, unknown>, locale = 'ru') =>
      call('select public.forecast_workspace_read($1,$2,$3,$4,$5::jsonb) v', [actor.role, actor.id, actor.organizationId, locale,
        JSON.stringify({ expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId, size: 10, ...query })]);
    const queries: [string, Record<string, unknown>][] = [
      ['row', {}],
      ['row:last', { offset: ROWS - 10, editionId: edition }],
      ['description:desc', { sort: 'description', direction: 'desc' }],
      ['description:middle', { sort: 'description', offset: 38_500, editionId: edition }],
      ['quantity', { sort: 'quantity', direction: 'desc' }],
      ['commodity', { sort: 'commodity' }],
      ['subcommodity', { sort: 'subcommodity' }],
      ['kpvedName', { sort: 'kpvedName' }],
      ['unit', { sort: 'unit' }],
      ['group', { sort: 'group', direction: 'desc' }],
      ['search', { q: 'item 7654' }],
      ['search:code', { q: '8412 05' }],
      ['sourceGroup', { sourceGroups: ['C'] }],
      ['subcommodityNames', { subcommodityNames: ['Synthetic subcategory 42'] }],
      ['commodityIds', { commodityIds: [commodity], sort: 'description' }],
      ['tnVedPrefix', { tnVedPrefix: '8410', sort: 'quantity' }],
    ];
    for (const actor of [expert, maker.actor])
      for (const [name, query] of queries) await measure(`forecast_workspace_read:${actor.role}:${name}`, () => grid(actor, query));
    await measure('forecast_workspace_read:expert:row:en', () => grid(expert, {}, 'en'));
    // P2 (0132): the current KPVED names in Kazakh for every row: search (the row words rebuilt with the shown name)
    // and the KPVED-name sort; the first page joins its own entries.
    for (const actor of [expert, maker.actor]) {
      await measure(`forecast_workspace_read:${actor.role}:row:kk`, () => grid(actor, {}, 'kk'));
      await measure(`forecast_workspace_read:${actor.role}:kpvedName:kk`, () => grid(actor, { sort: 'kpvedName' }, 'kk'));
      await measure(`forecast_workspace_read:${actor.role}:search:kk`, () => grid(actor, { q: 'item 7654' }, 'kk'));
      await measure(`forecast_workspace_read:${actor.role}:search:kpved:kk`, () => grid(actor, { q: 'эжж 12.' }, 'kk'));
    }
    const kkPage = await grid(expert, { sort: 'kpvedName' }, 'kk');
    expect(kkPage.items[0].kpvedName).toMatch(/^Синтетикалық ЭЖЖ /);
    expect((await grid(expert, { q: 'synthetic kpved class' }, 'kk')).total).toBe(0);
    expect((await grid(expert, { q: 'synthetic kpved class' }, 'en')).total).toBe(ROWS);
    const values = (actor: AuthUser, dimension: string, q?: string, offset = 0) =>
      call('select public.forecast_workspace_values($1,$2,$3,$4,$5::jsonb) v', [actor.role, actor.id, actor.organizationId, 'ru',
        JSON.stringify({ expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId, editionId: edition, dimension, size: 30, offset, ...(q ? { q } : {}) })]);
    for (const actor of [expert, maker.actor])
      for (const dimension of ['source', 'kpvedCode', 'tnVedCode', 'subcommodity']) {
        await measure(`forecast_workspace_values:${actor.role}:${dimension}`, () => values(actor, dimension));
        await measure(`forecast_workspace_values:${actor.role}:${dimension}:q`, () => values(actor, dimension, '1'));
      }
    await measure('forecast_workspace_values:expert:subcommodity:last', () => values(expert, 'subcommodity', undefined, 20_970));
    // Plans of the hot statements, for the record (not asserted): the gate's first page over the view,
    // the source-order page and a filtered count over the projection.
    const plans = await owner.connect();
    const explained: Record<string, string[]> = {};
    try {
      await plans.query("set work_mem='4MB'");
      const size = (await plans.query('select pg_column_size(classification_labels) b from forecast_publication where version_id=$1', [version])).rows[0].b;
      console.log(`FORECAST_VOLUME_PLAN labels_jsonb_bytes ${size}`);
      for (const [name, text] of [
        ['view_first_page', 'select line_id from forecast_edition_lines l where l.is_current and l.version_id=$1 order by l.line_id limit 51'],
        ['projection_row_page', 'select line_id from forecast_edition_row r where r.version_id=$1 order by r.row_number offset 76990 limit 10'],
        ['projection_search_count', "select count(*) from forecast_edition_row r where r.version_id=$1 and strpos(r.search_text,'item 7654')>0"],
      ] as const) {
        const plan = (await plans.query(`explain (analyze, buffers, format text) ${text}`, [version])).rows.map((r) => r['QUERY PLAN'] as string);
        console.log(`FORECAST_VOLUME_PLAN ${name}\n${plan.join('\n')}`);
        explained[name] = plan;
      }
      const map = JSON.stringify((await plans.query(liveMap, [version])).rows[0].m);
      await plans.query('set plan_cache_mode=force_generic_plan');
      for (const [name, text] of liveNamePlans) {
        await plans.query(`prepare live_names_plan(uuid,jsonb) as ${text}`);
        const plan = (await plans.query(`explain (analyze, buffers, format text) execute live_names_plan(${pg.escapeLiteral(version)},${pg.escapeLiteral(map)})`))
          .rows.map((r) => r['QUERY PLAN'] as string);
        await plans.query('deallocate live_names_plan');
        console.log(`FORECAST_VOLUME_PLAN ${name}\n${plan.join('\n')}`);
        explained[name] = plan;
      }
      await plans.query('reset plan_cache_mode');
    } finally {
      plans.release();
    }
    // The core reader and option functions, as their wrappers call them (owner, same work_mem).
    const core = await owner.connect();
    try {
      await core.query("set work_mem='4MB'; set statement_timeout='10s'");
      await measure('forecast_read_catalog', () => core.query(
        "select public.forecast_read_catalog('expert',$1,$2,'ru',null,null,null,null,null,null,null,null,50,null,null,$1,$2)", [expert.id, imbc]));
      await measure('forecast_read_catalog_options', () => core.query(
        "select public.forecast_read_catalog_options('expert',$1,$2,$1,$2,'ru',null,'subcommodity',null,null,null,25,null,null)", [expert.id, imbc]));
    } finally {
      core.release();
    }
    // The API services, inside their 5 s statement budget, return the same answers.
    const scope = { expectedAccountId: expert.id, expectedOrganizationId: imbc, layout: 'workspace' as const, size: 10, locale: 'ru' as const };
    await measure('service:workspace:expert', () => forecast.workspace(expert, scope, ip, 'staff'));
    await measure('service:workspace:manufacturer', () => forecast.workspace(maker.actor,
      { ...scope, expectedAccountId: maker.actor.id, expectedOrganizationId: maker.org }, ip));
    const first = await forecast.workspace(expert, scope, ip, 'staff');
    expect(first.total).toBe(ROWS);
    expect(first.items[0]).toMatchObject({ fpalCode: 'FP0', sourceGroup: 'A' });
    const sorted = await forecast.workspace(expert, { ...scope, sort: 'quantity', direction: 'desc' }, ip, 'staff');
    expect(Number(sorted.items[0]!.totalQuantity)).toBeGreaterThanOrEqual(Number(sorted.items[9]!.totalQuantity));

    // The projection holds FPAL: the runtime role reads it only through the reader functions (GEN-08).
    for (const table of ['forecast_edition_row', 'forecast_edition_label', 'forecast_edition_summary'])
      await expect(runtime.query(`select 1 from public.${table} limit 1`)).rejects.toMatchObject({ code: '42501' });
    writeNativeArtifact('forecast-read-volume.json', JSON.stringify({ rows: ROWS, publishMs, limitMs: LIMIT_MS, timings }, null, 2) + '\n');
    writeNativeArtifact('forecast-read-volume-plans.json', JSON.stringify(explained, null, 2) + '\n');
    console.log('FORECAST_VOLUME ' + JSON.stringify({ publishMs, timings }));
    const slow = Object.entries(timings).filter(([, ms]) => ms > LIMIT_MS);
    expect(slow).toEqual([]);
  } finally {
    await runtime?.end();
    if (roleCreated) await owner.query(`drop owned by ${pg.escapeIdentifier(role)}; drop role ${pg.escapeIdentifier(role)}`);
    await owner.end();
  }
}, 1_800_000);
