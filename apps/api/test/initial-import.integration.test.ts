import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LPS_STAFF_ROLES, ROLES, type Role } from '@imbc/contracts';
import { AuditService } from '../src/common/audit.service.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { InitialImportController } from '../src/modules/initial-import/initial-import.controller.js';
import { InitialImportService } from '../src/modules/initial-import/initial-import.service.js';
import { readInitialWorkbook } from '../src/modules/initial-import/workbook.js';
import { rowPlanSchema, addDecimal } from '../src/modules/initial-import/import-plan.js';
import { fixtureWorkbook, inline, numeric, fixtureZip } from './support/initial-workbook.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { OperatorCooperationService } from '../src/modules/operator-cooperation/operator-cooperation.service.js';
import { PdfMappingService } from '../src/modules/initial-import/pdf-mapping.service.js';
import { readPdfMappingSource } from '../src/modules/initial-import/pdf-mapping-source.js';
import * as XLSX from '@e965/xlsx';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { LpsController } from '../src/modules/lps/lps.controller.js';
import { LpsService } from '../src/modules/lps/lps.service.js';
import { LpsOperatorController } from '../src/modules/lps/lps-operator.controller.js';
import { LpsOperatorService } from '../src/modules/lps/lps-operator.service.js';
import { ActivityAuditController, LpsAuditController } from '../src/modules/audit/activity-audit.controller.js';
import { ActivityAuditService } from '../src/modules/audit/activity-audit.service.js';
import { AgarCdpService } from '../src/modules/agar-cdp/agar-cdp.service.js';
import { AgarCdpPublicationService } from '../src/modules/agar-cdp/agar-cdp-publication.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
const manufacturer = () =>
  fixtureWorkbook('manufacturer', [
    '<c r="A2"><f>ROW()-1</f><v>1</v></c>' +
      inline('C2', 'Invented manufacturer') +
      inline('D2', '001100000001') +
      inline('F2', 'OUT OF') +
      inline('O2', 'Fixture product one') +
      numeric('AG2', '1') +
      inline('AI2', 'folder label') +
      inline('Q2', 'NCOC, TCO, KPO') +
      inline('X2', 'yes') +
      inline('Y2', '2020-01-01') +
      inline('Z2', 'ISO 9001') +
      inline('AF2', 'Completed with Implementation in Progress'),
    inline('C3', 'Invented manufacturer') +
      inline('D3', '001100000001') +
      inline('O3', 'Fixture product two') +
      inline('Q3', 'Other supplier, 12 companies'),
  ]);
