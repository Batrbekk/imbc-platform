import 'reflect-metadata';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { ManufacturerForecastController } from '../src/modules/forecast/forecast-read.controller.js';
import { randomUUID } from 'node:crypto';
import { forecastPreparationStatement, forecastPublicationStatement, forecastResolutionStatement } from '@imbc/contracts';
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
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

const ip = '192.0.2.71';
const heading = ['filter', 'Commodity_group', 'KPVED_code', 'KPVED_name', 'TNVED_code', 'FPAL_code', 'Commodity_name',
  'Sub_commodity_name', 'Full_Description', 'Unit_of_Measure', 'Total_Estimated_until_2031'];
// Synthetic rows only. Row 4 is negative, row 5 has no TN VED code: both wait for a decision.
const rows = [
  ['x', 'A', '28.14.13', 'Synthetic taps', '8481 80 519 0', 'FP-SYN-1', 'Synthetic Valves', 'Ball valve DN50', 'Ball valve for the Tengiz field', 'PCS', 10],
  ['x', 'B', '28.14.13', 'Synthetic taps', '8481 80 519 0', 'FP-SYN-2', 'Synthetic Valves', 'Gate valve', 'Gate valve as Synthetic Basin Operator asks', 'pcs', '5.5'],
  ['x', 'C', '25.11.23', 'Synthetic structures', '7308 90 980 9', 'FP-SYN-3', 'Synthetic Steel', 'Platform grating', 'Galvanised grating', 'Tonne', -2],
  ['x', 'C', '25.11.23', 'Synthetic structures', 'N/A', 'FP-SYN-4', 'Synthetic Steel', 'Stair tread', 'Stair tread', 'Tonne', 3],
];
async function book() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Synthetic sheet');
  sheet.addRow(heading);
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

