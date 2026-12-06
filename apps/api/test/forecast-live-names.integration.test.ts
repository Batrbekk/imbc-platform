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
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// P1-№3 (designer pack 1, item 3; owner's ruling 06.12.2026, migration 0129): a published edition shows the
// category, subcategory and unit names the reference has now. The current translation in the reader's language
// wins; without one the name frozen at publication stays. The immutable edition tables are not rewritten.
// Synthetic names only: the real book's category names are under NDA.
const ip = '192.0.2.129';

type Item = { description: string; commodity: { id: string; name: string }; subcommodity: { id: string | null; name: string };
  unit: { id: string; name: string } };

it.skipIf(!process.env.TEST_DATABASE_URL)('P1-№3: category, subcategory and unit names of a published edition follow the current reference translation', async () => {
  const owner = openTestPool();
  const role = 'forecast_live_' + randomUUID().replaceAll('-', '');
  let runtime: pg.Pool | undefined;
  let roleCreated = false;
  try {
    await resetDatabase(owner);
    await migrateThrough(owner);
    const imbc = (await owner.query<{ id: string }>("select id from organizations where type='imbc'")).rows[0]!.id;
    const email = 'expert@forecast-live-names.local';
    const expertId = (await owner.query<{ id: string }>(
      "insert into user_accounts(organization_id,role,state,email) values($1,'expert','active',$2) returning id", [imbc, email])).rows[0]!.id;
    const expert: AuthUser = { id: expertId, organizationId: imbc, organizationType: 'imbc', email, role: 'expert', locale: 'ru', fullName: null };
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

    // Reference entries with the names they have at publication: English everywhere, two Russian names.
    async function entry(dictionary: string, code: string, names: Record<string, string>, parent: string | null = null) {
      const id = (await owner.query<{ id: string }>(
        'insert into dictionary_entry(dictionary_id,code,parent_entry_id) select id,$2,$3 from dictionary where code=$1 returning id',
        [dictionary, code, parent])).rows[0]!.id;
      for (const [language, name] of Object.entries(names))
        await owner.query('insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,$2,$3)', [id, language, name]);
      return id;
    }
    const valves = await entry('forecast_commodity', 'live-valves', { en: 'Test Valves', ru: 'Тестовый клапан (прежнее)' });
    const pumps = await entry('forecast_commodity', 'live-pumps', { en: 'Test Pumps', ru: 'Тестовые насосы' });
    const gaskets = await entry('forecast_commodity', 'live-gaskets', { en: 'Test Gaskets' });
    const seats = await entry('forecast_subcommodity', 'live-seats', { en: 'Test Seats' }, valves);
    const casings = await entry('forecast_subcommodity', 'live-casings', { en: 'Test Casings' }, pumps);
    const rings = await entry('forecast_subcommodity', 'live-rings', { en: 'Test Rings' }, gaskets);
    const pieces = await entry('unit', 'live-pieces', { en: 'Test pieces' });
    const kilograms = await entry('unit', 'live-kilograms', { en: 'Test kilograms' });
    await owner.query("insert into dictionary_entry(dictionary_id,code) select id,'0848199999' from dictionary where code='tn_ved' on conflict do nothing");

    await owner.query(`create role ${pg.escapeIdentifier(role)} nologin`);
    roleCreated = true;
    await applyAppRoleGrants(owner, role);
    runtime = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 4 });
    const db = drizzle(runtime, { schema, casing: 'snake_case' });
    const audit = new AuditService(db);
    const intake = new ForecastIntakeService(runtime, audit);
    const editions = new ForecastPublicationService(runtime, audit);

    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('consolidated');
    sheet.addRow(['id', 'KPVED_code', 'KPVED_name', 'TNVED_code', 'FPAL Code', 'Commodity name', 'sub_commodity_name',
      'Full Description', 'Unit of Measure', 'Total Estimated until 2031']);
    sheet.addRow(['live-1', null, null, '0848199999', null, 'Valves', 'Seats', 'Synthetic gate body', 'Pieces', 5]);
    sheet.addRow(['live-2', null, null, '0848199999', null, 'Valves', 'Seats', 'Synthetic stem', 'Pieces', 3]);
    sheet.addRow(['live-3', null, null, '0848199999', null, 'Pumps', 'Casings', 'Synthetic casing', 'Kilograms', 7]);
    sheet.addRow(['live-4', null, null, '0848199999', null, 'Gaskets', 'Rings', 'Synthetic gasket', 'Kilograms', 2]);
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    const input = { horizonEndYear: 2031, approvedAliases: {
      commodities: [{ source: 'Valves', dictionaryEntryId: valves }, { source: 'Pumps', dictionaryEntryId: pumps }, { source: 'Gaskets', dictionaryEntryId: gaskets }],
      subcommodities: [{ source: 'Seats', dictionaryEntryId: seats, parentCommodityId: valves },
        { source: 'Casings', dictionaryEntryId: casings, parentCommodityId: pumps }, { source: 'Rings', dictionaryEntryId: rings, parentCommodityId: gaskets }],
      units: [{ source: 'Pieces', dictionaryEntryId: pieces }, { source: 'Kilograms', dictionaryEntryId: kilograms }],
      kpved: [],
    } };
    const review = await intake.reviewPreparation(expert, bytes, input, ip);
    const approval = await intake.approvePreparation(expert, bytes, {
      ...input, reviewedSourceSha256: review.sourceSha256, reviewedReferenceSha256: review.referenceSha256, statement: forecastPreparationStatement,
    }, ip);
    const version = (await intake.stage(expert, bytes, { ...input, preparationApprovalId: approval.approvalId }, ip)).versionId;
    await runtime.query('select portal_forecast_save($1,$2,$3,0,$4,$5,null)', [expert.id, imbc, version, 'Live names', '']);
    const preview = await editions.preview(expert, version, ip);
    await runtime.query('select portal_forecast_publish($1,$2,$3,$4,$5,$6,$7,1,null,null)', [
      expert.id, imbc, version, randomUUID(), preview.expectedCurrentVersionId, preview.scopeSha256, forecastPublicationStatement]);

    const call = async (text: string, values: unknown[]) => (await runtime!.query(text, values)).rows[0]!.v;
    const lines = async (fn: string, actor: AuthUser, locale: string, text: string | null = null) =>
      (await call(`select public.${fn}($1,$2,$3,$4,null,null,null,null,null,null,null,50,null,null,$1,$2) v`,
        [actor.id, actor.organizationId, locale, text])).items as Item[];
    const options = async (fn: string, actor: AuthUser, locale: string, dimension: string, text: string | null = null, commodity: string | null = null) =>
      (await call(`select public.${fn}($1,$2,$1,$2,$3,$4,$5,$6,$7,null,25,null,null) v`,
        [actor.id, actor.organizationId, locale, version, dimension, text, commodity])).items as { id: string; name: string }[];
    const grid = async (actor: AuthUser, locale: string, query: Record<string, unknown> = {}) =>
      (await call('select public.forecast_workspace_read($1,$2,$3,$4,$5::jsonb) v', [actor.role, actor.id, actor.organizationId, locale,
        JSON.stringify({ expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId, size: 10, ...query })])) as { total: number; items: Item[] };
    const values = async (actor: AuthUser, locale: string, q?: string) =>
      (await call('select public.forecast_workspace_values($1,$2,$3,$4,$5::jsonb) v', [actor.role, actor.id, actor.organizationId, locale,
        JSON.stringify({ expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId, editionId: version, dimension: 'subcommodity', size: 30, ...(q ? { q } : {}) })])).items as string[];
    const names = (items: Item[]) => Object.fromEntries(items.map((i) => [i.description, [i.commodity.name, i.subcommodity.name, i.unit.name]]));
    const readers = [['forecast_expert_read', 'forecast_expert_options', expert], ['forecast_manufacturer_read', 'forecast_manufacturer_options', maker.actor]] as const;

    // As published: the frozen names.
    expect(names(await lines('forecast_expert_read', expert, 'ru'))['Synthetic gate body']).toEqual(['Тестовый клапан (прежнее)', 'Test Seats', 'Test pieces']);
    expect((await grid(expert, 'ru', { sort: 'commodity' })).items.map((i) => i.description))
      .toEqual(['Synthetic gasket', 'Synthetic casing', 'Synthetic gate body', 'Synthetic stem']);
    const frozen = (await owner.query('select commodity_id,commodity_ru,subcommodity_ru,unit_ru from forecast_edition_row where version_id=$1 order by row_number', [version])).rows;

    // The reference changes after publication: new Russian and Kazakh names, one Russian name removed.
    await owner.query("update dictionary_entry_translation set name='Тестовая арматура' where dictionary_entry_id=$1 and language='ru'", [valves]);
    await owner.query("insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,'kk','Сынақ арматурасы'),($2,'ru','Тестовые сёдла'),($3,'ru','Тестовые штуки')",
      [valves, seats, pieces]);
    await owner.query("delete from dictionary_entry_translation where dictionary_entry_id=$1 and language='ru'", [pumps]);

    const ru = {
      'Synthetic gate body': ['Тестовая арматура', 'Тестовые сёдла', 'Тестовые штуки'],
      'Synthetic stem': ['Тестовая арматура', 'Тестовые сёдла', 'Тестовые штуки'],
      // No current Russian name: the one frozen at publication.
      'Synthetic casing': ['Тестовые насосы', 'Test Casings', 'Test kilograms'],
      'Synthetic gasket': ['Test Gaskets', 'Test Rings', 'Test kilograms'],
    };
    const kk = {
      'Synthetic gate body': ['Сынақ арматурасы', 'Test Seats', 'Test pieces'],
      'Synthetic stem': ['Сынақ арматурасы', 'Test Seats', 'Test pieces'],
      'Synthetic casing': ['Тестовые насосы', 'Test Casings', 'Test kilograms'],
      'Synthetic gasket': ['Test Gaskets', 'Test Rings', 'Test kilograms'],
    };
    const en = {
      'Synthetic gate body': ['Test Valves', 'Test Seats', 'Test pieces'],
      'Synthetic stem': ['Test Valves', 'Test Seats', 'Test pieces'],
      'Synthetic casing': ['Test Pumps', 'Test Casings', 'Test kilograms'],
      'Synthetic gasket': ['Test Gaskets', 'Test Rings', 'Test kilograms'],
    };
    for (const [read, choose, actor] of readers) {
      // The Manufacturer's table and the staff list (forecast_read_catalog).
      expect(names(await lines(read, actor, 'ru'))).toEqual(ru);
      expect(names(await lines(read, actor, 'kk'))).toEqual(kk);
      expect(names(await lines(read, actor, 'en'))).toEqual(en);
      expect((await lines(read, actor, 'ru', 'тестовая арм')).map((i) => i.description)).toEqual(['Synthetic gate body', 'Synthetic stem']);
      expect((await lines(read, actor, 'ru', 'сёдла')).map((i) => i.description).sort()).toEqual(['Synthetic gate body', 'Synthetic stem']);
      expect(await lines(read, actor, 'ru', 'прежнее')).toEqual([]);
      expect((await lines(read, actor, 'kk', 'сынақ')).map((i) => i.commodity.id)).toEqual([valves, valves]);
      // Filter choices and their names (forecast_read_catalog_options).
      expect(await options(choose, actor, 'ru', 'commodity')).toEqual([
        { id: gaskets, name: 'Test Gaskets' }, { id: valves, name: 'Тестовая арматура' }, { id: pumps, name: 'Тестовые насосы' }]);
      expect(await options(choose, actor, 'ru', 'commodity', 'арматур')).toEqual([{ id: valves, name: 'Тестовая арматура' }]);
      expect(await options(choose, actor, 'en', 'commodity', 'valves')).toEqual([{ id: valves, name: 'Test Valves' }]);
      expect(await options(choose, actor, 'ru', 'subcommodity', null, valves)).toEqual([{ id: seats, name: 'Тестовые сёдла' }]);
      expect(await options(choose, actor, 'ru', 'unit')).toEqual([{ id: kilograms, name: 'Test kilograms' }, { id: pieces, name: 'Тестовые штуки' }]);
      expect(await options(choose, actor, 'kk', 'commodity', 'сынақ')).toEqual([{ id: valves, name: 'Сынақ арматурасы' }]);

      // The workspace grid of the SME and administrator desk, the compact table and the Manufacturer.
      expect(names((await grid(actor, 'ru')).items)).toEqual(ru);
      expect(names((await grid(actor, 'kk')).items)).toEqual(kk);
      expect(names((await grid(actor, 'en')).items)).toEqual(en);
      const search = await grid(actor, 'ru', { q: 'тестовая арм' });
      expect(search.total).toBe(2);
      expect(search.items.map((i) => i.commodity.name)).toEqual(['Тестовая арматура', 'Тестовая арматура']);
      expect((await grid(actor, 'ru', { q: 'прежнее' })).total).toBe(0);
      expect((await grid(actor, 'ru', { q: 'тестовые шт' })).total).toBe(2);
      expect((await grid(actor, 'ru', { sort: 'commodity' })).items.map((i) => i.description))
        .toEqual(['Synthetic gasket', 'Synthetic gate body', 'Synthetic stem', 'Synthetic casing']);
      expect((await grid(actor, 'ru', { sort: 'unit', direction: 'desc' })).items.map((i) => i.unit.name))
        .toEqual(['Тестовые штуки', 'Тестовые штуки', 'Test kilograms', 'Test kilograms']);
      expect((await grid(actor, 'ru', { commodityIds: [valves] })).items.map((i) => i.commodity.name)).toEqual(['Тестовая арматура', 'Тестовая арматура']);
      // The subcategory filter works by its displayed name.
      expect(await values(actor, 'ru')).toEqual(['Test Casings', 'Test Rings', 'Тестовые сёдла']);
      expect(await values(actor, 'ru', 'сёдл')).toEqual(['Тестовые сёдла']);
      expect(await values(actor, 'en', 'seat')).toEqual(['Test Seats']);
      expect((await grid(actor, 'ru', { subcommodityNames: ['Тестовые сёдла'] })).total).toBe(2);
      expect((await grid(actor, 'en', { subcommodityNames: ['Test Seats'] })).total).toBe(2);
    }

    // Category documents of the edition.
    const documents = (await owner.query('select public.portal_forecast_items($1,$2,false) v', [version, 'ru'])).rows[0].v as { commodityId: string; label: string }[];
    expect(Object.fromEntries(documents.map((d) => [d.commodityId, d.label])))
      .toEqual({ [valves]: 'Тестовая арматура', [pumps]: 'Тестовые насосы', [gaskets]: 'Test Gaskets' });

    // The immutable projection is as published; the runtime role still reads it only through the functions.
    expect((await owner.query('select commodity_id,commodity_ru,subcommodity_ru,unit_ru from forecast_edition_row where version_id=$1 order by row_number', [version])).rows).toEqual(frozen);
    expect(frozen[0]).toMatchObject({ commodity_ru: 'Тестовый клапан (прежнее)', subcommodity_ru: 'Test Seats', unit_ru: 'Test pieces' });
    await expect(runtime.query('select 1 from public.forecast_edition_row limit 1')).rejects.toMatchObject({ code: '42501' });
    const functions = (await owner.query<{ name: string; definer: boolean; config: string[] | null; runtime: boolean; everyone: boolean }>(`
      select p.proname name,p.prosecdef definer,p.proconfig config,has_function_privilege($1,p.oid,'execute') runtime,
        coalesce(p.proacl::text ~ '(^|[{,])=X','true'::boolean) everyone
      from pg_proc p where p.pronamespace='public'::regnamespace and p.proname = any($2) order by p.proname`,
    [role, ['forecast_read_catalog', 'forecast_read_catalog_options', 'forecast_workspace_read', 'forecast_workspace_values', 'portal_forecast_items']])).rows;
    expect(functions).toEqual([
      { name: 'forecast_read_catalog', definer: false, config: ['search_path=pg_catalog, public, pg_temp'], runtime: false, everyone: false },
      { name: 'forecast_read_catalog_options', definer: false, config: ['search_path=pg_catalog, public, pg_temp'], runtime: false, everyone: false },
      { name: 'forecast_workspace_read', definer: true, config: ['search_path=pg_catalog, public, pg_temp'], runtime: true, everyone: false },
      { name: 'forecast_workspace_values', definer: true, config: ['search_path=pg_catalog, public, pg_temp'], runtime: true, everyone: false },
      { name: 'portal_forecast_items', definer: false, config: ['search_path=pg_catalog, public, pg_temp'], runtime: false, everyone: false },
    ]);
  } finally {
    await runtime?.end();
    if (roleCreated) await owner.query(`drop owned by ${pg.escapeIdentifier(role)}; drop role ${pg.escapeIdentifier(role)}`);
    await owner.end();
  }
}, 300_000);