const columns = (kind: 'manufacturer' | 'lps', nonempty: string[], mapped: string[]) =>
  Array.from({ length: kind === 'manufacturer' ? 38 : 19 }, (_, i) =>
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
describe('Bounded synthetic original XLSX evidence', () => {
  it.each(['1', 'true'])('retains explicit XML date1904=%s without guessing a calendar', async (value) => {
    const workbook = `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="${value}"/><sheets><sheet name="1. IMBC Manufacturers' Data" sheetId="1" r:id="r1"/></sheets></workbook>`;
    expect(
      (
        await readInitialWorkbook(
          fixtureWorkbook('manufacturer', [inline('C2', 'Invented')], { 'xl/workbook.xml': workbook }),
          'manufacturer',
        )
      ).dateSystem,
    ).toBe('1904');
  });
  it('refuses invalid CSV UTF8 instead of replacing original source characters', async () => {
    await expect(
      readPdfMappingSource(
        Buffer.concat([Buffer.from('filename,bin\nf'), Buffer.from([255]), Buffer.from('.pdf,001100000001')]),
        'mapping.csv',
      ),
    ).rejects.toMatchObject({ code: 'migration_pdf_map_invalid' });
  });
  it('retains text leading zeros and formula lexical cache without execution', async () => {
    const wb = await readInitialWorkbook(manufacturer(), 'manufacturer');
    expect(wb.rows).toHaveLength(2);
    expect(wb.rows[0]!.cells.find((c) => c.address === 'D2')).toMatchObject({
      type: 'inlineStr',
      value: '001100000001',
      numericLexical: null,
    });
    expect(wb.rows[0]!.cells.find((c) => c.address === 'A2')).toMatchObject({
      value: '1',
      numericLexical: '1',
      formula: 'ROW()-1',
    });
    expect(wb.rows[0]!.flags).toEqual(
      expect.arrayContaining([
        'bin_checksum',
        'commodity_group_unmapped',
        'execution_scale_ambiguous',
        'formula_preserved_not_executed',
      ]),
    );
  });
  it('retains custom number format, comment and actual hyperlink separately from display text', async () => {
    const extra = {
      'xl/comments1.xml':
        '<comments><commentList><comment ref="D2"><text><t>Invented decision context</t></text></comment></commentList></comments>',
      'xl/worksheets/_rels/sheet1.xml.rels':
        '<Relationships><Relationship Id="comments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="../comments1.xml"/><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://fixture.invalid/folder" TargetMode="External"/></Relationships>',
    };
    const wb = await readInitialWorkbook(
      fixtureWorkbook(
        'manufacturer',
        [inline('C2', 'Invented source') + numeric('D2', '123', 1) + inline('AI2', 'display')],
        extra,
        '<hyperlinks><hyperlink ref="AI2" r:id="link"/></hyperlinks>',
      ),
      'manufacturer',
    );
    expect(wb.rows[0]!.cells.find((c) => c.address === 'D2')).toMatchObject({
      value: '123',
      numericLexical: '123',
      numberFormat: '000000000000',
      comment: 'Invented decision context',
    });
    expect(wb.rows[0]!.cells.find((c) => c.address === 'AI2')).toMatchObject({
      value: 'display',
      hyperlink: 'https://fixture.invalid/folder',
    });
    expect(wb.rows[0]!.bin).toBeNull();
  });
  it.each(['xl/vbaProject.bin', 'xl/externalLinks/link.xml', '../outside.xml'])(
    'refuses active or escaping member %s',
    async (name) => {
      await expect(readInitialWorkbook(fixtureZip({ [name]: 'bad' }), 'manufacturer')).rejects.toMatchObject({
        code: 'migration_source_invalid',
      });
    },
  );
  it('refuses DTD entities and wrong source sheet instead of reading text outside the workbook', async () => {
    const bytes = fixtureWorkbook('manufacturer', [inline('C2', 'Fixture')], {
      'xl/workbook.xml': '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><workbook>&x;</workbook>',
    });
    await expect(readInitialWorkbook(bytes, 'manufacturer')).rejects.toMatchObject({
      code: 'migration_source_invalid',
    });
    await expect(readInitialWorkbook(manufacturer(), 'lps')).rejects.toMatchObject({
      code: 'migration_source_invalid',
    });
  });
  it('reads an explicit CSV map with original lexical BIN and flags conflicting references without guessing', async () => {
    const map = await readPdfMappingSource(
      Buffer.from('reference,bin,filename\r\nref-1,001100000001,fixture.pdf\r\nref-1,001100000002,other.pdf\r\n'),
      'mapping.csv',
    );
    expect(map.rows[0]).toMatchObject({ bin: '001100000001', reference: 'ref-1', filename: 'fixture.pdf' });
    expect(map.rows.every((r) => r.flags.includes('pdf_reference_bin_conflict'))).toBe(true);
    expect(map.rows[0]!.cells[1]).toMatchObject({ type: 'text', value: '001100000001', numericLexical: null });
  });
  it.each(['xlsx', 'biff8'] as const)('reads a synthetic explicit %s map without PDF extraction', async (bookType) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([
        ['filename', 'bin'],
        ['fixture.pdf', '001100000001'],
      ]),
      'Map',
    );
    const map = await readPdfMappingSource(
      Buffer.from(XLSX.write(book, { bookType, type: 'buffer' })),
      bookType === 'xlsx' ? 'mapping.xlsx' : 'mapping.xls',
    );
    expect(map.rows).toHaveLength(1);
    expect(map.rows[0]).toMatchObject({ filename: 'fixture.pdf', bin: '001100000001', flags: [] });
  });
  it('flags formula and malformed numeric BIN in map without evaluating or padding', async () => {
    const bytes = fixtureWorkbook('lps', [], {
      'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="1">${inline('A1', 'filename')}${inline('B1', 'bin')}</row><row r="2">${inline('A2', 'fixture.pdf')}<c r="B2"><f>VALUE(123)</f><v>123</v></c></row></sheetData></worksheet>`,
    });
    const map = await readPdfMappingSource(bytes, 'mapping.xlsx');
    expect(map.rows[0]).toMatchObject({ bin: null });
    expect(map.rows[0]!.flags).toEqual(expect.arrayContaining(['pdf_formula_unresolved', 'bin_missing_or_format']));
  });
  it.each([
    'filename,bin,extra\nfixture.pdf,001100000001,ignored',
    'filename,filename\nfixture.pdf,001100000001',
    'filename,bin\n"unclosed,001100000001',
  ])('refuses malformed or uncontracted map columns', async (text) => {
    await expect(readPdfMappingSource(Buffer.from(text), 'mapping.csv')).rejects.toMatchObject({
      code: 'migration_pdf_map_invalid',
    });
  });
  it('refuses direct PDF bytes and maps source path strings as unresolved', async () => {
    await expect(readPdfMappingSource(Buffer.from('%PDF-1.7'), 'fixture.pdf')).rejects.toMatchObject({
      code: 'migration_pdf_map_invalid',
    });
    const map = await readPdfMappingSource(Buffer.from('filename,bin\n../fixture.pdf,001100000001'), 'mapping.csv');
    expect(map.rows[0]!.flags).toContain('pdf_filename_invalid');
  });
  it('adds large precise decimals without JavaScript float conversion', () => {
    expect(addDecimal(['9007199254740993.0012', '0.0001'])).toBe('9007199254740993.0013');
  });
  it('flags normalized company name collision across different BINs without merging original rows', async () => {
    const wb = await readInitialWorkbook(
      fixtureWorkbook('manufacturer', [
        inline('C2', 'Invented  Name') + inline('D2', '001100000001'),
        inline('C3', '  invented name ') + inline('D3', '001100000002'),
      ]),
      'manufacturer',
    );
    expect(wb.rows).toHaveLength(2);
    expect(wb.rows.every((r) => r.flags.includes('company_name_bin_conflict'))).toBe(true);
    expect(wb.rows[0]!.cells[0]!.value).toBe('Invented  Name');
  });
});
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'Initial migration on the joined PostgreSQL journal via HTTP',
  () => {
    const runtimeRole = 'lps_evidence_test_app';
    let pool: pg.Pool,
      runtime: pg.Pool | undefined,
      runtimeRoleCreated = false,
      http: HttpStand,
      service: InitialImportService,
      actors: Record<Role, AuthUser>,
      otherExpert: AuthUser,
      batch: string,
      lps: { batchId: string; rowId: string; mergedRowId: string; entryId: string; splitEntryId: string },
      rowIds: string[],
      pins: { sourceSha256: string; sealId: string; acceptanceId: string; manifestSha256: string },
      refs: Record<string, string>,
      workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>> | undefined;
    beforeAll(async () => {
      pool = openTestPool();
      await resetDatabase(pool);
      await migrateThrough(pool);
      const imbc = (await pool.query("select id from organizations where type='imbc' limit 1")).rows[0].id;
      actors = {} as Record<Role, AuthUser>;
      for (const role of ROLES) {
        const type = ORGANIZATION_TYPE[role],
          org =
            type === 'imbc'
              ? imbc
              : (
                  await pool.query('insert into organizations(type,name,bin)values($1,$2,$3)returning id', [
                    type,
                    'Fixture ' + role,
                    type === 'manufacturer' ? '261100000042' : null,
                  ])
                ).rows[0].id;
        const id = (
          await pool.query(
            "insert into user_accounts(organization_id,role,state,email)values($1,$2,'active',$3)returning id",
            [org, role, `initial-${role}@fixture.local`],
          )
        ).rows[0].id;
        actors[role] = {
          id,
          role,
          organizationId: org,
          organizationType: type,
          email: `initial-${role}@fixture.local`,
          fullName: null,
          locale: 'kk',
        };
      }
      const alternate = await pool.query<{ id: string }>(
        "insert into user_accounts(organization_id,role,state,email) values($1,'expert','active',$2) returning id",
        [imbc, 'initial-other-expert@fixture.local'],
      );
      otherExpert = { ...actors.expert, id: alternate.rows[0]!.id, email: 'initial-other-expert@fixture.local' };
      const password = randomUUID();
      await pool.query(`create role ${pg.escapeIdentifier(runtimeRole)} login password ${pg.escapeLiteral(password)}`);
      runtimeRoleCreated = true;
      await applyAppRoleGrants(pool, runtimeRole);
      const url = new URL(process.env.TEST_DATABASE_URL!);
      url.username = runtimeRole;
      url.password = password;
      runtime = new pg.Pool({ connectionString: url.href, max: 5 });
      const staffAudit = new AuditService(drizzle(runtime, { schema, casing: 'snake_case' }));
      service = new InitialImportService(runtime, staffAudit);
      http = await startHttp({
        controllers: [InitialImportController, LpsController, LpsOperatorController, LpsAuditController, ActivityAuditController],
        providers: [
          { provide: InitialImportService, useValue: service },
          { provide: PdfMappingService, useValue: new PdfMappingService(service) },
          { provide: LpsService, useValue: new LpsService(runtime, staffAudit) },
          { provide: LpsOperatorService, useValue: new LpsOperatorService(runtime, staffAudit) },
          { provide: ActivityAuditService, useValue: new ActivityAuditService(runtime, staffAudit) },
        ],
        actors,
        actorsBySession: { 'other-lps-expert': otherExpert },
      });
      refs = {};
      for (const [dictionary, code] of [
        ['programme', 'LPS'],
        ['lps_status', 'planning'],
        ['imbc_priority', '1'],
      ]) {
        const d =
          (await pool.query('select id from dictionary where code=$1', [dictionary])).rows[0]?.id ??
          (await pool.query('insert into dictionary(code,name)values($1,$1)returning id', [dictionary])).rows[0].id;
        refs[code!] =
          (await pool.query('select id from dictionary_entry where dictionary_id=$1 and code=$2', [d, code])).rows[0]
            ?.id ??
          (await pool.query('insert into dictionary_entry(dictionary_id,code)values($1,$2)returning id', [d, code]))
            .rows[0].id;
      }
      for (const c of (await pool.query('select code,organization_id from canonical_major_operator')).rows)
        refs[c.code] = c.organization_id;
    });
    afterAll(async () => {
      await workflow?.close();
      await http?.close();
      await runtime?.end();
      if (runtimeRoleCreated) {
        await pool.query(`drop owned by ${pg.escapeIdentifier(runtimeRole)}`);
        await pool.query(`drop role ${pg.escapeIdentifier(runtimeRole)}`);
      }
      await pool?.end();
    });
    const path = () => `/api/v1/initial-migration/${batch}`;
    const response = async (r: Response): Promise<any> => {
      expect(r.status).toBeLessThan(300);
      return r.json();
    };
    const plan = (n: number) =>
      rowPlanSchema.parse({
        outcome: 'flagged',
        reason:
          'SME explicitly resolved company identity; unknown source group and execution scale retained in evidence.',
        evidenceCells: ['C' + n, 'D' + n],
        columnDecisions: columns(
          'manufacturer',
          n === 2 ? ['C', 'D', 'F', 'O', 'AG', 'AI', 'Q', 'X', 'Y', 'Z', 'AF'] : ['C', 'D', 'O', 'Q'],
          ['C', 'D', 'O', 'Q', 'X', 'Y', 'Z', 'AF'],
        ),
        manufacturer: {
          company: { bin: '001100000001', legalName: 'Invented manufacturer' },
          products: [
            {
              scopeKey: 'product-' + n,
              nameEn: 'Fixture product ' + n,
              // MIG-09: internal workbook columns become IMBC records with migration provenance.
              priorityId: n === 2 ? refs['1'] : null,
              agar:
                n === 2
                  ? {
                      kind: 'cdp',
                      status: 'recommendations_in_progress',
                      executionPercent: null,
                      productScopeDecision:
                        'SME explicitly tied this historical CDP to this source product; scale remains unknown.',
                    }
                  : null,
            },
          ],
          certificates: n === 2 ? [{ scopeKey: 'iso-claim', group: 'company', customTypeName: 'ISO 9001' }] : [],
          notes: n === 2 ? [{ scopeKey: 'legacy-rank-' + n, kind: 'legacy_ranking', body: 'Invented legacy ranking' }] : [],
          engagement:
            n === 2 ? { receiptConfirmed: true, response: 'interested', readyForSiteVisit: true, eoiDates: ['2021-03-04'] } : null,
          surveys: n === 2 ? [{ scopeKey: 'visit-one', visitStartedOn: '2020-01-01', result: 'yes' }] : [],
          cooperationOperatorIds: n === 2 ? [refs.NCOC, refs.TCO, refs.KPO] : [],
          identityDecision: 'Original text BIN is retained with checksum warning.',
        },
      });
    it('stages once and replays identical source without accounts, targets, invitations or mail', async () => {
      const first = await service.stage(actors.expert, 'manufacturer', 'fixture.xlsx', manufacturer());
      batch = first.batchId;
      const second = await service.stage(actors.expert, 'manufacturer', 'fixture.xlsx', manufacturer());
      expect(second).toEqual({ ...first, replayed: true });
      const value = await response(await http.get(path() + '/rows', 'expert'));
      rowIds = value.rows.map((r: { id: string }) => r.id);
      expect(rowIds).toHaveLength(2);
      expect((await pool.query('select count(*)::int n from import_row')).rows[0].n).toBe(2);
      expect((await pool.query('select count(*)::int n from import_target')).rows[0].n).toBe(0);
    });
    it.each(ROLES)('enforces actual %s manufacturer evidence and SME resolution boundary', async (role) => {
      expect((await http.get(path() + '/rows', role)).status).toBe(['expert', 'director'].includes(role) ? 200 : 403);
      if (role !== 'expert')
        expect(
          (
            await http.send('POST', path() + `/rows/${rowIds[0]}/resolutions`, role, {
              supersedesId: null,
              plan: plan(2),
            })
          ).status,
        ).toBe(403);
    });
    it('rejects cross-batch row scopes and missing resolutions on dry-run', async () => {
      expect(
        (
          await http.send('POST', path() + `/rows/${randomUUID()}/resolutions`, 'expert', {
            supersedesId: null,
            plan: plan(2),
          })
        ).status,
      ).toBe(404);
      expect((await http.get(path() + '/dry-run', 'expert')).status).toBe(409);
      expect((await pool.query('select count(*)::int n from import_target')).rows[0].n).toBe(0);
      const ordinary = plan(3);
      ordinary.manufacturer!.cooperationOperatorIds = [actors.operator.organizationId];
      expect(
        (
          await http.send('POST', path() + `/rows/${rowIds[1]}/resolutions`, 'expert', {
            supersedesId: null,
            plan: ordinary,
          })
        ).status,
      ).toBe(409);
    });
    it('MIG-03, MIG-09: accepts IMBC priority and KPVED references by their actual dictionary codes', async () => {
      // Дефект стенда: ссылки проверялись по несуществующим справочникам `priority` и `kp_ved`, поэтому любая
      // строка с приоритетом IMBC или кодом КПВЭД получала migration_reference_unapproved.
      const entry = async (dictionary: string, code: string) => {
        const d =
          (await pool.query('select id from dictionary where code=$1', [dictionary])).rows[0]?.id ??
          (await pool.query('insert into dictionary(code,name)values($1,$1)returning id', [dictionary])).rows[0].id;
        return (
          (await pool.query('select id from dictionary_entry where dictionary_id=$1 and code=$2', [d, code])).rows[0]
            ?.id ??
          (await pool.query('insert into dictionary_entry(dictionary_id,code)values($1,$2)returning id', [d, code]))
            .rows[0].id
        );
      };
      const priority = await entry('imbc_priority', '1'),
        kpved = await entry('kpved', '25.11'),
        region = await entry('region', '75');
      const withCodes = (priorityId: string, kpvedId: string) => {
        const p = plan(3);
        p.manufacturer!.products[0]!.priorityId = priorityId;
        p.manufacturer!.products[0]!.kpved = [{ code: '25.11', entryId: kpvedId, sourceName: null }];
        return p;
      };
      const post = async (body: ReturnType<typeof plan>) => {
        const prior =
          (
            await pool.query('select id from import_resolution where row_id=$1 order by resolved_at desc limit 1', [
              rowIds[1],
            ])
          ).rows[0]?.id ?? null;
        return http.send('POST', path() + `/rows/${rowIds[1]}/resolutions`, 'expert', { supersedesId: prior, plan: body });
      };
      // Значение чужого справочника по-прежнему отклоняется: проверка не ослаблена.
      const wrongPriority = await post(withCodes(region, kpved));
      expect(wrongPriority.status).toBe(409);
      expect(await wrongPriority.json()).toMatchObject({ code: 'migration_reference_unapproved' });
      const wrongKpved = await post(withCodes(priority, region));
      expect(wrongKpved.status).toBe(409);
      expect(await wrongKpved.json()).toMatchObject({ code: 'migration_reference_unapproved' });
      await response(await post(withCodes(priority, kpved)));
    });
    it('appends SME resolutions and refuses stale supersedes IDs; dry-run writes no targets', async () => {
      for (let n = 0; n < rowIds.length; n++) {
        const prior =
          (
            await pool.query('select id from import_resolution where row_id=$1 order by resolved_at desc limit 1', [
              rowIds[n],
            ])
          ).rows[0]?.id ?? null;
        await response(
          await http.send('POST', path() + `/rows/${rowIds[n]}/resolutions`, 'expert', {
            supersedesId: prior,
            plan: plan(n + 2),
          }),
        );
      }
      expect(
        (
          await http.send('POST', path() + `/rows/${rowIds[0]}/resolutions`, 'expert', {
            supersedesId: null,
            plan: plan(2),
          })
        ).status,
      ).toBe(409);
      const dry = await response(await http.get(path() + '/dry-run', 'director'));
      expect(dry).toMatchObject({ rows: 2, flagged: 2, writes: 0, emails: 0 });
      expect((await pool.query('select count(*)::int n from import_target')).rows[0].n).toBe(0);
    });
    it('requires complete reviewed sample and immutable source/manifest/attestation pins', async () => {
      const seal = await response(await http.send('POST', path() + '/seal', 'expert', {}));
      expect(
        (
          await http.send('POST', path() + '/acceptance', 'director', {
            reviewedRowIds: [rowIds[0]],
            fieldsCompared: 38,
            mismatchedFields: 0,
            conclusion: 'Invented sample reviewed',
          })
        ).status,
      ).toBe(409);
      const accepted = await response(
        await http.send('POST', path() + '/acceptance', 'director', {
          reviewedRowIds: rowIds,
          fieldsCompared: 76,
          mismatchedFields: 0,
          conclusion: 'All invented source rows reviewed',
        }),
      );
      pins = {
        sourceSha256: (await pool.query('select source_sha256 from import_batch where id=$1', [batch])).rows[0]
          .source_sha256,
        sealId: seal.sealId,
        acceptanceId: accepted.acceptanceId,
        manifestSha256: seal.manifestSha256,
      };
      expect(
        (
          await http.send('POST', path() + `/rows/${rowIds[0]}/resolutions`, 'expert', {
            supersedesId: null,
            plan: plan(2),
          })
        ).status,
      ).toBe(409);
      await expect(service.apply(actors.expert, batch, { ...pins, acceptanceId: randomUUID() })).rejects.toMatchObject({
        code: 'migration_apply_pins',
      });
    });
    it('rolls back all canonical products, profiles, source links and audit on a late apply failure', async () => {
      class Failure extends InitialImportService {
        protected override async mutationHook(phase: string, _tx: Database) {
          if (phase === 'targets') throw new Error('Invented late failure');
        }
      }
      const failing = new Failure(pool, new AuditService(drizzle(pool, { schema, casing: 'snake_case' })));
      await expect(failing.apply(actors.expert, batch, pins)).rejects.toThrow('Invented late failure');
      expect((await pool.query("select count(*)::int n from organizations where bin='001100000001'")).rows[0].n).toBe(
        0,
      );
      expect((await pool.query('select count(*)::int n from import_target')).rows[0].n).toBe(0);
      expect((await pool.query('select count(*)::int n from import_apply_run')).rows[0].n).toBe(0);
    });
    it('loads one Draft profile and two stable product positions with exact trace; never publishes or creates accounts', async () => {
      const result = await service.apply(actors.expert, batch, pins);
      expect(result).toMatchObject({
        noChange: false,
        report: { companies: 1, products: 2, sourceRows: 2, emails: 0 },
      });
      const p = (
        await pool.query(
          "select p.* from manufacturer_profile p join organizations o on o.id=p.organization_id where o.bin='001100000001'",
        )
      ).rows[0];
      expect(p).toMatchObject({
        status: 'draft',
        migrated: true,
        source: 'migration',
        bin_check_digit_valid: false,
        verified_at: null,
        accuracy_confirmed_at: null,
      });
      expect(
        (await pool.query('select count(*)::int n from catalog_visible where profile_id=$1', [p.id])).rows[0].n,
      ).toBe(0);
      expect(
        (await pool.query('select count(*)::int n from user_accounts where organization_id=$1', [p.organization_id]))
          .rows[0].n,
      ).toBe(0);
      expect(
        (
          await pool.query(
            "select count(*)::int n from import_source_link l join import_target t on t.id=l.target_id where t.target_kind='product_line_identity'",
          )
        ).rows[0].n,
      ).toBe(2);
      expect((await pool.query('select works_with_major_count($1)n', [p.id])).rows[0].n).toBe(3);
      expect(
        (
          await pool.query(
            'select kind,source,execution_percent,recorded_by,requested_by_manufacturer from agar_cdp_record where profile_id=$1',
            [p.id],
          )
        ).rows[0],
      ).toMatchObject({
        kind: 'cdp',
        source: 'migration',
        execution_percent: null,
        recorded_by: null,
        requested_by_manufacturer: false,
      });
      expect(
        (
          await pool.query('select result,file_object_id,expires_on from site_survey_record where profile_id=$1', [
            p.id,
          ])
        ).rows[0],
      ).toMatchObject({ result: 'yes', file_object_id: null, expires_on: null });
      // MIG-09: product context, engagement with EOI history and the legacy note keep migration provenance, no IMBC author.
      const records = (
        await pool.query(
          `select (select jsonb_agg(jsonb_build_object('kind',kind,'source',source,'author',author_id)) from imbc_note where profile_id=$1) notes,
            (select jsonb_agg(jsonb_build_object('source',source,'by',recorded_by,'response',response)) from imbc_engagement where profile_id=$1) engagement,
            (select jsonb_agg(jsonb_build_object('source',source,'by',recorded_by,'sentOn',sent_on)) from imbc_eoi_email_event where profile_id=$1) eoi,
            (select jsonb_agg(jsonb_build_object('source',source,'by',recorded_by,'priority',priority_id)) from imbc_product_context where profile_id=$1) context`,
          [p.id],
        )
      ).rows[0];
      expect(records).toEqual({
        notes: [{ kind: 'legacy_ranking', source: 'migration', author: null }],
        engagement: [{ source: 'migration', by: null, response: 'interested' }],
        eoi: [{ source: 'migration', by: null, sentOn: '2021-03-04' }],
        context: [{ source: 'migration', by: null, priority: refs['1'] }],
      });
      expect(
        (
          await pool.query('select file_object_id,issued_on,expires_on from certificate where organization_id=$1', [
            p.organization_id,
          ])
        ).rows[0],
      ).toEqual({ file_object_id: null, issued_on: null, expires_on: null });
    });
    it('replays apply with no reset after producer edits, then refuses a changed current role or persisted policy', async () => {
      const before = (
        await pool.query(
          'select row_to_json(p) row from manufacturer_profile p join organizations o on o.id=p.organization_id where o.bin=$1',
          ['001100000001'],
        )
      ).rows[0].row;
      expect(await service.apply(actors.expert, batch, pins)).toMatchObject({ noChange: true });
      expect(
        (await pool.query('select row_to_json(p) row from manufacturer_profile p where p.id=$1', [before.id])).rows[0]
          .row,
      ).toEqual(before);
      await pool.query("update user_accounts set role='director' where id=$1", [actors.expert.id]);
      await expect(service.apply(actors.expert, batch, pins)).rejects.toMatchObject({ status: 403 });
      await pool.query("update user_accounts set role='expert' where id=$1", [actors.expert.id]);
      await pool.query("update policy_rule set effect='deny' where role='expert' and action='imbc_records.edit'");
      await expect(service.apply(actors.expert, batch, pins)).rejects.toMatchObject({ status: 403 });
      await pool.query("update policy_rule set effect='allow' where role='expert' and action='imbc_records.edit'");
    });
    it('keeps original raw evidence immutable even for database owner UPDATE and DELETE', async () => {
      await expect(pool.query("update import_row set raw='{}' where id=$1", [rowIds[0]])).rejects.toMatchObject({
        code: '23514',
      });
      await expect(pool.query('delete from import_resolution where row_id=$1', [rowIds[0]])).rejects.toMatchObject({
        code: '23514',
      });
    });
    it('loads separate LPS only after all source rows reviewed, retains precision and sums explicit split allocations once', async () => {
      const bytes = fixtureWorkbook('lps', [
        inline('B2', 'Invented LPS company') +
          inline('G2', 'Invented scope') +
          numeric('K2', '9007199254740993.0012') +
          numeric('L2', '3'),
        inline('B3', 'Invented LPS company') + inline('G3', 'Another source for the same scope'),
      ]);
      const staged = await service.stage(actors.expert, 'lps', 'lps-fixture.xlsx', bytes),
        id = staged.batchId,
        original = (await response(await http.get(`/api/v1/initial-migration/${id}/rows`, 'administrator'))).rows;
      const [row, mergedRow] = original.map((item: { id: string }) => item.id);
      const entry = {
        companyKey: 'company-1',
        companyName: 'Invented LPS company',
        sourceTypeId: refs.LPS,
        statusId: refs.planning,
        scopeDescription: 'Explicit scope',
        plannedLaunch: 'Q4 2027 / Q1 2028',
        lastUpdatedOn: '2026-11-06',
      };
      const wrong = rowPlanSchema.parse({
        outcome: 'flagged',
        reason: 'Invented split',
        evidenceCells: ['B2', 'G2'],
        columnDecisions: columns('lps', ['B', 'G', 'K', 'L'], ['B', 'G', 'K', 'L']),
        measureDecision: 'allocated',
        lps: [
          { ...entry, scopeKey: 'one', investmentAllocation: '9007199254740993.0012', jobsAllocation: 3 },
          { ...entry, scopeKey: 'two', investmentAllocation: '9007199254740993.0012', jobsAllocation: 3 },
        ],
      });
      expect(
        (
          await http.send('POST', `/api/v1/initial-migration/${id}/rows/${row}/resolutions`, 'expert', {
            supersedesId: null,
            plan: wrong,
          })
        ).status,
      ).toBe(409);
      const correct = rowPlanSchema.parse({
        outcome: 'flagged',
        reason: 'SME confirmed explicit scopes; missing optional contacts retained.',
        evidenceCells: ['B2', 'G2'],
        columnDecisions: columns('lps', ['B', 'G', 'K', 'L'], ['B', 'G', 'K', 'L']),
        measureDecision: 'allocated',
        lps: [
          { ...entry, scopeKey: 'one', investmentAllocation: '9007199254740993.0012', jobsAllocation: 3 },
          { ...entry, scopeKey: 'two', investmentAllocation: null, jobsAllocation: null },
        ],
      });
      await response(
        await http.send('POST', `/api/v1/initial-migration/${id}/rows/${row}/resolutions`, 'expert', {
          supersedesId: null,
          plan: correct,
        }),
      );
      await response(
        await http.send('POST', `/api/v1/initial-migration/${id}/rows/${mergedRow}/resolutions`, 'expert', {
          supersedesId: null,
          plan: rowPlanSchema.parse({
            outcome: 'imported',
            reason: 'Second original row confirms the same scope and contributes no measurements.',
            evidenceCells: ['B3', 'G3'],
            columnDecisions: columns('lps', ['B', 'G'], ['B', 'G']),
            measureDecision: 'unresolved',
            lps: [{ ...entry, scopeKey: 'one' }],
          }),
        }),
      );
      const sealed = await service.seal(actors.expert, id),
        accepted = await service.accept(actors.director, id, {
          reviewedRowIds: [row, mergedRow],
          fieldsCompared: 38,
          mismatchedFields: 0,
          conclusion: 'All synthetic LPS scopes reviewed',
        });
      const sourceSha = (await pool.query('select source_sha256 from import_batch where id=$1', [id])).rows[0]
        .source_sha256;
      await service.apply(actors.expert, id, {
        sourceSha256: sourceSha,
        sealId: sealed.sealId,
        acceptanceId: accepted.acceptanceId,
        manifestSha256: sealed.manifestSha256,
      });
      const values = (
        await pool.query(
          'select id,investment_usd::text,new_jobs,planned_launch,last_updated_on::text from lps_entry where migration_key like $1 order by scope_description,migration_key',
          [id + ':%'],
        )
      ).rows;
      expect(values).toHaveLength(2);
      lps = { batchId: id, rowId: row, mergedRowId: mergedRow, entryId: values[0]!.id, splitEntryId: values[1]!.id };
      expect(values.map((v) => v.investment_usd)).toEqual(['9007199254740993.0012', null]);
      expect(values.map((v) => v.new_jobs)).toEqual([3, null]);
      expect(values[0]).toMatchObject({ planned_launch: 'Q4 2027 / Q1 2028', last_updated_on: '2026-11-06' });
      expect(
        (await pool.query("select count(*)::int n from organizations where name='Invented LPS company'")).rows[0].n,
      ).toBe(0);
    });
    const evidencePath = (entryId = lps.entryId) => `/api/v1/lps/entries/${entryId}/source-evidence`;
    const resolutionsPath = (rowId = lps.rowId, entryId = lps.entryId) =>
      `${evidencePath(entryId)}/${rowId}/resolutions`;
    function sourceDecision(
      expectedRole: (typeof LPS_STAFF_ROLES)[number],
      decision: string,
      supersedesId: string | null = null,
    ) {
      return {
        expectedRole,
        expectedAccountId: actors[expectedRole].id,
        expectedOrganizationId: actors[expectedRole].organizationId,
        operationKey: randomUUID(),
        supersedesId,
        decision,
      };
    }
    it('gives all three LPS staff roles only the accepted original row graph, including split and merge', async () => {
      const stored = (await pool.query('select raw,raw_sha256 from import_row where id=$1', [lps.rowId])).rows[0];
      for (const role of ['expert', 'administrator', 'director'] as const) {
        const result = await http.get(evidencePath() + '?limit=1', role);
        expect(result.headers.get('cache-control')).toBe('no-store');
        const first = await response(result);
        expect(first).toMatchObject({ entryId: lps.entryId, offset: 0, limit: 1, total: 2 });
        expect(first.items).toHaveLength(1);
        expect(first.items[0]).toMatchObject({
          rowId: lps.rowId,
          batchId: lps.batchId,
          sourceFilename: 'lps-fixture.xlsx',
          rawSha256: stored.raw_sha256,
          raw: stored.raw,
          acceptedPlan: {
            outcome: 'flagged',
            reason: 'SME confirmed explicit scopes; missing optional contacts retained.',
            evidenceCells: ['B2', 'G2'],
          },
          currentResolution: null,
        });
        const following = await response(await http.get(evidencePath() + '?offset=1&limit=1', role));
        expect(following.items[0]).toMatchObject({ rowId: lps.mergedRowId, acceptedPlan: { outcome: 'imported' } });
        const splitEntry = await response(await http.get(evidencePath(lps.splitEntryId), role));
        expect(splitEntry.items.map((item: { rowId: string }) => item.rowId)).toEqual([lps.rowId]);
        expect((await http.get(resolutionsPath(lps.mergedRowId, lps.splitEntryId), role)).status).toBe(404);
        expect((await http.get(resolutionsPath(rowIds[0]), role)).status).toBe(404);
      }
      const ordinary = await response(await http.get(`/api/v1/lps/entries/${lps.entryId}`, 'expert'));
      expect(ordinary).not.toHaveProperty('raw');
      expect(ordinary).not.toHaveProperty('currentResolution');
    });
    it('keeps staff evidence and decision writes outside operator, observer and manufacturer views and honors live LPS policy', async () => {
      const body = sourceDecision('expert', 'Synthetic proposed decision');
      for (const role of ['operator', 'observer', 'manufacturer'] as const) {
        for (const path of [evidencePath(), resolutionsPath()]) {
          const denied = await http.get(path, role);
          expect(denied.status).toBe(403);
          expect(await denied.json()).toMatchObject({ code: 'forbidden' });
        }
        expect((await http.send('POST', resolutionsPath(), role, body)).status).toBe(403);
      }
      // The operator passes the shared lps.read action check, then the staff-only service rejects both reads.
      const operator = actors.operator;
      const query = new URLSearchParams({ userId: operator.id, action: 'lps.read', outcome: 'denied' });
      const templates = [
        '/api/v1/lps/entries/:id/source-evidence',
        '/api/v1/lps/entries/:id/source-evidence/:rowId/resolutions',
      ];
      for (const [path, role] of [['/api/v1/lps/audit', 'expert'], ['/api/v1/audit', 'administrator']] as const) {
        const page = await response(await http.get(`${path}?${query}`, role));
        expect(page.total).toBe(2);
        expect(page.items.map((item: { objectId: string }) => item.objectId).sort()).toEqual(templates);
        for (const item of page.items) {
          expect(item).toMatchObject({
            userId: operator.id, organizationId: operator.organizationId,
            action: 'lps.read', objectType: 'route', outcome: 'denied', diff: null,
          });
        }
      }
      const projection = await response(await http.get(`/api/v1/lps/operator/entries/${lps.entryId}`, 'operator'));
      expect(Object.keys(projection).sort()).toEqual(
        [
          'id',
          'company',
          'scopeDescription',
          'status',
          'commodityGroups',
          'regions',
          'plannedLaunch',
          'lastUpdatedOn',
        ].sort(),
      );
      expect((await http.get(evidencePath())).status).toBe(401);
      const changed = await pool.query(`update policy_rule set effect='deny'
        where role='administrator' and data_class='g_lps' and action='lps.edit' and condition='none'`);
      expect(changed.rowCount).toBe(1);
      try {
        expect((await http.get(evidencePath(), 'administrator')).status).toBe(200);
        const request = sourceDecision('administrator', body.decision);
        expect((await http.send('POST', resolutionsPath(), 'administrator', request)).status).toBe(403);
      } finally {
        await pool.query(`update policy_rule set effect='allow'
          where role='administrator' and data_class='g_lps' and action='lps.edit' and condition='none'`);
      }
      expect((await http.send('POST', resolutionsPath(lps.mergedRowId, lps.splitEntryId), 'expert', body)).status).toBe(
        404,
      );
      expect((await http.send('POST', resolutionsPath(rowIds[0]), 'expert', body)).status).toBe(404);
    });
    it('keeps staff and operator route denials in scoped audit and admits only exact legacy LPS pairs', async () => {
      const getRoutes = [
        ['operator', '/api/v1/lps/companies', '/api/v1/lps/companies', 'lps.read'],
        ['operator', `/api/v1/lps/entries/${lps.entryId}?locale=en`, '/api/v1/lps/entries/:id', 'lps.read'],
        ['operator', '/api/v1/lps/dashboard', '/api/v1/lps/dashboard', 'lps.dashboard'],
        ['director', '/api/v1/lps/operator/entries', '/api/v1/lps/operator/entries', 'lps.read'],
        ['director', `/api/v1/lps/operator/entries/${lps.entryId}`, '/api/v1/lps/operator/entries/:id', 'lps.read'],
        ['director', '/api/v1/lps/operator/dashboard', '/api/v1/lps/operator/dashboard', 'lps.dashboard'],
      ] as const;
      for (const [role, request] of getRoutes) {
        expect((await http.get(request, role)).status).toBe(403);
      }

      // P1-01 (owner decision 05.12.2026): the release has no director `lps.edit` row any more, so the staff cookie's
      // write is refused by the persisted policy (before: a deny toggled on the director's allow row for this case).
      const missing = await pool.query(`select 1 from policy_rule
        where role='director' and data_class='g_lps' and action='lps.edit'`);
      expect(missing.rowCount).toBe(0);
      const writePath = `/api/v1/lps/entries/${lps.entryId}`;
      const write = { companyId: randomUUID(), statusId: refs.planning, scopeDescription: 'Synthetic refusal' };
      expect((await http.send('PUT', writePath, 'director', write)).status).toBe(403);
      // Without the row the HTTP guard refuses before the service, with its own denial record.
      expect(http.audit.record).toHaveBeenCalledWith(expect.objectContaining({
        userId: actors.director.id, action: 'lps.edit', objectType: 'route',
        objectId: '/api/v1/lps/entries/:id', outcome: 'denied',
      }));
      expect((await http.send('PUT', writePath, 'operator', write)).status).toBe(403);
      expect(http.audit.record).toHaveBeenCalledWith(expect.objectContaining({
        userId: actors.operator.id, action: 'lps.edit', objectType: 'route',
        objectId: '/api/v1/lps/entries/:id', outcome: 'denied',
      }));

      const historical = [
        ['lps.read', '/v1/lps/companies/:id'],
        ['lps.edit', '/v1/lps/entries/:id'],
        ['lps.read', '/v1/lps/entries/:id/source-evidence/:rowId/resolutions'],
        ['lps.dashboard', '/v1/lps/operator/dashboard'],
      ] as const;
      const excluded = [
        ['lps.read', `/v1/lps/entries/${lps.entryId}`],
        ['lps.read', writePath],
        ['lps.read', '/v1/lps/entries/:id/unregistered'],
        ['lps.read', '/api/v1/lps/entries/:id/unregistered'],
        ['lps.edit', '/v1/lps/operator/entries/:id'],
        ['lps.dashboard', '/api/v1/lps/entries/:id'],
        ['lps.read', '/v1/lps/audit'],
        ['lps.read', '/v1/initial-migration/:batchId'],
        ['lps.read', '/api/v1/initial-migration/:batchId/rows'],
        ['imbc_records.read', '/api/v1/lps/companies'],
        ['lps.read', '/v1/lps/companies', '{"foreign":"payload"}'],
      ] as const;
      const historicalActor = actors.observer;
      for (const [action, path, diff] of [...historical, ...excluded]) {
        await pool.query(`insert into audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
          values ($1,$2,$3,'route',$4,'denied',$5::jsonb)`, [
          historicalActor.id, historicalActor.organizationId, action, path, diff ?? null,
        ]);
      }

      const filters = (userId: string) => new URLSearchParams({ userId, outcome: 'denied', objectType: 'route', limit: '100' });
      const key = (action: string, route: string) => `${action} ${route}`;
      const unscoped = await response(await http.get(`/api/v1/audit?${filters(historicalActor.id)}`, 'director'));
      expect(unscoped.total).toBe(historical.length + excluded.length);
      for (const [path, viewer] of [['/api/v1/lps/audit', 'expert'], ['/api/v1/audit', 'administrator']] as const) {
        const historicalPage = await response(await http.get(`${path}?${filters(historicalActor.id)}`, viewer));
        expect(historicalPage.total).toBe(historical.length);
        expect(historicalPage.items.map((item: { action: string; objectId: string }) => key(item.action, item.objectId)).sort())
          .toEqual(historical.map(([action, route]) => key(action, route)).sort());
        for (const targetRole of ['operator', 'director'] as const) {
          const denied = await response(await http.get(`${path}?${filters(actors[targetRole].id)}`, viewer));
          const actual = denied.items.map((item: { action: string; objectId: string; diff: unknown }) => {
            expect(item.diff).toBeNull();
            return key(item.action, item.objectId);
          });
          const expected = getRoutes.filter(([role]) => role === targetRole).map(([, , route, action]) => key(action, route));
          for (const event of expected) expect(actual.filter((value: string) => value === event)).toHaveLength(1);
        }
      }
    });
    // P1-01 (owner decision 05.12.2026): the director reads the chronology but no longer records decisions; the third
    // revision is the expert's again (before: the director's).
    it('appends full expert and administrator chronology, read by the director too, without changing accepted evidence, resolutions or business values', async () => {
      const frozen = async () =>
        (
          await pool.query(
            `
          select
            (select jsonb_agg(to_jsonb(r) order by r.id) from import_row r where batch_id=$1) originals,
            (select jsonb_agg(to_jsonb(r) order by r.id) from import_resolution r where batch_id=$1) plans,
            (select jsonb_agg(to_jsonb(a) order by a.id) from import_attestation a where batch_id=$1) attestations,
            (select to_jsonb(a) from import_apply_run a where batch_id=$1) applied,
            (select jsonb_agg(to_jsonb(t) order by t.id) from import_target t where batch_id=$1) targets,
            (select jsonb_agg(to_jsonb(s) order by s.row_id,s.target_id) from import_source_link s where batch_id=$1) links,
            (select jsonb_agg(to_jsonb(e) order by e.id) from lps_entry e where id=any($2::uuid[])) entries
        `,
            [lps.batchId, [lps.entryId, lps.splitEntryId]],
          )
        ).rows[0];
      const before = await frozen();
      const decisions = [
        { role: 'expert', decision: 'First review of synthetic source discrepancy' },
        { role: 'administrator', decision: 'Administrative clarification of the source row' },
        { role: 'expert', decision: 'Final decision on this synthetic source row' },
      ] as const;
      const all: any[] = [];
      let first: ReturnType<typeof sourceDecision> | undefined;
      for (const [index, input] of decisions.entries()) {
        const body = sourceDecision(input.role, input.decision, all[index - 1]?.id ?? null);
        first ??= body;
        const posted = await http.send('POST', resolutionsPath(), input.role, body);
        expect(posted.status).toBe(201);
        const saved = await posted.json();
        expect(saved).toMatchObject({
          revision: index + 1,
          supersedesId: body.supersedesId,
          decision: input.decision,
          recordedBy: actors[input.role].id,
          recordedAt: expect.any(String),
        });
        all.push(saved);
      }
      expect(await response(await http.send('POST', resolutionsPath(), 'expert', first))).toEqual(all[0]);
      expect((await http.send('POST', resolutionsPath(), 'director', sourceDecision('director', 'Refused director decision', all[2].id))).status).toBe(403);
      const changed = await http.send('POST', resolutionsPath(), 'expert', { ...first, decision: 'Altered replay' });
      expect(changed.status).toBe(409);
      expect(await changed.json()).toMatchObject({ code: 'lps_evidence_operation_reused' });
      const stale = await http.send(
        'POST', resolutionsPath(), 'administrator', sourceDecision('administrator', 'Outdated head', all[0].id),
      );
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: 'lps_evidence_conflict' });
      for (const role of ['expert', 'administrator', 'director'] as const) {
        const history = await response(await http.get(resolutionsPath() + '?offset=1&limit=1', role));
        expect(history).toEqual({
          entryId: lps.entryId,
          rowId: lps.rowId,
          total: 3,
          offset: 1,
          limit: 1,
          items: [all[1]],
        });
        expect((await response(await http.get(evidencePath(), role))).items[0].currentResolution).toEqual(all[2]);
      }
      expect((await response(await http.get(resolutionsPath(lps.rowId, lps.splitEntryId), 'expert'))).items).toEqual(
        [],
      );
      const audit = await pool.query(
        `select a.user_id,a.diff,a.at
        from lps_source_resolution l join audit_entries a on a.id=l.audit_entry_id
        where l.lps_entry_id=$1 and a.object_id=$1::text and a.object_type='lps_entry' and a.action='lps.edit'
        and a.outcome='ok' order by l.revision`,
        [lps.entryId],
      );
      expect(audit.rows.map((row) => row.diff)).toEqual(
        all.map((saved, index) => ({
          operation: 'source_resolution',
          rowId: lps.rowId,
          before: all[index - 1] ?? null,
          after: saved,
        })),
      );
      expect(audit.rows.map((row) => row.user_id)).toEqual(decisions.map((input) => actors[input.role].id));
      expect(await frozen()).toEqual(before);
    });
    it('serializes simultaneous staff decisions and retains each saved version despite logical deletion', async () => {
      const target = resolutionsPath(lps.mergedRowId);
      const writes = await Promise.all([
        http.send('POST', target, 'administrator', sourceDecision('administrator', 'First concurrent candidate')),
        http.send('POST', target, 'expert', sourceDecision('expert', 'Second concurrent candidate')),
      ]);
      expect(writes.map((r) => r.status).sort()).toEqual([201, 409]);
      const settled = await response(writes.find((r) => r.status === 201)!);
      expect((await response(await http.get(target, 'expert'))).items).toEqual([settled]);
      const rights = (
        await runtime!.query(`select
        has_table_privilege(current_user,'lps_source_resolution','INSERT') can_append,
        has_table_privilege(current_user,'lps_source_resolution','UPDATE,DELETE,TRUNCATE') can_rewrite,
        has_table_privilege(current_user,'lps_entry_source','INSERT,UPDATE,DELETE,TRUNCATE') can_relink`)
      ).rows[0];
      expect(rights).toEqual({ can_append: true, can_rewrite: false, can_relink: false });
      await expect(
        pool.query('update lps_source_resolution set decision=decision where id=$1', [settled.id]),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(pool.query('delete from lps_source_resolution where id=$1', [settled.id])).rejects.toMatchObject({
        code: '23514',
      });
      await expect(pool.query('truncate lps_source_resolution')).rejects.toMatchObject({ code: '23514' });
      // P1-01: the director cannot delete a project; the expert does.
      expect((await http.send('DELETE', `/api/v1/lps/entries/${lps.entryId}`, 'director')).status).toBe(403);
      expect((await http.send('DELETE', `/api/v1/lps/entries/${lps.entryId}`, 'expert')).status).toBe(204);
      expect((await http.get(evidencePath(), 'expert')).status).toBe(404);
      expect((await http.get(target, 'administrator')).status).toBe(404);
      const afterDeletion = await http.send('POST', target, 'expert', sourceDecision('expert', 'Decision after deletion'));
      expect(afterDeletion.status).toBe(404);
      expect(
        (await pool.query('select count(*)::int as n from lps_source_resolution where lps_entry_id=$1', [lps.entryId]))
          .rows[0]!.n,
      ).toBe(4);
      expect(
        (await pool.query('select count(*)::int as n from lps_entry_source where lps_entry_id=$1', [lps.entryId]))
          .rows[0]!.n,
      ).toBe(2);
    });
    it('refuses a replaced browser cookie before the first append and before replay, even for staff with the same role', async () => {
      const target = resolutionsPath(lps.rowId, lps.splitEntryId);
      const draft = sourceDecision('expert', 'Synthetic decision prepared by the original browser account');
      const changedCookie = () => fetch(http.base + target, {
        method: 'POST',
        headers: {
          cookie: 'imbc-session=other-lps-expert',
          origin: 'https://imbc.example.kz',
          'content-type': 'application/json',
        },
        body: JSON.stringify(draft),
      });
      const expectSessionChanged = async (request: Promise<Response>) => {
        const denied = await request;
        expect(denied.status).toBe(403);
        expect(await denied.json()).toMatchObject({ code: 'lps_evidence_session_changed' });
      };
      await expectSessionChanged(changedCookie());
      await expectSessionChanged(http.send('POST', target, 'expert', { ...draft, expectedOrganizationId: randomUUID() }));
      await expectSessionChanged(http.send('POST', target, 'expert', { ...draft, expectedRole: 'director' }));
      expect((await http.send('POST', target, 'expert', { ...draft, expectedAccountId: undefined })).status).toBe(400);
      expect((await response(await http.get(target, 'expert'))).items).toEqual([]);

      const accepted = await http.send('POST', target, 'expert', draft);
      expect(accepted.status).toBe(201);
      const receipt = await accepted.json();
      expect(receipt).toMatchObject({ recordedBy: actors.expert.id, revision: 1 });
      // Another tab changes the cookie before a retry of the exact original request.
      await expectSessionChanged(changedCookie());
      expect(await response(await http.send('POST', target, 'expert', draft))).toEqual(receipt);
      expect((await response(await http.get(target, 'expert'))).items).toEqual([receipt]);

      const auditRoute = '/api/v1/lps/entries/:id/source-evidence/:rowId/resolutions';
      // Filter by the actual cookie actor; the editor's account and draft are absent from these events.
      const query = new URLSearchParams({ userId: otherExpert.id, action: 'lps.edit', outcome: 'denied' });
      for (const [path, role] of [['/api/v1/lps/audit', 'expert'], ['/api/v1/audit', 'administrator']] as const) {
        const page = await response(await http.get(`${path}?${query}`, role));
        expect(page.total).toBe(2);
        expect(page.items).toHaveLength(2);
        for (const item of page.items) {
          expect(item).toMatchObject({
            userId: otherExpert.id,
            organizationId: otherExpert.organizationId,
            objectType: 'route',
            objectId: auditRoute,
            outcome: 'denied',
            diff: null,
          });
        }
      }
      const successful = await pool.query(
        `select user_id from audit_entries where action='lps.edit' and object_id=$1 and outcome='ok'
         and diff->>'operation'='source_resolution'`,
        [lps.splitEntryId],
      );
      expect(successful.rows).toEqual([{ user_id: actors.expert.id }]);
    });
    it('preserves migration identity trace through genuine producer submit/SME verification and deduplicates runtime plus imported cooperation', async () => {
      const p = (
        await pool.query(
          "select p.id,p.organization_id from manufacturer_profile p join organizations o on o.id=p.organization_id where o.bin='001100000001'",
        )
      ).rows[0];
      const trace = (
        await pool.query(
          'select row_id,target_id from import_source_link where batch_id=$1 order by row_id,target_id',
          [batch],
        )
      ).rows;
      // Fixture producer input removes an unconfirmed claim and completes every remaining section; publication is the real workflow below.
      await pool.query('delete from main_contact_ownership where organization_id=$1', [p.organization_id]);
      await pool.query('delete from certificate where organization_id=$1 and certificate_type_id is null', [
        p.organization_id,
      ]);
      const completed = await seedSubmissionProfile(pool, { profile: p.id, org: p.organization_id });
      await pool.query(
        `insert into main_contact_ownership(main_information_id,organization_id,field,owner,value)
   select id,organization_id,'companyPhone','manufacturer',company_phone from main_information where organization_id=$1`,
        [p.organization_id],
      );
      await pool.query(
        `update product_line p set name_ru='Producer completed product '||p.position_in_list,commodity_type_id=f.commodity_type_id,tn_ved_code=f.tn_ved_code,
   tn_ved_entry_id=f.tn_ved_entry_id,capacity_quantity=f.capacity_quantity,capacity_unit_id=f.capacity_unit_id
   from product_line f where f.id=$2 and p.organization_id=$1 and p.id<>f.id`,
        [p.organization_id, completed.rows.product_line!.id],
      );
      await pool.query(
        `update product_line p set name_en='Producer product '||p.identity_id,name_ru='Изделие '||p.identity_id,
   production_site_identity_id=s.identity_id from production_site s
   where p.organization_id=$1 and s.id=$2`,
        [p.organization_id, completed.rows.production_site!.id],
      );
      workflow = await createVerifiedFixtureWorkflow(pool);
      try {
        await workflow.verify(completed);
      } catch (error) {
        const e = error as { code?: string; extra?: unknown };
        throw new Error(JSON.stringify({ code: e.code, extra: e.extra }));
      }
      await workflow.green(completed);
      const visible = (await pool.query('select tier,site_surveyed from catalog_visible where profile_id=$1', [p.id]))
        .rows[0];
      expect(visible).toMatchObject({ tier: 'tier_1', site_surveyed: false });
      const verified = (
        await pool.query('select verified_revision_id from profile_section where profile_id=$1 order by kind', [p.id])
      ).rows;
      expect(verified).toHaveLength(7);
      expect(verified.every((r) => r.verified_revision_id)).toBe(true);
      const account = (
        await pool.query(
          "insert into user_accounts(organization_id,role,state,email)values($1,'operator','active','runtime-ncoc@fixture.local')returning id",
          [refs.NCOC],
        )
      ).rows[0].id;
      const operator = {
        ...actors.operator,
        id: account,
        email: 'runtime-ncoc@fixture.local',
        organizationId: refs.NCOC!,
      };
      const cooperation = new OperatorCooperationService(
        pool,
        new AuditService(drizzle(pool, { schema, casing: 'snake_case' })),
      );
      const requested = await cooperation.request(
        operator,
        p.id,
        { requested: true, expectedRequestId: null, expectedUpdatedAt: null },
        randomUUID(),
      );
      await cooperation.decide(
        actors.expert,
        p.id,
        requested.id,
        { requestId: requested.requestId, decision: 'validated', expectedDecision: 'waiting', expectedDecidedAt: null },
        randomUUID(),
      );
      expect((await pool.query('select works_with_major_count($1)n', [p.id])).rows[0].n).toBe(3);
      expect(
        (
          await pool.query(
            `select count(distinct operator_organization_id)::int n from (select operator_organization_id from works_with_mark where profile_id=$1 and confirmed
   union all select operator_organization_id from import_cooperation_fact where profile_id=$1)both_histories where operator_organization_id=$2`,
            [p.id, refs.NCOC],
          )
        ).rows[0].n,
      ).toBe(1);
      const before = (await pool.query('select to_jsonb(p)profile from manufacturer_profile p where id=$1', [p.id]))
        .rows[0].profile;
      await service.apply(actors.expert, batch, pins);
      expect(
        (await pool.query('select to_jsonb(p)profile from manufacturer_profile p where id=$1', [p.id])).rows[0].profile,
      ).toEqual(before);
      expect(
        (
          await pool.query(
            'select row_id,target_id from import_source_link where batch_id=$1 order by row_id,target_id',
            [batch],
          )
        ).rows,
      ).toEqual(trace);
      expect(
        (await pool.query('select verified_revision_id from profile_section where profile_id=$1 order by kind', [p.id]))
          .rows,
      ).toEqual(verified);
    });
    it('stages exact PDF map once only for accepted manufacturer source and keeps raw map evidence Class-C', async () => {
      const maps = new PdfMappingService(service),
        bytes = Buffer.from('reference,bin,filename\nref-1,001100000001,fixture.pdf\n');
      await expect(maps.stage(actors.administrator, batch, 'mapping.csv', bytes)).rejects.toMatchObject({
        status: 403,
      });
      const map = await maps.stage(actors.expert, batch, 'mapping.csv', bytes);
      expect(await maps.stage(actors.expert, batch, 'mapping.csv', bytes)).toMatchObject({
        mapId: map.mapId,
        replayed: true,
      });
      const route = `/api/v1/initial-migration/${batch}/pdf-maps/${map.mapId}/rows`;
      expect((await http.get(route, 'administrator')).status).toBe(403);
      expect((await http.get(route, 'director')).status).toBe(200);
      expect((await pool.query('select count(*)::int n from import_pdf_map_resolution')).rows[0].n).toBe(0);
      await expect(maps.stage(actors.expert, randomUUID(), 'mapping.csv', bytes)).rejects.toMatchObject({
        status: 404,
      });
    });
    it('refuses unresolved mapping and exact file/survey/company/version violations with no canonical changes', async () => {
      const maps = new PdfMappingService(service),
        map = (await pool.query('select id,source_sha256 from import_pdf_map_batch limit 1')).rows[0],
        row = (await pool.query('select id from import_pdf_map_row where map_id=$1', [map.id])).rows[0],
        survey = (await pool.query('select to_jsonb(s)r from site_survey_record s limit 1')).rows[0].r;
      const base = {
        sourceSha256: map.source_sha256,
        reference: 'ref-1',
        bin: '001100000001',
        surveyRecordId: survey.id,
        fileObjectId: randomUUID(),
        fileVersionId: randomUUID(),
        expectedUpdatedAt: survey.updated_at,
        signed: true,
        decision: 'SME explicitly identified signed original document.',
      };
      const route = `/api/v1/initial-migration/${batch}/pdf-maps/${map.id}/rows/${row.id}/attachment`;
      expect((await http.send('POST', route, 'expert', { ...base, bin: '001100000002' })).status).toBe(409);
      expect((await http.send('POST', route, 'expert', { ...base, surveyRecordId: randomUUID() })).status).toBe(409);
      expect((await http.send('POST', route, 'expert', { ...base, signed: false })).status).toBe(400);
      expect((await http.send('POST', route, 'expert', base)).status).toBe(400);
      for (const [organization, purpose, media] of [
        [actors.manufacturer.organizationId, 'site_survey_report', 'application/pdf'],
        [survey.organization_id, 'document_file', 'application/pdf'],
        [survey.organization_id, 'site_survey_report', 'image/png'],
      ]) {
        const file = (
          await pool.query(
            "insert into file_object(organization_id,purpose,data_class)values($1,$2,'c_imbc')returning id",
            [organization, purpose],
          )
        ).rows[0].id;
        const version = (
          await pool.query(
            "insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_verified_at,storage_key)values($1,1,'fixture.pdf',1,$2,$2,'synthetic-proof',now(),$3)returning id",
            [file, media, randomUUID()],
          )
        ).rows[0].id;
        expect(
          (await http.send('POST', route, 'expert', { ...base, fileObjectId: file, fileVersionId: version })).status,
        ).toBe(media === 'image/png' ? 409 : 400);
      }
      const bytes = Buffer.from('reference,bin\nshared,001100000001\nshared,001100000002'),
        conflictMap = await maps.stage(actors.expert, batch, 'conflict.csv', bytes),
        conflictRow = (await maps.rows(actors.expert, batch, conflictMap.mapId, {})).rows[0] as any;
      await expect(
        maps.attach(actors.expert, batch, conflictMap.mapId, conflictRow.id, {
          ...base,
          sourceSha256: (
            await pool.query('select source_sha256 from import_pdf_map_batch where id=$1', [conflictMap.mapId])
          ).rows[0].source_sha256,
          reference: 'shared',
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        (await pool.query('select to_jsonb(s)r from site_survey_record s where id=$1', [survey.id])).rows[0].r,
      ).toEqual(survey);
      expect((await pool.query('select count(*)::int n from import_pdf_map_resolution')).rows[0].n).toBe(0);
    });
    it('rolls back late PDF projection failure, then atomically attaches exact signed pin without inventing dates or re-verifying profile', async () => {
      const map = (
          await pool.query(
            "select id,source_sha256 from import_pdf_map_batch where source_filename='mapping.csv' limit 1",
          )
        ).rows[0],
        row = (await pool.query('select id from import_pdf_map_row where map_id=$1', [map.id])).rows[0],
        survey = (await pool.query('select to_jsonb(s)r from site_survey_record s limit 1')).rows[0].r;
      const file = (
        await pool.query(
          "insert into file_object(organization_id,purpose,data_class)values($1,'site_survey_report','c_imbc')returning id",
          [survey.organization_id],
        )
      ).rows[0].id;
      const version = (
        await pool.query(
          "insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_verified_at,storage_key)values($1,1,'fixture.pdf',1,'application/pdf','application/pdf','synthetic-proof',now(),$2)returning id",
          [file, randomUUID()],
        )
      ).rows[0].id;
      const base = {
        sourceSha256: map.source_sha256,
        reference: 'ref-1',
        bin: '001100000001',
        surveyRecordId: survey.id,
        fileObjectId: file,
        fileVersionId: version,
        expectedUpdatedAt: survey.updated_at,
        signed: true,
        decision: 'SME explicitly identified signed original document.',
      };
      const route = `/api/v1/initial-migration/${batch}/pdf-maps/${map.id}/rows/${row.id}/attachment`,
        before = (await pool.query('select to_jsonb(p)p from manufacturer_profile p where id=$1', [survey.profile_id]))
          .rows[0].p,
        verified = (
          await pool.query('select verified_revision_id from profile_section where profile_id=$1 order by kind', [
            survey.profile_id,
          ])
        ).rows;
      expect((await http.send('POST', route, 'expert', { ...base, fileVersionId: randomUUID() })).status).toBe(409);
      class Fault extends PdfMappingService {
        protected override async mutationHook(phase: string) {
          if (phase === 'projection') throw new Error('Invented late PDF rollback control');
        }
      }
      const state = (
        await pool.query('select to_jsonb(s)s from site_survey_publication_state s where profile_id=$1', [
          survey.profile_id,
        ])
      ).rows[0].s;
      await expect(new Fault(service).attach(actors.expert, batch, map.id, row.id, base)).rejects.toThrow(
        'Invented late PDF rollback control',
      );
      expect(
        (await pool.query('select to_jsonb(s)r from site_survey_record s where id=$1', [survey.id])).rows[0].r,
      ).toEqual(survey);
      expect(
        (
          await pool.query('select to_jsonb(s)s from site_survey_publication_state s where profile_id=$1', [
            survey.profile_id,
          ])
        ).rows[0].s,
      ).toEqual(state);
      expect((await pool.query('select count(*)::int n from import_pdf_map_resolution')).rows[0].n).toBe(0);
      const reply = await http.send('POST', route, 'expert', base);
      if (reply.status !== 201) throw new Error(JSON.stringify(await response(reply)));
      const accepted = await response(reply);
      expect(accepted).toMatchObject({ replayed: false });
      const now = (await pool.query('select to_jsonb(s)r from site_survey_record s where id=$1', [survey.id])).rows[0]
        .r;
      expect(now).toMatchObject({
        source: 'migration',
        recorded_by: null,
        visit_started_on: survey.visit_started_on,
        result: survey.result,
        expires_on: null,
        file_object_id: file,
        file_version_id: version,
      });
      expect(
        (await pool.query('select tier,site_surveyed from catalog_visible where profile_id=$1', [survey.profile_id]))
          .rows[0],
      ).toMatchObject({ tier: 'tier_2', site_surveyed: true });
      expect(
        (await pool.query('select to_jsonb(p)p from manufacturer_profile p where id=$1', [survey.profile_id])).rows[0]
          .p,
      ).toEqual(before);
      expect(
        (
          await pool.query('select verified_revision_id from profile_section where profile_id=$1 order by kind', [
            survey.profile_id,
          ])
        ).rows,
      ).toEqual(verified);
      const replay = await new PdfMappingService(service).attach(actors.expert, batch, map.id, row.id, base);
      expect(replay).toMatchObject({ resolutionId: accepted.resolutionId, replayed: true });
      await pool.query("update policy_rule set effect='deny' where role='expert' and action='imbc_records.edit'");
      await expect(
        new PdfMappingService(service).attach(actors.expert, batch, map.id, row.id, base),
      ).rejects.toMatchObject({ status: 403 });
      await pool.query("update policy_rule set effect='allow' where role='expert' and action='imbc_records.edit'");
    });
    it('keeps PDF original source, attachment receipt and scoped file pins immutable including TRUNCATE', async () => {
      await expect(pool.query('update import_pdf_map_row set raw=raw')).rejects.toMatchObject({ code: '23514' });
      await expect(pool.query('delete from import_pdf_map_resolution')).rejects.toMatchObject({ code: '23514' });
      await expect(pool.query('truncate import_pdf_map_resolution')).rejects.toMatchObject({ code: '23514' });
    });
    it('preserves actual existing AGAR create/edit/replay seals after additive migration action and keeps CDP historical provenance', async () => {
      const migrated = (await pool.query("select to_jsonb(r)r from agar_cdp_record r where source='migration' limit 1"))
        .rows[0].r;
      const product = (
        await pool.query(
          'select id from product_line_identity where profile_id=$1 and id not in(select product_line_identity_id from agar_cdp_record)limit 1',
          [migrated.profile_id],
        )
      ).rows[0].id;
      const runtime = new AgarCdpService(
          pool,
          new AuditService(drizzle(pool, { schema, casing: 'snake_case' })),
          new AgarCdpPublicationService(),
        ),
        body = {
          productLineIdentityId: product,
          status: 'shortlisted',
          executionPercent: null,
          reportFileId: null,
          comment: 'Actual current SME runtime work',
        },
        key = randomUUID();
      const created = await runtime.create(actors.expert, migrated.profile_id, body, key);
      expect(created).toMatchObject({
        kind: 'agar',
        source: 'expert',
        requestedByManufacturer: false,
        recordedBy: actors.expert.id,
      });
      const edited = await runtime.update(
        actors.expert,
        migrated.profile_id,
        created.id,
        {
          status: 'shortlisted',
          executionPercent: null,
          reportFileId: null,
          comment: 'Actual current edited runtime work',
          expectedUpdatedAt: created.updatedAt,
        },
        randomUUID(),
      );
      expect(edited.comment).toBe('Actual current edited runtime work');
      expect((await runtime.create(actors.expert, migrated.profile_id, body, key)).id).toBe(created.id);
      expect(
        (await pool.query('select to_jsonb(r)r from agar_cdp_record r where id=$1', [migrated.id])).rows[0].r,
      ).toEqual(migrated);
      const history = await runtime.history(actors.expert, migrated.profile_id, migrated.id, {});
      expect(history.items).toHaveLength(1);
      expect(history.items[0]).toMatchObject({ action: 'agar_cdp.migrated', before: null, actorId: actors.expert.id });
    });
    it('denies late target injection, forged current receipts and broad app-role original-evidence mutations', async () => {
      const target = (await pool.query('select * from import_target limit 1')).rows[0];
      await expect(
        pool.query(
          'insert into import_target(batch_id,target_kind,scope_key,target_id,organization_id,payload_sha256)values($1,$2,$3,$4,$5,$6)',
          [
            batch,
            target.target_kind,
            'invented-late-target',
            target.target_id,
            target.organization_id,
            target.payload_sha256,
          ],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        pool.query(`insert into agar_cdp_operation(id,record_id,profile_id,organization_id,actor_id,action,idempotency_key,request_fingerprint,
   audit_entry_id,before_record,after_record,response_receipt,after_record_hash,response_hash,recorded_at)
   select uuidv7(),record_id,profile_id,organization_id,actor_id,'agar_cdp.created',uuidv7(),request_fingerprint,audit_entry_id,before_record,after_record,response_receipt,'derive','derive',recorded_at from agar_cdp_operation where action='agar_cdp.migrated'limit 1`),
      ).rejects.toMatchObject({ code: '23514' });
      for (const source of ['import_batch', 'import_row', 'import_pdf_map_batch', 'import_pdf_map_row']) {
        const table = pg.escapeIdentifier(source);
        const permissions = await runtime!.query<{ can_update: boolean }>(
          `select has_table_privilege(current_user, $1, 'UPDATE') as can_update`,
          [source],
        );
        expect(permissions.rows[0]!.can_update).toBe(false);
        const { rows } = await runtime!.query<{ id: string }>(`select id from ${table} limit 1 for share`);
        expect(rows).toHaveLength(1);
        await expect(runtime!.query(`update ${table} set id=id where id=$1`, [rows[0]!.id])).rejects.toMatchObject({
          code: '23514',
        });
        await expect(runtime!.query(`delete from ${table} where id=$1`, [rows[0]!.id])).rejects.toMatchObject({
          code: '42501',
        });
      }
      await expect(runtime!.query('update import_row set raw=raw')).rejects.toMatchObject({ code: '42501' });
      await expect(runtime!.query('truncate import_pdf_map_resolution')).rejects.toMatchObject({ code: '42501' });
    });
  },
);