// FC-05, FC-10 / решение IMBC 01.12.2026: книга заполняет свои справочники, подкатегория — текст строки,
// Commodity_group — группа строки, FPAL хранится и виден только сотрудникам IMBC (GEN-08: проверка на сервере).
it.skipIf(!process.env.TEST_DATABASE_URL)('FC-10: the approved single-sheet book is staged, decided and published; FPAL is visible to IMBC staff only', async () => {
  const owner = openTestPool();
  const role = 'forecast_book_' + randomUUID().replaceAll('-', '');
  let runtime: pg.Pool | undefined;
  let roleCreated = false;
  try {
    await resetDatabase(owner);
    await migrateThrough(owner);
    const imbc = (await owner.query<{ id: string }>("select id from organizations where type='imbc'")).rows[0]!.id;
    await owner.query("insert into organizations(type,name) values('operator','Synthetic Basin Operator')");
    async function staff(kind: 'expert' | 'director' | 'administrator'): Promise<AuthUser> {
      const email = `${kind}@forecast-book.local`;
      const id = (await owner.query<{ id: string }>(
        "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id", [imbc, kind, email])).rows[0]!.id;
      return { id, organizationId: imbc, organizationType: 'imbc', email, role: kind, locale: 'en', fullName: null };
    }
    const expert = await staff('expert'), director = await staff('director'), admin = await staff('administrator');
    const maker = await seedSubmissionProfile(owner);
    const workflow = await createVerifiedFixtureWorkflow(owner);
    try { await workflow.verify(maker); } finally { await workflow.close(); }
    const current = (await owner.query<{ id: string }>('select id from nda_version where is_current')).rows[0]?.id
      ?? (await owner.query<{ id: string }>(
        "insert into nda_version(version_number,body,is_current) values(1,'Synthetic NDA',true) returning id")).rows[0]!.id;
    const consent = (await owner.query<{ id: string }>(
      'insert into account_nda_acceptance(user_account_id,organization_id,nda_version_id,accepted_at,ip_address) values($1,$2,$3,now(),$4) returning id',
      [maker.actor.id, maker.org, current, ip])).rows[0]!.id;
    await owner.query(
      `insert into nda_acceptance(profile_id,organization_id,nda_version_id,account_nda_acceptance_id,accepted_at,ip_address)
       select $1,c.organization_id,c.nda_version_id,c.id,c.accepted_at,c.ip_address from account_nda_acceptance c where c.id=$2`,
      [maker.profile, consent]);

    await owner.query(`create role ${pg.escapeIdentifier(role)} nologin`);
    roleCreated = true;
    await applyAppRoleGrants(owner, role);
    runtime = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 5 });
    const db = drizzle(runtime, { schema, casing: 'snake_case' });
    const audit = new AuditService(db);
    const intake = new ForecastIntakeService(runtime, audit);
    const editions = new ForecastPublicationService(runtime, audit);
    const forecast = new ManufacturerForecastService(db, audit);
    const bytes = await book();

    // Only the SME publisher prepares the book (SME-06).
    await expect(intake.prepareBookReferences(director, bytes, { horizonEndYear: 2031 })).rejects.toMatchObject({ code: 'forbidden' });
    // SME-06: one-file upload discovers the approved horizon; explicit administrative intake still requires it.
    await expect(intake.prepareBookReferences(admin, bytes, {}, ip)).rejects.toMatchObject({name: 'ZodError'});
    const references = await intake.prepareBookReferences(expert, bytes, {}, ip);
    expect(references.horizonEndYear).toBe(2031);
    // PCS and pcs are one unit (case-insensitive dictionary code); both spellings map to it.
    expect(references.created).toEqual({ commodities: 2, units: 2, kpved: 2, tnVed: 2 });
    expect(references.approvedAliases.subcommodities).toEqual([]);
    expect(new Set(references.approvedAliases.units.map((u) => u.dictionaryEntryId)).size).toBe(2);
    expect(references.approvedAliases.units.map((u) => u.source)).toEqual(['PCS', 'pcs', 'Tonne']);
    const names = (await owner.query<{ dictionary: string; code: string; language: string; name: string }>(`
      select d.code dictionary,e.code,t.language::text,t.name from dictionary_entry e join dictionary d on d.id=e.dictionary_id
      left join dictionary_entry_translation t on t.dictionary_entry_id=e.id
      where d.code in ('forecast_commodity','unit','kpved') and e.code in ('Synthetic Valves','PCS','28.14.13') order by 1`)).rows;
    expect(names).toEqual([
      { dictionary: 'forecast_commodity', code: 'Synthetic Valves', language: 'en', name: 'Synthetic Valves' },
      { dictionary: 'kpved', code: '28.14.13', language: 'en', name: 'Synthetic taps' },
      { dictionary: 'unit', code: 'PCS', language: 'en', name: 'PCS' },
    ]);
    const again = await intake.prepareBookReferences(expert, bytes, { horizonEndYear: 2031 }, ip);
    expect(again.created).toEqual({ commodities: 0, units: 0, kpved: 0, tnVed: 0 });
    expect(again.approvedAliases).toEqual(references.approvedAliases);
    expect((await owner.query("select count(*)::int n from audit_entries where action='forecast.references_prepared' and user_id=$1", [expert.id])).rows[0].n).toBe(2);

    const input = { horizonEndYear: 2031, approvedAliases: references.approvedAliases };
    const review = await intake.reviewPreparation(expert, bytes, input, ip);
    expect(review).toMatchObject({ sourceRows: 4, draftRows: 2, withheldRows: 2, issueCount: 2 });
    expect(review.preview).toMatchObject({ hasGroup: true, book: true });
    // FC-05: a static operator term and an operator organization of the platform; publication is not blocked.
    expect(review.sensitiveTerms).toEqual({
      rows: 2,
      terms: [{ term: 'Synthetic Basin Operator', rows: 1 }, { term: 'Tengiz', rows: 1 }],
      sample: [{ rowNumber: 2, field: 'description', term: 'Tengiz' }, { rowNumber: 3, field: 'description', term: 'Synthetic Basin Operator' }],
    });
    expect(JSON.stringify(review)).not.toContain('FP-SYN');
    const approval = await intake.approvePreparation(expert, bytes, {
      ...input, reviewedSourceSha256: review.sourceSha256, reviewedReferenceSha256: review.referenceSha256,
      statement: forecastPreparationStatement,
    }, ip);
    const staged = await intake.stage(expert, bytes, { ...input, preparationApprovalId: approval.approvalId }, ip);
    expect(staged).toMatchObject({ sourceRows: 4, draftRows: 2, withheldRows: 2, replayed: false });
    expect(await intake.stage(expert, bytes, { ...input, preparationApprovalId: approval.approvalId }, ip)).toMatchObject({
      versionId: staged.versionId, replayed: true,
    });
    const version = staged.versionId;
    expect((await owner.query('select sheet_name from forecast_intake_source where version_id=$1', [version])).rows).toEqual([{ sheet_name: 'Synthetic sheet' }]);
    expect((await owner.query(
      'select row_number,subcommodity_id,subcommodity_name,fpal_code,tn_ved_code from forecast_line where forecast_version_id=$1 order by row_number', [version])).rows).toEqual([
      { row_number: 2, subcommodity_id: null, subcommodity_name: 'Ball valve DN50', fpal_code: 'FP-SYN-1', tn_ved_code: '8481805190' },
      { row_number: 3, subcommodity_id: null, subcommodity_name: 'Gate valve', fpal_code: 'FP-SYN-2', tn_ved_code: '8481805190' },
    ]);
    expect((await owner.query('select row_number,label from forecast_source_row_group where version_id=$1 order by 1', [version])).rows.map((r) => r.label)).toEqual(['A', 'B', 'C', 'C']);

    // The SME accepts the isolated negative with its exact book line (subcategory text and FPAL included).
    const issues = await editions.reviewRows(expert, version, { kind: 'issues' }, ip);
    if (issues.kind !== 'issues') throw new Error('issues expected');
    const negative = issues.rows.find((row) => row.rowNumber === 4);
    expect(negative).toMatchObject({ decision: null });
    expect(issues.rows.find((row) => row.rowNumber === 5)?.issues).toMatchObject([{ field: 'tn_ved_code', problem: 'invalid_code' }]);
    // The service evidence is the stored canonical line; the controller projects it as negativeAcceptanceLine.
    const line = (negative!.issues[0]!.sourceValues!.total_quantity as { canonicalLine: { line: Record<string, unknown> } }).canonicalLine.line;
    expect(line).toMatchObject({ subcommodityId: null, subcommodityName: 'Platform grating', fpalCode: 'FP-SYN-3', tnVedCode: '7308909809' });
    await editions.decideRow(expert, version, {
      rowNumber: 4, operationKey: randomUUID(), reason: 'IMBC confirmed the negative adjustment', statement: forecastResolutionStatement,
      kind: 'accept_negative', line,
    }, ip);
    // A corrected book line keeps a text subcategory; a dictionary subcategory is refused for a book draft.
    const correction = {
      rowNumber: 5, operationKey: randomUUID(), reason: 'IMBC supplied the TN VED code', statement: forecastResolutionStatement, kind: 'correct' as const,
      line: { ...line, tnVedCode: '7308909809', totalQuantity: '3', description: 'Stair tread', subcommodityName: 'Stair tread', fpalCode: 'FP-SYN-4' },
    };
    const someEntry = references.approvedAliases.commodities[0]!.dictionaryEntryId;
    await expect(editions.decideRow(expert, version, { ...correction, line: { ...correction.line, subcommodityId: someEntry } }, ip)).rejects.toThrow();
    const { subcommodityName: _name, fpalCode: _fpal, ...legacyShape } = correction.line;
    await expect(runtime.query('select public.forecast_decide_row($1,$2,$3,5,$4,$5,$6,$7,$8::jsonb,null)', [
      expert.id, imbc, version, randomUUID(), 'correct', 'Legacy shape', forecastResolutionStatement,
      JSON.stringify({ ...legacyShape, subcommodityId: someEntry })])).rejects.toMatchObject({ code: 'PFP04' });
    await editions.decideRow(expert, version, correction, ip);
    const eligible = await editions.reviewRows(expert, version, { kind: 'eligible' }, ip);
    expect(eligible.rows).toHaveLength(4);
    expect(eligible.rows.map((row) => 'subcommodityName' in row ? row.subcommodityName : null)).toEqual(['Ball valve DN50', 'Gate valve', 'Platform grating', 'Stair tread']);

    // Решение владельца 01.12.2026: PDF по категории необязателен. One category gets a PDF before publication,
    // the other is published without one and gets it afterwards; nothing published is replaced.
    const q = async (text: string, values: unknown[]) => (await runtime!.query(text, values)).rows[0]?.v;
    await q('select portal_forecast_save($1,$2,$3,0,$4,$5,null) v', [expert.id, imbc, version, 'Synthetic book', '']);
    const pdf = async (by: AuthUser, verified = true) => {
      const object = (await owner.query<{ id: string }>(
        "insert into file_object(organization_id,purpose,data_class) values($1,'forecast_commodity_pdf','f_forecast') returning id", [imbc])).rows[0]!.id;
      return (await owner.query<{ id: string }>(
        `insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_key,storage_verified_at,uploaded_by)
         values($1,1,'synthetic.pdf',150,'application/pdf','application/pdf',$2,$3,case when $5 then now() end,$4) returning id`,
        [object, 'b'.repeat(64), 'staged/' + randomUUID(), by.id, verified])).rows[0]!.id;
    };
    const [valves, steel] = [...new Set(references.approvedAliases.commodities.map((c) => c.dictionaryEntryId))];
    await q('select portal_forecast_bind($1,$2,$3,$4,$5,1,null) v', [expert.id, imbc, version, valves, await pdf(expert)]);
    const preview = await editions.preview(expert, version, ip);
    expect(preview).toMatchObject({ sourceRows: 4, eligibleRows: 4, correctedRows: 2, excludedRows: 0 });
    // A draft can't be "attached after publication"; the draft path keeps its revision check.
    await expect(q('select portal_forecast_attach_published($1,$2,$3,$4,$5,null) v', [expert.id, imbc, version, steel, await pdf(expert)]))
      .rejects.toMatchObject({ code: 'PFD02' });
    await q('select portal_forecast_publish($1,$2,$3,$4,$5,$6,$7,$8,$9,null) v', [
      expert.id, imbc, version, randomUUID(), preview.expectedCurrentVersionId, preview.scopeSha256, forecastPublicationStatement, 2, null]);
    const scopeBefore = (await owner.query('select scope_sha256 from forecast_publication where version_id=$1', [version])).rows[0].scope_sha256;
    const items = async (reader: AuthUser) => (await q("select portal_forecast_documents($1,$2,$3,'en',null,null) v",
      [reader.role, reader.id, reader.organizationId])).items as { commodityId: string; available: boolean }[];
    expect((await items(maker.actor)).map((i) => [i.commodityId, i.available]).sort()).toEqual([[valves, true], [steel, false]].sort());
    // Later attachment: only the SME publisher, only a verified own PDF, only where none exists.
    await expect(q('select portal_forecast_attach_published($1,$2,$3,$4,$5,null) v', [director.id, imbc, version, steel, await pdf(director)]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(q('select portal_forecast_attach_published($1,$2,$3,$4,$5,null) v', [expert.id, imbc, version, steel, await pdf(expert, false)]))
      .rejects.toMatchObject({ code: 'PFD01' });
    await expect(q('select portal_forecast_attach_published($1,$2,$3,$4,$5,null) v', [expert.id, imbc, version, valves, await pdf(expert)]))
      .rejects.toMatchObject({ code: 'PFD02' });
    await expect(q('select portal_forecast_bind($1,$2,$3,$4,$5,2,null) v', [expert.id, imbc, version, steel, await pdf(expert)]))
      .rejects.toMatchObject({ code: 'PFP01' });
    await q('select portal_forecast_attach_published($1,$2,$3,$4,$5,null) v', [expert.id, imbc, version, steel, await pdf(expert)]);
    expect((await items(maker.actor)).every((i) => i.available)).toBe(true);
    expect((await owner.query('select scope_sha256 from forecast_publication where version_id=$1', [version])).rows[0].scope_sha256).toBe(scopeBefore);
    expect((await owner.query("select count(*)::int n from audit_entries where action='forecast.document_attached' and diff->>'published'='true'")).rows[0].n).toBe(1);
    // The runtime role still has no direct write on the document table.
    await expect(runtime.query('delete from portal_forecast_document')).rejects.toMatchObject({ code: '42501' });

    const scope = (actor: AuthUser) => ({ expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId, layout: 'workspace' as const, size: 10 });
    for (const reader of [expert, director, admin]) {
      const page = await forecast.workspace(reader, scope(reader), ip, 'staff');
      expect(page.total).toBe(4);
      expect(page.items.map((item) => item.fpalCode)).toEqual(['FP-SYN-1', 'FP-SYN-2', 'FP-SYN-3', 'FP-SYN-4']);
      expect(page.items[0]).toMatchObject({ sourceGroup: 'A', subcommodity: { id: null, name: 'Ball valve DN50' },
        commodity: { name: 'Synthetic Valves' }, unit: { name: 'PCS' }, kpvedName: 'Synthetic taps', tnVedCode: '8481805190' });
    }
    const made = await forecast.workspace(maker.actor, scope(maker.actor), ip);
    expect(made.total).toBe(4);
    expect(made.items.every((item) => !('fpalCode' in item))).toBe(true);
    expect(JSON.stringify(made)).not.toContain('FP-SYN');
    expect(JSON.stringify(await forecast.list(maker.actor, {}, ip))).not.toContain('FP-SYN');
    // Native boundary: the manufacturer reader gets no FPAL key even when calling the function directly.
    const direct = (await runtime.query("select public.forecast_workspace_read('manufacturer',$1,$2,'en',$3::jsonb) v",
      [maker.actor.id, maker.org, JSON.stringify({ expectedAccountId: maker.actor.id, expectedOrganizationId: maker.org, size: 10 })])).rows[0].v;
    expect(JSON.stringify(direct)).not.toContain('FP-SYN');
    await expect(runtime.query("select public.forecast_workspace_read('expert',$1,$2,'en',$3::jsonb) v",
      [maker.actor.id, maker.org, JSON.stringify({ expectedAccountId: maker.actor.id, expectedOrganizationId: maker.org })])).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('select fpal_code from forecast_line limit 1')).rejects.toMatchObject({ code: '42501' });

    // Subcategory filter by its text; A–E by the book's group.
    const editionId = made.edition!.id;
    const controller=new ManufacturerForecastController(forecast);
    const pdfFor=(conditions:Record<string,unknown>)=>controller.selection({user:maker.actor,sessionId:randomUUID(),mfaPassed:true,responsibilityAccepted:true},
      {...scope(maker.actor),editionId,locale:'en',...conditions},new EventEmitter() as Response);
    const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
    for(const conditions of [{},{sourceGroups:'B',commodityIds:made.items[1]!.commodity.id}]){
      const file=await pdfFor(conditions),chunks:Buffer[]=[];
      for await(const c of file.getStream())chunks.push(Buffer.from(c));
      const task=getDocument({data:new Uint8Array(Buffer.concat(chunks)),useSystemFonts:true});
      try{const pdf=await task.promise;let text='';
        for(let p=1;p<=pdf.numPages;p++)text+=(await (await pdf.getPage(p)).getTextContent()).items.map(i=>'str' in i?i.str:'').join(' ');
        expect(text).toContain('Gate valve');expect(text).not.toContain('FP-SYN');
        if('sourceGroups' in conditions){expect(text).toContain('Records: 1');expect(text).not.toContain('Ball valve DN50');expect(text).not.toContain('Platform grating');}
        else{expect(text).toContain('Records: 4');expect(text).toContain('Stair tread');}
      }finally{await task.destroy()}
    }
    await expect(pdfFor({sourceGroups:'no such group'})).rejects.toMatchObject({status:404});
    const parent = {...scope(maker.actor),editionId,sourceGroups:['C']};
    const subset = await forecast.workspace(maker.actor,parent,ip);
    const groups = await forecast.workspaceValues(maker.actor,{...parent,dimension:'commodity'},ip);
    expect(groups.items).toEqual(expect.arrayContaining(subset.items.map(row=>row.commodity)));
    expect(groups.total).toBe(new Set(subset.items.map(row=>row.commodity.id)).size);
    expect((await forecast.workspaceValues(maker.actor,{...parent,dimension:'subcommodity',commodityIds:[randomUUID()]},ip)).items).toEqual([]);
    expect((await forecast.workspaceValues(maker.actor, { expectedAccountId: maker.actor.id, expectedOrganizationId: maker.org, editionId, dimension: 'subcommodity', q: 'valve' }, ip)).items)
      .toEqual(['Ball valve DN50', 'Gate valve']);
    expect((await forecast.workspace(maker.actor, { ...scope(maker.actor), subcommodityNames: ['Gate valve'] }, ip)).items.map((i) => i.description))
      .toEqual(['Gate valve as Synthetic Basin Operator asks']);
    expect((await forecast.workspace(maker.actor, { ...scope(maker.actor), sourceGroups: ['C'] }, ip)).total).toBe(2);

    // Russian names of KPVED and TN VED from the transition keys, in the Russian interface only.
    await owner.query(`insert into dictionary_entry_translation(dictionary_entry_id,language,name)
      select e.id,'ru',x.name from dictionary_entry e join dictionary d on d.id=e.dictionary_id
      join (values ('kpved','28.14.13','Краны синтетические'),('tn_ved','8481805190','Краны шаровые синтетические')) x(dict,code,name)
        on x.dict=d.code and x.code=e.code`);
    const ru = await forecast.workspace(maker.actor, { ...scope(maker.actor), locale: 'ru' }, ip);
    expect(ru.items[0]).toMatchObject({ kpvedName: 'Краны синтетические', tnVedName: 'Краны шаровые синтетические', commodity: { name: 'Synthetic Valves' } });
    expect(ru.items[2]).toMatchObject({ kpvedName: 'Synthetic structures', tnVedName: null });
    const en = await forecast.workspace(maker.actor, scope(maker.actor), ip);
    expect(en.items[0]).toMatchObject({ kpvedName: 'Synthetic taps', tnVedName: null });

    // Optional local acceptance on the runner's disposable database. Never check a customer workbook into Git.
    const localBook = process.env.IMBC_FORECAST_QA_XLSX;
    if (localBook) {
      const selected = await readFile(localBook);
      const refs = await intake.prepareBookReferences(expert, selected, {}, ip);
      const retained = {horizonEndYear:refs.horizonEndYear, approvedAliases:refs.approvedAliases};
      const check = await intake.reviewPreparation(expert, selected, retained, ip);
      expect(check.sourceSha256 === refs.sourceSha256).toBe(true);
      expect(check.draftRows + check.withheldRows).toBe(check.sourceRows);
      expect(check.draftRows).toBeGreaterThan(0);
      const confirmed = await intake.approvePreparation(expert, selected, {...retained, reviewedSourceSha256:check.sourceSha256,
        reviewedReferenceSha256:check.referenceSha256, statement:forecastPreparationStatement}, ip);
      const draft = await intake.stage(expert, selected, {...retained,preparationApprovalId:confirmed.approvalId},ip);
      expect(draft.draftRows).toBe(check.draftRows);
      // Starting a new draft must not replace the previously published release.
      expect((await forecast.workspace(maker.actor, scope(maker.actor), ip)).edition?.id).toBe(editionId);
      console.info('SME-06 local XLSX', {bytes:selected.length, horizon:refs.horizonEndYear, sourceRows:check.sourceRows,
        draftRows:draft.draftRows, withheldRows:draft.withheldRows, issues:draft.issueCount, previousReleasePreserved:true});
    }
  } finally {
    await runtime?.end();
    if (roleCreated) await owner.query(`drop owned by ${pg.escapeIdentifier(role)}; drop role ${pg.escapeIdentifier(role)}`);
    await owner.end();
  }
}, 180000);
