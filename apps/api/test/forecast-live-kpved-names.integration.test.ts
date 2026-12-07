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

// P2 (06.12.2026; FC-04, FC-05, ADM-08; migration 0132, continues 0129 / P1-№3): the KPVED name of a published forecast row is the
// current translation of its KPVED entry in the reader's language, for the Manufacturer and for IMBC staff alike;
// without one the name frozen at publication (the book's KPVED_name) stays. The TN VED name follows the reference in
// the reader's language. Display, the text search and the KPVED-name sort use the shown name. Synthetic names only.
const ip = '192.0.2.132';
const TEMP = (code: string) => `${code} — наименование не загружено (временно)`;

type Item = { description: string; kpvedName: string | null; tnVedName?: string | null };

it.skipIf(!process.env.TEST_DATABASE_URL)('P2: the KPVED and TN VED names of a published edition follow the current reference translation in every reader', async () => {
  const owner = openTestPool();
  const role = 'forecast_kpved_' + randomUUID().replaceAll('-', '');
  let runtime: pg.Pool | undefined;
  let roleCreated = false;
  try {
    await resetDatabase(owner);
    await migrateThrough(owner);
    const imbc = (await owner.query<{ id: string }>("select id from organizations where type='imbc'")).rows[0]!.id;
    async function staff(kind: 'expert' | 'director'): Promise<AuthUser> {
      const email = `${kind}@forecast-live-kpved.local`;
      const id = (await owner.query<{ id: string }>(
        "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id", [imbc, kind, email])).rows[0]!.id;
      return { id, organizationId: imbc, organizationType: 'imbc', email, role: kind, locale: 'ru', fullName: null };
    }
    const expert = await staff('expert'), director = await staff('director');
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

    async function entry(dictionary: string, code: string, names: Record<string, string>, parent: string | null = null) {
      const id = (await owner.query<{ id: string }>(
        'insert into dictionary_entry(dictionary_id,code,parent_entry_id) select id,$2,$3 from dictionary where code=$1 returning id',
        [dictionary, code, parent])).rows[0]!.id;
      for (const [language, name] of Object.entries(names))
        await owner.query('insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,$2,$3)', [id, language, name]);
      return id;
    }
    const valves = await entry('forecast_commodity', 'kpved-live-valves', { en: 'Test Valves' });
    const seats = await entry('forecast_subcommodity', 'kpved-live-seats', { en: 'Test Seats' }, valves);
    const pieces = await entry('unit', 'kpved-live-pieces', { en: 'Test pieces' });
    // At publication the reference has the temporary names of 06.12.2026, as on the stand.
    const steel = await entry('kpved', '99.11.23', { ru: TEMP('99.11.23'), kk: TEMP('99.11.23') });
    const fittings = await entry('kpved', '99.14.13', { ru: TEMP('99.14.13') });
    await owner.query("insert into dictionary_entry(dictionary_id,code) select id,'0848199999' from dictionary where code='tn_ved' on conflict do nothing");
    const tnVed = (await owner.query<{ id: string }>(
      "select e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id where d.code='tn_ved' and e.code='0848199999'")).rows[0]!.id;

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
    sheet.addRow(['kp-1', '99.11.23', 'Книжное название 1', '0848199999', null, 'Valves', 'Seats', 'Synthetic beam', 'Pieces', 5]);
    sheet.addRow(['kp-2', '99.11.23', 'Книжное название 1', '0848199999', null, 'Valves', 'Seats', 'Synthetic girder', 'Pieces', 3]);
    sheet.addRow(['kp-3', '99.14.13', 'Книжное название 3', '0848199999', null, 'Valves', 'Seats', 'Synthetic fitting', 'Pieces', 7]);
    sheet.addRow(['kp-4', null, null, '0848199999', null, 'Valves', 'Seats', 'Synthetic washer', 'Pieces', 2]);
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    const input = { horizonEndYear: 2031, approvedAliases: {
      commodities: [{ source: 'Valves', dictionaryEntryId: valves }],
      subcommodities: [{ source: 'Seats', dictionaryEntryId: seats, parentCommodityId: valves }],
      units: [{ source: 'Pieces', dictionaryEntryId: pieces }],
      kpved: [{ source: '99.11.23', dictionaryEntryId: steel }, { source: '99.14.13', dictionaryEntryId: fittings }],
    } };
    const review = await intake.reviewPreparation(expert, bytes, input, ip);
    const approval = await intake.approvePreparation(expert, bytes, {
      ...input, reviewedSourceSha256: review.sourceSha256, reviewedReferenceSha256: review.referenceSha256, statement: forecastPreparationStatement,
    }, ip);
    const version = (await intake.stage(expert, bytes, { ...input, preparationApprovalId: approval.approvalId }, ip)).versionId;
    await runtime.query('select portal_forecast_save($1,$2,$3,0,$4,$5,null)', [expert.id, imbc, version, 'Live KPVED names', '']);
    const preview = await editions.preview(expert, version, ip);
    await runtime.query('select portal_forecast_publish($1,$2,$3,$4,$5,$6,$7,1,null,null)', [
      expert.id, imbc, version, randomUUID(), preview.expectedCurrentVersionId, preview.scopeSha256, forecastPublicationStatement]);
    const frozen = (await owner.query('select row_number,kpved_name,kpved_entry_id,search_text from forecast_edition_row where version_id=$1 order by row_number', [version])).rows;
    expect(frozen.map((r) => [r.kpved_name, r.kpved_entry_id])).toEqual([
      ['Книжное название 1', steel], ['Книжное название 1', steel], ['Книжное название 3', fittings], [null, null]]);

    const call = async (text: string, values: unknown[]) => (await runtime!.query(text, values)).rows[0]!.v;
    const lines = async (fn: string, actor: AuthUser, locale: string, text: string | null = null) =>
      (await call(`select public.${fn}($1,$2,$3,$4,null,null,null,null,null,null,null,50,null,null,$1,$2) v`,
        [actor.id, actor.organizationId, locale, text])).items as Item[];
    const grid = async (actor: AuthUser, locale: string, query: Record<string, unknown> = {}) =>
      (await call('select public.forecast_workspace_read($1,$2,$3,$4,$5::jsonb) v', [actor.role, actor.id, actor.organizationId, locale,
        JSON.stringify({ expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId, size: 10, ...query })])) as { total: number; items: Item[] };
    const kpved = (items: Item[]) => Object.fromEntries(items.map((i) => [i.description, i.kpvedName]));
    const tn = (items: Item[]) => [...new Set(items.map((i) => i.tnVedName))];
    const order = (items: Item[]) => items.map((i) => i.description);
    const readers = [['forecast_manufacturer_read', maker.actor], ['forecast_expert_read', expert], ['forecast_director_read', director]] as const;

    // Before the reference changes: the temporary reference names where the entry has one, otherwise the book's.
    const before = {
      ru: { 'Synthetic beam': TEMP('99.11.23'), 'Synthetic girder': TEMP('99.11.23'), 'Synthetic fitting': TEMP('99.14.13'), 'Synthetic washer': null },
      kk: { 'Synthetic beam': TEMP('99.11.23'), 'Synthetic girder': TEMP('99.11.23'), 'Synthetic fitting': 'Книжное название 3', 'Synthetic washer': null },
    };
    for (const [read, actor] of readers) {
      expect(kpved(await lines(read, actor, 'ru'))).toEqual(before.ru);
      expect(kpved(await lines(read, actor, 'kk'))).toEqual(before.kk);
    }

    // 06.12.2026: the official names replace the temporary ones (ru for both codes, kk for one); TN VED gets names.
    await owner.query("update dictionary_entry_translation set name='Стальные конструкции (синт.)' where dictionary_entry_id=$1 and language='ru'", [steel]);
    await owner.query("update dictionary_entry_translation set name='Шойын бұйымдары (синт.)' where dictionary_entry_id=$1 and language='kk'", [steel]);
    await owner.query("update dictionary_entry_translation set name='Арматура синтетическая' where dictionary_entry_id=$1 and language='ru'", [fittings]);
    await owner.query("insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,'ru','Синтетический ТН ВЭД'),($1,'kk','Синтетикалық ТН СЭҚ')", [tnVed]);

    const ru = { 'Synthetic beam': 'Стальные конструкции (синт.)', 'Synthetic girder': 'Стальные конструкции (синт.)',
      'Synthetic fitting': 'Арматура синтетическая', 'Synthetic washer': null };
    // No current Kazakh name of 99.14.13: the name frozen at publication.
    const kk = { 'Synthetic beam': 'Шойын бұйымдары (синт.)', 'Synthetic girder': 'Шойын бұйымдары (синт.)',
      'Synthetic fitting': 'Книжное название 3', 'Synthetic washer': null };
    const en = { 'Synthetic beam': 'Книжное название 1', 'Synthetic girder': 'Книжное название 1',
      'Synthetic fitting': 'Книжное название 3', 'Synthetic washer': null };
    for (const [read, actor] of readers) {
      // The Manufacturer's table and the staff/director lists (forecast_read_catalog) and their text search.
      expect(kpved(await lines(read, actor, 'ru'))).toEqual(ru);
      expect(kpved(await lines(read, actor, 'kk'))).toEqual(kk);
      expect(kpved(await lines(read, actor, 'en'))).toEqual(en);
      expect(order(await lines(read, actor, 'ru', 'стальные констр'))).toEqual(['Synthetic beam', 'Synthetic girder']);
      expect(order(await lines(read, actor, 'kk', 'шойын'))).toEqual(['Synthetic beam', 'Synthetic girder']);
      expect(order(await lines(read, actor, 'kk', 'книжное название 3'))).toEqual(['Synthetic fitting']);
      expect(order(await lines(read, actor, 'en', 'книжное название 1'))).toEqual(['Synthetic beam', 'Synthetic girder']);
      // Neither the replaced temporary name nor the hidden book name is found.
      expect(await lines(read, actor, 'ru', 'не загружено')).toEqual([]);
      expect(await lines(read, actor, 'ru', 'книжное название')).toEqual([]);
      expect(await lines(read, actor, 'kk', 'книжное название 1')).toEqual([]);
    }
    for (const actor of [maker.actor, expert, director]) {
      // The workspace grid of the SME and administrator desk, the compact table and the Manufacturer.
      expect(kpved((await grid(actor, 'ru')).items)).toEqual(ru);
      expect(kpved((await grid(actor, 'kk')).items)).toEqual(kk);
      expect(kpved((await grid(actor, 'en')).items)).toEqual(en);
      expect(tn((await grid(actor, 'ru')).items)).toEqual(['Синтетический ТН ВЭД']);
      expect(tn((await grid(actor, 'kk')).items)).toEqual(['Синтетикалық ТН СЭҚ']);
      expect(tn((await grid(actor, 'en')).items)).toEqual([null]);
      expect((await grid(actor, 'ru', { q: 'стальные констр' })).total).toBe(2);
      expect((await grid(actor, 'kk', { q: 'шойын' })).total).toBe(2);
      expect((await grid(actor, 'kk', { q: 'книжное название 3' })).total).toBe(1);
      expect((await grid(actor, 'en', { q: 'книжное название' })).total).toBe(3);
      expect((await grid(actor, 'ru', { q: 'не загружено' })).total).toBe(0);
      expect((await grid(actor, 'ru', { q: 'книжное название' })).total).toBe(0);
      expect((await grid(actor, 'kk', { q: 'книжное название 1' })).total).toBe(0);
      expect((await grid(actor, 'kk', { q: 'синтетикалық тн' })).total).toBe(4);
      // The description and the code are still found through the stored words.
      expect(order((await grid(actor, 'ru', { q: 'synthetic gir' })).items)).toEqual(['Synthetic girder']);
      expect((await grid(actor, 'kk', { q: '99.14' })).total).toBe(1);
      // Sorting by the shown KPVED name (frozen order would be beam, girder, fitting).
      expect(order((await grid(actor, 'ru', { sort: 'kpvedName' })).items))
        .toEqual(['Synthetic fitting', 'Synthetic beam', 'Synthetic girder', 'Synthetic washer']);
      expect(order((await grid(actor, 'kk', { sort: 'kpvedName' })).items))
        .toEqual(['Synthetic fitting', 'Synthetic beam', 'Synthetic girder', 'Synthetic washer']);
      expect(order((await grid(actor, 'ru', { sort: 'kpvedName', direction: 'desc' })).items))
        .toEqual(['Synthetic beam', 'Synthetic girder', 'Synthetic fitting', 'Synthetic washer']);
    }
    // A Russian name removed from the reference: the name frozen at publication again, shown and found.
    await owner.query("delete from dictionary_entry_translation where dictionary_entry_id=$1 and language='ru'", [fittings]);
    for (const [read, actor] of readers) {
      expect(kpved(await lines(read, actor, 'ru'))['Synthetic fitting']).toBe('Книжное название 3');
      expect(order(await lines(read, actor, 'ru', 'книжное название'))).toEqual(['Synthetic fitting']);
      expect(kpved((await grid(actor, 'ru')).items)['Synthetic fitting']).toBe('Книжное название 3');
      expect((await grid(actor, 'ru', { q: 'книжное название' })).total).toBe(1);
    }

    // The immutable projection is as published; the functions keep their security attributes and grants.
    expect((await owner.query('select row_number,kpved_name,kpved_entry_id,search_text from forecast_edition_row where version_id=$1 order by row_number', [version])).rows).toEqual(frozen);
    const functions = (await owner.query<{ name: string; definer: boolean; config: string[] | null; runtime: boolean; everyone: boolean }>(`
      select p.proname name,p.prosecdef definer,p.proconfig config,has_function_privilege($1,p.oid,'execute') runtime,
        coalesce(p.proacl::text ~ '(^|[{,])=X','true'::boolean) everyone
      from pg_proc p where p.pronamespace='public'::regnamespace and p.proname = any($2) order by p.proname`,
    [role, ['forecast_read_catalog', 'forecast_workspace_read']])).rows;
    expect(functions).toEqual([
      { name: 'forecast_read_catalog', definer: false, config: ['search_path=pg_catalog, public, pg_temp'], runtime: false, everyone: false },
      { name: 'forecast_workspace_read', definer: true, config: ['search_path=pg_catalog, public, pg_temp'], runtime: true, everyone: false },
    ]);
  } finally {
    await runtime?.end();
    if (roleCreated) await owner.query(`drop owned by ${pg.escapeIdentifier(role)}; drop role ${pg.escapeIdentifier(role)}`);
    await owner.end();
  }
}, 300_000);
