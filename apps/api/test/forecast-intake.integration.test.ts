import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { DictionariesService } from '../src/modules/dictionaries/dictionaries.service.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import {
  forecastPreparationStatement,
  ForecastIntakeService,
} from '../src/modules/forecast/forecast-intake.service.js';
import * as forecastWorkbook from '../src/modules/forecast/forecast-workbook.js';
import {
  absentLegacyFixtureProcesses,
  MissingLegacyFixtureStorage,
} from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { writeNativeArtifact } from './support/native-artifacts.js';

const migrationFolder = fileURLToPath(new URL('../drizzle/', import.meta.url));
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
type Quantity = string | number | Date | { formula: string; result: number };
const exact = '7.123456789012345678901';
const volumeRows = 77_171;
const ignoredFpal = 'synthetic field intentionally outside the contract';
const referenceRaceCode = '8471987654';
const { stageForecastWorkbook } = forecastWorkbook;

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function workbook(
  kind:
    | 'valid'
    | 'invalid-header'
    | 'retry'
    | 'volume'
    | 'legacy'
    | 'reference-race'
    | 'retry-overlap',
) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('consolidated');
  sheet.addRow([
    'id',
    'KPVED_code',
    'KPVED_name',
    kind === 'invalid-header' ? 'Unknown heading' : 'TNVED_code',
    'FPAL Code',
    'Commodity name',
    'sub_commodity_name',
    'Full Description',
    'Unit of Measure',
    'Total Estimated until 2035',
  ]);
  const add = (
    quantity: Quantity,
    commodity = 'Approved valves',
    unit = 'Each',
    source: string | null = null,
  ) =>
    sheet.addRow([
      source,
      null,
      null,
      kind === 'reference-race' || kind === 'retry-overlap'
        ? referenceRaceCode
        : '0848199',
      ignoredFpal,
      commodity,
      'Approved fitting',
      'Synthetic description',
      unit,
      quantity,
    ]);
  add(
    exact,
    undefined,
    undefined,
    kind === 'retry' || kind === 'legacy' || kind === 'retry-overlap'
      ? kind + '-source'
      : null,
  );
  if (kind === 'valid') {
    add('-0.2345');
    add(new Date('2031-07-21T00:00:00.000Z'));
    add({ formula: '1+2', result: 3 });
    add('4', 'Unapproved product label', 'Ambiguous unit');
    sheet.getCell('E7').value = ignoredFpal;
    add(0, undefined, undefined, '0008');
  }
  if (kind === 'volume') {
    for (let n = 1; n < volumeRows; n++) add(exact);
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'Forecast admin intake on the owned PostgreSQL',
  () => {
    it('requires human preparation before staging and preserves exact 0046 grants, receipts and replay history across the upgrade', async () => {
      const owner = openTestPool();
      const runtimeRole = 'forecast_intake_' + randomUUID().replaceAll('-', '');
      const roleName = pg.escapeIdentifier(runtimeRole);
      let createdRole = false;
      let runtime: pg.Pool | undefined;
      try {
        await resetDatabase(owner);
        const apply = (untilTag: string) =>
          applyMigrations(owner, migrationFolder, undefined, { untilTag });
        await apply('0032_file_cutover_prepare');
        const drain = absentLegacyFixtureProcesses(owner);
        await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
        await reconcileLegacyFileStorage(
          owner,
          new MissingLegacyFixtureStorage(),
          {
            filesBucket: 'forecast-intake-fixture-files',
            legacyBucket: 'forecast-intake-fixture-legacy',
            drain,
          },
        );
        await apply('0045_nda_publication');
        const originalNda = 'Synthetic existing legal revision';
        await owner.query(
          'insert into nda_version(version_number,body,is_current) values(42,$1,true)',
          [originalNda],
        );
        const ndaFacts = async () =>
          (await owner.query('select * from nda_version order by id')).rows;
        const beforeNda = await ndaFacts();
        const organizationId = (
          await owner.query<{ id: string }>(
            "select id from organizations where type='imbc'",
          )
        ).rows[0]!.id;
        const actor = async (
          role: 'administrator' | 'director',
          label: string,
        ): Promise<AuthUser> => {
          const email = label + '@forecast-intake.local';
          const { id } = (
            await owner.query<{ id: string }>(
              "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
              [organizationId, role, email],
            )
          ).rows[0]!;
          return {
            id,
            email,
            role,
            organizationId,
            organizationType: 'imbc',
            locale: 'ru',
            fullName: null,
          };
        };
        const [admin, otherAdmin, director] = await Promise.all([
          actor('administrator', 'first'),
          actor('administrator', 'second'),
          actor('director', 'director'),
        ]);
        const journal = async () =>
          (
            await owner.query<{ hash: string; created_at: string }>(
              'select hash,created_at from drizzle.__drizzle_migrations order by id',
            )
          ).rows;
        const prefix = await journal();
        expect(prefix).toHaveLength(46);
        await apply('0046_forecast_intake');
        const upgraded = await journal();
        expect(upgraded.slice(0, 46)).toEqual(prefix);
        const declared = JSON.parse(
          await readFile(
            new URL('../drizzle/meta/_journal.json', import.meta.url),
            'utf8',
          ),
        ).entries.find(
          (entry: { tag: string }) => entry.tag === '0046_forecast_intake',
        ) as { tag: string; when: number };
        expect(upgraded[46]).toEqual({
          hash: sha(
            await readFile(
              new URL('../drizzle/0046_forecast_intake.sql', import.meta.url),
            ),
          ),
          created_at: String(declared.when),
        });
        expect(upgraded).toHaveLength(47);
        await apply('0046_forecast_intake');
        expect(await journal()).toEqual(upgraded);
        expect(await ndaFacts()).toEqual(beforeNda);

        const entry = async (
          kind: string,
          code: string,
          parent: string | null = null,
        ) =>
          (
            await owner.query<{ id: string }>(
              'insert into dictionary_entry(dictionary_id,code,parent_entry_id) select id,$2,$3 from dictionary where code=$1 returning id',
              [kind, code, parent],
            )
          ).rows[0]!.id;
        const commodity = await entry('forecast_commodity', 'fixture-valves');
        const [subcommodity, unit, otherUnit] = await Promise.all([
          entry('forecast_subcommodity', 'fixture-fitting', commodity),
          entry('unit', 'fixture-each'),
          entry('unit', 'fixture-alternate'),
        ]);
        await owner.query(
          "insert into dictionary_entry_translation(dictionary_entry_id,language,name) values($1,'en',$2)",
          [unit, 'Synthetic original label'],
        );
        await owner.query(`insert into dictionary_entry(dictionary_id,code)
        select id,'0848199999' from dictionary where code='tn_ved' on conflict do nothing`);
        const officialCodes = (
          await owner.query<{
            code: string;
          }>(`select e.code from dictionary_entry e join dictionary d on d.id=e.dictionary_id
        where d.code='tn_ved' and e.retired_at is null and e.code ~ '^[0-9]{1,10}$' order by e.code collate "C"`)
        ).rows.map(({ code }) => code);
        expect(officialCodes).toContain('0848199999');
        const approvedAliases = {
          commodities: [
            { source: 'Approved valves', dictionaryEntryId: commodity },
          ],
          subcommodities: [
            {
              source: 'Approved fitting',
              dictionaryEntryId: subcommodity,
              parentCommodityId: commodity,
            },
          ],
          units: [
            { source: 'Each', dictionaryEntryId: unit },
            { source: 'Ambiguous unit', dictionaryEntryId: unit },
            { source: 'Ambiguous unit', dictionaryEntryId: otherUnit },
          ],
          kpved: [],
        };
        const submission = { horizonEndYear: 2035, approvedAliases };
        await owner.query(`create role ${roleName} nologin`);
        createdRole = true;
        await applyAppRoleGrants(owner, runtimeRole);
        runtime = new pg.Pool({
          connectionString: process.env.TEST_DATABASE_URL,
          options: `-c role=${runtimeRole}`,
          max: 6,
        });
        expect(
          (await runtime.query('select current_user as role')).rows[0]!.role,
        ).toBe(runtimeRole);
        // Preserve one actual 0046 intake produced by its restricted role before 0047 exists.
        const legacySource = await workbook('legacy');
        const oldParsed = await stageForecastWorkbook(legacySource, 2035, {
          ...approvedAliases,
          tnVedCodes: officialCodes,
        });
        const legacyVersion = (
          await runtime.query<{ version_id: string }>(
            'select * from public.forecast_intake_stage($1,$2,$3,$4,$5,$6,$7,$8,$9,null)',
            [
              admin.id,
              organizationId,
              oldParsed.source.sha256,
              legacySource.length,
              2035,
              JSON.stringify(approvedAliases),
              JSON.stringify(officialCodes),
              JSON.stringify(oldParsed.acceptedLines),
              JSON.stringify(oldParsed.issues),
            ],
          )
        ).rows[0]!.version_id;
        const historicalFacts = async () =>
          (
            await owner.query(
              `
          select to_jsonb(s)-'preparation_approval_id' as receipt,to_jsonb(v) as version,to_jsonb(a) as audit,
            (select jsonb_agg(to_jsonb(l) order by l.id) from forecast_line l where l.forecast_version_id=v.id) as lines
          from forecast_intake_source s join forecast_version v on v.id=s.version_id join audit_entries a on a.id=s.audit_entry_id
          where s.version_id=$1`,
              [legacyVersion],
            )
          ).rows;
        const beforePreparation = await historicalFacts();

        await apply('0047_forecast_preparation');
        const preparedJournal = await journal();
        expect(preparedJournal.slice(0, 47)).toEqual(upgraded);
        expect(preparedJournal).toHaveLength(48);
        const preparationDeclared = JSON.parse(
          await readFile(
            new URL('../drizzle/meta/_journal.json', import.meta.url),
            'utf8',
          ),
        ).entries.find(
          (entry: { tag: string }) => entry.tag === '0047_forecast_preparation',
        ) as { when: number };
        expect(preparedJournal[47]).toEqual({
          hash: sha(
            await readFile(
              new URL(
                '../drizzle/0047_forecast_preparation.sql',
                import.meta.url,
              ),
            ),
          ),
          created_at: String(preparationDeclared.when),
        });
        await apply('0047_forecast_preparation');
        expect(await journal()).toEqual(preparedJournal);
        expect(await historicalFacts()).toEqual(beforePreparation);
        expect(
          (
            await owner.query(
              'select preparation_approval_id from forecast_intake_source where version_id=$1',
              [legacyVersion],
            )
          ).rows,
        ).toEqual([{ preparation_approval_id: null }]);
        expect(
          (
            await owner.query(
              `select to_regprocedure('public.forecast_intake_stage(uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet)') old`,
            )
          ).rows,
        ).toEqual([{ old: null }]);
        await applyAppRoleGrants(owner, runtimeRole);

        const tables = (
          await owner.query<{ can_access: boolean }>(
            `select has_table_privilege($1,'public.'||t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') can_access
         from unnest(array['forecast_version','forecast_import_issue','forecast_line','forecast_intake_source','forecast_preparation_approval']) t`,
            [runtimeRole],
          )
        ).rows;
        expect(tables).toEqual(
          Array.from({ length: 5 }, () => ({ can_access: false })),
        );
        const service = new ForecastIntakeService(
          runtime,
          new AuditService(drizzle(runtime, { schema, casing: 'snake_case' })),
        );
        const [source, missingHeader, retrySource] = await Promise.all([
          workbook('valid'),
          workbook('invalid-header'),
          workbook('retry'),
        ]);
        const counts = async () =>
          (
            await owner.query(
              `
            select (select count(*)::int from forecast_version where id<>$1) as versions,
                   (select count(*)::int from forecast_line where forecast_version_id<>$1) as lines,
                   (select count(*)::int from forecast_import_issue where forecast_version_id<>$1) as issues,
                   (select count(*)::int from forecast_intake_source where version_id<>$1) as sources,
                   (select count(*)::int from audit_entries where action='forecast.staged' and object_id<>$1::uuid::text) as audit
          `,
              [legacyVersion],
            )
          ).rows[0];
        const empty = {
          versions: 0,
          lines: 0,
          issues: 0,
          sources: 0,
          audit: 0,
        };
        const approvals = async () =>
          (
            await owner.query(
              'select count(*)::int n from forecast_preparation_approval',
            )
          ).rows[0]!.n;
        const approvalRequest = (review: {
          sourceSha256: string;
          referenceSha256: string;
        }) => ({
          ...submission,
          reviewedSourceSha256: review.sourceSha256,
          reviewedReferenceSha256: review.referenceSha256,
          statement: forecastPreparationStatement,
        });
        const approve = async (who: AuthUser, book: Buffer) =>
          service.approvePreparation(
            who,
            book,
            approvalRequest(
              await service.reviewPreparation(who, book, submission),
            ),
          );

        await expect(
          service.stage(admin, source, submission),
        ).rejects.toMatchObject({ code: 'forecast_preparation_required' });
        await expect(
          service.reviewPreparation(director, source, submission),
        ).rejects.toMatchObject({ code: 'forbidden' });
        expect(
          (
            await owner.query(
              "select count(*)::int n from audit_entries where user_id=$1 and action='forecast.manage' and outcome='denied'",
              [director.id],
            )
          ).rows,
        ).toEqual([{ n: 1 }]);
        await expect(
          service.reviewPreparation(admin, missingHeader, submission),
        ).rejects.toMatchObject({ code: 'forecast_headers_invalid' });
        await expect(
          service.reviewPreparation(admin, source, {
            ...submission,
            approvedAliases: {
              ...approvedAliases,
              units: [{ source: 'Each', dictionaryEntryId: commodity }],
            },
          }),
        ).rejects.toMatchObject({ code: 'forecast_reference_invalid' });

        const review = await service.reviewPreparation(
          admin,
          source,
          submission,
        );
        expect(review).toMatchObject({
          sourceSha256: sha(source),
          horizonEndYear: 2035,
          sourceRows: 6,
          draftRows: 2,
          withheldRows: 4,
          issueCount: 5,
          classificationLabels: expect.arrayContaining([
            {
              id: unit,
              dictionary: 'unit',
              code: 'fixture-each',
              parent: null,
              names: { en: 'Synthetic original label' },
            },
          ]),
        });
        expect(await counts()).toEqual(empty);
        expect(await approvals()).toBe(0);
        // The approve action is explicit: viewing the review or sending different bytes is not the statement.
        const { statement: _statement, ...withoutStatement } =
          approvalRequest(review);
        await expect(
          service.approvePreparation(admin, source, withoutStatement),
        ).rejects.toMatchObject({ name: 'ZodError' });
        await expect(
          service.approvePreparation(
            admin,
            retrySource,
            approvalRequest(review),
          ),
        ).rejects.toMatchObject({
          code: 'forecast_preparation_mismatch',
        });
        await expect(
          service.approvePreparation(admin, source, {
            ...approvalRequest(review),
            horizonEndYear: 2031,
          }),
        ).rejects.toMatchObject({
          code: 'forecast_reference_changed',
        });
        await expect(
          service.approvePreparation(admin, retrySource, {
            ...approvalRequest(review),
            reviewedSourceSha256: sha(retrySource),
          }),
        ).rejects.toMatchObject({ code: 'forecast_reference_changed' });
        expect(await approvals()).toBe(0);
        const [adminApproval, otherApproval] = await Promise.all([
          service.approvePreparation(admin, source, approvalRequest(review)),
          approve(otherAdmin, source),
        ]);
        expect(adminApproval).toMatchObject({
          sourceSha256: sha(source),
          approvedBy: admin.id,
          referenceSha256: review.referenceSha256,
          horizonEndYear: 2035,
          replayed: false,
        });
        expect(
          await service.approvePreparation(
            admin,
            source,
            approvalRequest(review),
          ),
        ).toEqual({ ...adminApproval, replayed: true });
        expect(await approvals()).toBe(2);
        const prepared = {
          ...submission,
          preparationApprovalId: adminApproval.approvalId,
        };
        const otherPrepared = {
          ...submission,
          preparationApprovalId: otherApproval.approvalId,
        };

        await expect(
          service.stage(otherAdmin, source, prepared),
        ).rejects.toMatchObject({ code: 'forecast_preparation_required' });
        await owner.query(
          "update user_accounts set state='blocked' where id=$1",
          [otherAdmin.id],
        );
        try {
          await expect(
            service.stage(otherAdmin, source, otherPrepared),
          ).rejects.toMatchObject({ code: 'forbidden' });
        } finally {
          await owner.query(
            "update user_accounts set state='active' where id=$1",
            [otherAdmin.id],
          );
        }
        await expect(
          service.stage(admin, retrySource, prepared),
        ).rejects.toMatchObject({ code: 'forecast_preparation_mismatch' });
        await expect(
          service.stage(admin, source, { ...prepared, horizonEndYear: 2031 }),
        ).rejects.toMatchObject({ code: 'forecast_preparation_mismatch' });
        await expect(
          service.stage(admin, source, {
            ...prepared,
            approvedAliases: {
              ...approvedAliases,
              units: approvedAliases.units.slice(0, 2),
            },
          }),
        ).rejects.toMatchObject({ code: 'forecast_preparation_mismatch' });
        const renameLabel = (name: string) =>
          owner.query(
            "update dictionary_entry_translation set name=$1 where dictionary_entry_id=$2 and language='en'",
            [name, unit],
          );
        await renameLabel('Synthetic updated label');
        try {
          await expect(
            service.stage(admin, source, prepared),
          ).rejects.toMatchObject({ code: 'forecast_reference_changed' });
          expect(
            await service.approvePreparation(
              admin,
              source,
              approvalRequest(review),
            ),
          ).toEqual({ ...adminApproval, replayed: true });
        } finally {
          await renameLabel('Synthetic original label');
        }
        expect(await counts()).toEqual(empty);
        const legacyApproval = await approve(admin, legacySource);
        await expect(
          service.stage(admin, legacySource, {
            ...submission,
            preparationApprovalId: legacyApproval.approvalId,
          }),
        ).rejects.toMatchObject({
          code: 'forecast_legacy_preparation_required',
        });
        expect(await historicalFacts()).toEqual(beforePreparation);

        const attempts = await Promise.all([
          service.stage(admin, source, prepared),
          service.stage(otherAdmin, source, {
            ...otherPrepared,
            approvedAliases: {
              ...approvedAliases,
              units: [...approvedAliases.units]
                .reverse()
                .concat(approvedAliases.units[0]!),
            },
          }),
        ]);
        expect(attempts.map((a) => a.replayed).sort()).toEqual([false, true]);
        const winner = attempts.find((a) => !a.replayed)!;
        expect(attempts.find((a) => a.replayed)).toEqual({
          ...winner,
          replayed: true,
        });
        expect(winner.importedBy).toBe(
          attempts[0]!.replayed ? otherAdmin.id : admin.id,
        );
        expect(winner).toMatchObject({
          preparationApprovalId: attempts[0]!.replayed
            ? otherApproval.approvalId
            : adminApproval.approvalId,
          sourceSha256: sha(source),
          horizonEndYear: 2035,
          sourceRows: 6,
          draftRows: 2,
          withheldRows: 4,
          issueCount: 5,
        });
        expect(await service.stage(admin, source, prepared)).toEqual({
          ...winner,
          replayed: true,
        });
        const changedMetadata = {
          ...submission,
          approvedAliases: {
            ...approvedAliases,
            units: approvedAliases.units.slice(0, 2),
          },
        };
        const changedReview = await service.reviewPreparation(
          admin,
          source,
          changedMetadata,
        );
        const changedApproval = await service.approvePreparation(
          admin,
          source,
          { ...approvalRequest(changedReview), ...changedMetadata },
        );
        await expect(
          service.stage(admin, source, {
            ...changedMetadata,
            preparationApprovalId: changedApproval.approvalId,
          }),
        ).rejects.toMatchObject({ code: 'forecast_source_already_staged' });
        expect(await counts()).toEqual({
          versions: 1,
          lines: 2,
          issues: 5,
          sources: 1,
          audit: 1,
        });

        const [evidence, draft, issues] = await Promise.all([
          owner.query(
            `
          select s.source_sha256,s.source_bytes,s.sheet_name,s.approved_aliases,s.approved_tn_ved_codes,v.horizon_end_year,
            v.published_at,v.published_by,a.action,a.user_id,a.diff,s.preparation_approval_id
          from forecast_intake_source s join forecast_version v on v.id=s.version_id join audit_entries a on a.id=s.audit_entry_id
          where s.version_id=$1`,
            [winner.versionId],
          ),
          owner.query(
            `select row_number,source_id,kpved_code,kpved_name,tn_ved_code,commodity_id,subcommodity_id,unit_id,total_quantity
          from forecast_line where forecast_version_id=$1 order by row_number`,
            [winner.versionId],
          ),
          owner.query(
            `select row_number,field,problem,source_values,resolved_at from forecast_import_issue
          where forecast_version_id=$1 order by row_number,field`,
            [winner.versionId],
          ),
        ]);
        expect(evidence.rows).toEqual([
          {
            source_sha256: sha(source),
            source_bytes: source.length,
            sheet_name: 'consolidated',
            approved_aliases: {
              ...approvedAliases,
              units: expect.arrayContaining(approvedAliases.units),
            },
            approved_tn_ved_codes: officialCodes,
            horizon_end_year: 2035,
            published_at: null,
            published_by: null,
            action: 'forecast.staged',
            user_id: winner.importedBy,
            preparation_approval_id: winner.preparationApprovalId,
            diff: {
              preparationApprovalId: winner.preparationApprovalId,
              sourceSha256: sha(source),
              horizonEndYear: 2035,
              sourceRows: 6,
              draftRows: 2,
              withheldRows: 4,
              issueCount: 5,
            },
          },
        ]);
        const signedAudit = (
          await owner.query(
            `
          select p.statement,p.approved_by,p.source_sha256,p.horizon_end_year,p.reference_sha256,
            p.approved_at<=v.imported_at as approved_before_stage,a.action,a.user_id,a.diff,
            p.approved_tn_ved_codes,p.classification_labels,
            encode(sha256(convert_to(jsonb_build_object('sourceSha256',p.source_sha256,
              'horizonEndYear',p.horizon_end_year,'aliases',p.approved_aliases,'labels',p.classification_labels,
              'tnVed',p.approved_tn_ved_codes)::text,'UTF8')),'hex') as reconstructed_digest
          from forecast_preparation_approval p join audit_entries a on a.id=p.audit_entry_id
          join forecast_intake_source s on s.preparation_approval_id=p.id join forecast_version v on v.id=s.version_id
          where p.id=$1`,
            [winner.preparationApprovalId],
          )
        ).rows;
        expect(signedAudit).toEqual([
          {
            statement: forecastPreparationStatement,
            approved_by: winner.importedBy,
            source_sha256: sha(source),
            horizon_end_year: 2035,
            reference_sha256: review.referenceSha256,
            approved_before_stage: true,
            approved_tn_ved_codes: officialCodes,
            classification_labels: review.classificationLabels,
            reconstructed_digest: review.referenceSha256,
            action: 'forecast.preparation.approved',
            user_id: winner.importedBy,
            diff: {
              sourceSha256: sha(source),
              sourceBytes: source.length,
              horizonEndYear: 2035,
              referenceSha256: review.referenceSha256,
              statement: forecastPreparationStatement,
              authority: {
                role: 'administrator',
                action: 'forecast.manage',
                dataClass: 'f_forecast',
              },
            },
          },
        ]);
        await expect(
          owner.query(
            'update forecast_preparation_approval set approved_at=approved_at where id=$1',
            [winner.preparationApprovalId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          owner.query(
            'update audit_entries set diff=null where id=(select audit_entry_id from forecast_preparation_approval where id=$1)',
            [winner.preparationApprovalId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          owner.query(
            'update forecast_intake_source set approved_aliases=approved_aliases where version_id=$1',
            [winner.versionId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        const line = {
          kpved_code: null,
          kpved_name: null,
          tn_ved_code: '0848199',
          commodity_id: commodity,
          subcommodity_id: subcommodity,
          unit_id: unit,
        };
        expect(draft.rows).toEqual([
          { ...line, row_number: 2, source_id: null, total_quantity: exact },
          { ...line, row_number: 8, source_id: '0008', total_quantity: '0' },
        ]);
        expect(
          issues.rows.map((i) => [
            i.row_number,
            i.field,
            i.problem,
            i.resolved_at,
          ]),
        ).toEqual([
          [3, 'total_quantity', 'negative_quantity', null],
          [4, 'total_quantity', 'invalid_quantity', null],
          [5, 'total_quantity', 'invalid_quantity', null],
          [6, 'commodity', 'unmapped_alias', null],
          [6, 'unit', 'ambiguous_alias', null],
        ]);
        const expectedNegativeLine = {
          sourceId: null,
          kpvedCode: null,
          kpvedName: null,
          kpvedEntryId: null,
          tnVedCode: '0848199',
          commodityId: commodity,
          subcommodityId: subcommodity,
          description: 'Synthetic description',
          unitId: unit,
          totalQuantity: '-0.2345',
        };
        expect(issues.rows[0]!.source_values).toEqual({
          total_quantity: {
            kind: 'text',
            value: '-0.2345',
            canonicalLine: { version: 1, line: expectedNegativeLine },
            correctionDefaults: {
              version: 1,
              values: expectedNegativeLine,
              blank: false,
            },
          },
        });
        expect(
          JSON.stringify([evidence.rows, draft.rows, issues.rows]),
        ).not.toContain(ignoredFpal);

        const reviewedRetry = await service.reviewPreparation(
          admin,
          retrySource,
          submission,
        );
        const retryApproval = await service.approvePreparation(
          admin,
          retrySource,
          approvalRequest(reviewedRetry),
        );
        const retryPrepared = {
          ...submission,
          preparationApprovalId: retryApproval.approvalId,
        };
        // Model an unavailable audit sink at the end of a legitimate staged import. It must leave no partial draft.
        await owner.query(`create function public.fail_forecast_intake_fixture() returns trigger language plpgsql as $body$
        begin raise exception 'Synthetic forecast audit write interrupted' using errcode='P0001'; end $body$;
        create trigger fail_forecast_intake_fixture before insert on audit_entries for each row
           when (NEW.action='forecast.staged') execute function public.fail_forecast_intake_fixture()`);
        try {
          await expect(
            service.stage(admin, retrySource, retryPrepared),
          ).rejects.toMatchObject({ cause: { code: 'P0001' } });
          expect(await counts()).toEqual({
            versions: 1,
            lines: 2,
            issues: 5,
            sources: 1,
            audit: 1,
          });
        } finally {
          await owner.query(
            'drop trigger fail_forecast_intake_fixture on audit_entries; drop function public.fail_forecast_intake_fixture()',
          );
        }
        await expect(
          service.stage(admin, retrySource, retryPrepared),
        ).resolves.toMatchObject({
          sourceSha256: sha(retrySource),
          sourceRows: 1,
          draftRows: 1,
          withheldRows: 0,
          issueCount: 0,
          replayed: false,
        });
        expect(await counts()).toEqual({
          versions: 2,
          lines: 3,
          issues: 5,
          sources: 2,
          audit: 2,
        });
        expect(await ndaFacts()).toEqual(beforeNda);
        const volumeSource = await workbook('volume');
        const volumeApproval = await approve(admin, volumeSource);
        const volumePrepared = {
          ...submission,
          preparationApprovalId: volumeApproval.approvalId,
        };
        const started = performance.now();
        const simultaneous = await Promise.all([
          service.stage(admin, volumeSource, volumePrepared),
          service.stage(admin, volumeSource, volumePrepared),
        ]);
        const volume = simultaneous.find(({ replayed }) => !replayed)!;
        expect(simultaneous.filter(({ replayed }) => replayed)).toEqual([
          { ...volume, replayed: true },
        ]);
        const volumeElapsedMs = Math.round(performance.now() - started);
        expect(volume).toMatchObject({
          sourceSha256: sha(volumeSource),
          sourceRows: volumeRows,
          draftRows: volumeRows,
          withheldRows: 0,
          issueCount: 0,
          replayed: false,
        });
        expect(
          (
            await owner.query(
              'select count(*)::int n,max(total_quantity) as exact from forecast_line where forecast_version_id=$1',
              [volume.versionId],
            )
          ).rows,
        ).toEqual([{ n: volumeRows, exact }]);
        expect(
          await service.stage(admin, volumeSource, volumePrepared),
        ).toEqual({ ...volume, replayed: true });

        const referenceRaceSource = await workbook('reference-race');
        const beforeReferenceRace = await counts();
        const beforeRaceApprovals = await approvals();
        const oldReview = await service.reviewPreparation(
          admin,
          referenceRaceSource,
          submission,
        );
        expect(oldReview).toMatchObject({ draftRows: 0, withheldRows: 1 });
        const dictionaryDb = drizzle(runtime, { schema, casing: 'snake_case' });
        const dictionaryAudit = new AuditService(dictionaryDb);
        const dictionaries = new DictionariesService(
          dictionaryDb,
          runtime,
          dictionaryAudit,
        );
        // Pause after the real ADM-08 operation changed the row and recorded audit, just before commit.
        const holdDictionaryCommit = <T>(
          action: 'dictionary.entry_created' | 'dictionary.entry_retired',
          change: () => Promise<T>,
        ) => {
          const entered = gate();
          const release = gate();
          const record = dictionaryAudit.record.bind(dictionaryAudit);
          const hook = vi
            .spyOn(dictionaryAudit, 'record')
            .mockImplementation(async (event, tx) => {
              await record(event, tx);
              if (event.action === action) {
                entered.resolve();
                await release.promise;
              }
            });
          const result = change().finally(() => hook.mockRestore());
          return {
            result,
            entered: Promise.race([
              entered.promise,
              result.then(() => {
                throw new Error(
                  'Dictionary operation completed before its audit checkpoint',
                );
              }),
            ]),
            release: release.resolve,
          };
        };
        const waitForAdvisory = (
          classId: number,
          objectId: number,
          mode: string,
          n = 1,
        ) =>
          vi.waitFor(
            async () => {
              const { rows } = await owner.query<{ waiting: number }>(
                `
              select count(*)::int waiting from pg_locks
              where locktype='advisory' and classid=$1 and objid=$2 and objsubid=2
                and database=(select oid from pg_database where datname=current_database())
                and mode=$3 and not granted
            `,
                [classId, objectId, mode],
              );
              expect(rows[0]!.waiting).toBe(n);
            },
            { timeout: 1200, interval: 20 },
          );
        const waitForReferenceReaders = (n: number) =>
          waitForAdvisory(2146711107, 3, 'ShareLock', n);

        const publishing = holdDictionaryCommit(
          'dictionary.entry_created',
          () =>
            dictionaries.create(otherAdmin, 'tn_ved', {
              code: referenceRaceCode,
              parentCode: null,
              names: {
                ru: 'Синтетический код',
                kk: 'Сынақ коды',
                en: 'Synthetic code',
              },
            }),
        );
        let reviewAfterPublish: Awaited<
          ReturnType<typeof service.reviewPreparation>
        >;
        try {
          await publishing.entered;
          const review = service.reviewPreparation(
            admin,
            referenceRaceSource,
            submission,
          );
          const staleApproval = expect(
            service.approvePreparation(
              admin,
              referenceRaceSource,
              approvalRequest(oldReview),
            ),
          ).rejects.toMatchObject({ code: 'forecast_reference_changed' });
          const wait = Promise.all([review, staleApproval]);
          void wait.catch(() => undefined);
          try {
            await waitForReferenceReaders(2);
          } finally {
            publishing.release();
          }
          [reviewAfterPublish] = await wait;
        } finally {
          publishing.release();
        }
        const { entry: published } = await publishing.result;
        expect(reviewAfterPublish).toMatchObject({
          draftRows: 1,
          withheldRows: 0,
        });
        expect(reviewAfterPublish.referenceSha256).not.toBe(
          oldReview.referenceSha256,
        );
        expect(await approvals()).toBe(beforeRaceApprovals);
        const referenceRequests = approvalRequest(reviewAfterPublish);
        const freshApproval = await service.approvePreparation(
          admin,
          referenceRaceSource,
          referenceRequests,
        );
        const retiredReferenceSubmission = {
          ...submission,
          preparationApprovalId: freshApproval.approvalId,
        };
        const existingRetry = await service.stage(
          admin,
          retrySource,
          retryPrepared,
        );
        expect(existingRetry.replayed).toBe(true);
        // Let staging resolve the old reference and really parse the workbook. Pause before the
        // final database transaction so the retirement races with the commit-time recheck.
        const parsedAgainstOldCatalog = gate();
        const resumeStaging = gate();
        const parse = forecastWorkbook.stageForecastWorkbook;
        const parser = vi
          .spyOn(forecastWorkbook, 'stageForecastWorkbook')
          .mockImplementation(async (...args) => {
            const parsed = await parse(...args);
            if (parsed.source.sha256 === oldReview.sourceSha256) {
              parsedAgainstOldCatalog.resolve();
              await resumeStaging.promise;
            }
            return parsed;
          });
        const staleDraft = expect(
          service.stage(admin, referenceRaceSource, retiredReferenceSubmission),
        ).rejects.toMatchObject({ code: 'forecast_reference_changed' });
        void staleDraft.catch(() => undefined);
        try {
          await Promise.race([
            parsedAgainstOldCatalog.promise,
            staleDraft.then(() => {
              throw new Error(
                'Draft staging completed before the final database transaction',
              );
            }),
          ]);
          const retiring = holdDictionaryCommit(
            'dictionary.entry_retired',
            () => dictionaries.retire(otherAdmin, 'tn_ved', published.id),
          );
          try {
            await retiring.entered;
            resumeStaging.resolve();
            await waitForReferenceReaders(1);
            // Neither immutable replay takes the mutable dictionary lock, even with a writer still open.
            await expect(
              service.stage(admin, retrySource, retryPrepared),
            ).resolves.toEqual(existingRetry);
            await expect(
              service.approvePreparation(
                admin,
                referenceRaceSource,
                referenceRequests,
              ),
            ).resolves.toEqual({ ...freshApproval, replayed: true });
          } finally {
            retiring.release();
          }
          await staleDraft;
          expect((await retiring.result).entry.retiredAt).not.toBeNull();
        } finally {
          resumeStaging.resolve();
          parser.mockRestore();
        }
        expect(await counts()).toEqual(beforeReferenceRace);
        expect(await approvals()).toBe(beforeRaceApprovals + 1);
        const retiredReview = await service.reviewPreparation(
          admin,
          referenceRaceSource,
          submission,
        );
        expect(retiredReview).toEqual(oldReview);
        await expect(
          service.stage(admin, referenceRaceSource, retiredReferenceSubmission),
        ).rejects.toMatchObject({ code: 'forecast_reference_changed' });
        expect(await counts()).toEqual(beforeReferenceRace);

        const staleSession = await runtime.connect();
        const lookupSql =
          'select * from forecast_intake_lookup($1,$2,$3,$4,$5,$6,$7::jsonb)';
        const lookupParams = [
          admin.id,
          admin.organizationId,
          retryApproval.approvalId,
          sha(retrySource),
          retrySource.length,
          2035,
          JSON.stringify(reviewedRetry.approvedAliases),
        ];
        try {
          await staleSession.query('begin isolation level read committed');
          const { rows } = await staleSession.query(lookupSql, lookupParams);
          expect(rows).toEqual([
            {
              version_id: existingRetry.versionId,
              source_sha256: existingRetry.sourceSha256,
              horizon_end_year: existingRetry.horizonEndYear,
              source_rows: existingRetry.sourceRows,
              draft_rows: existingRetry.draftRows,
              withheld_rows: existingRetry.withheldRows,
              issue_count: existingRetry.issueCount,
              imported_by: existingRetry.importedBy,
              preparation_approval_id: existingRetry.preparationApprovalId,
              replayed: true,
            },
          ]);
          await staleSession.query('commit');
          await staleSession.query('begin isolation level repeatable read');
          await expect(
            staleSession.query(lookupSql, lookupParams),
          ).rejects.toMatchObject({ code: '25000' });
          await staleSession.query('rollback');
          await staleSession.query('begin isolation level repeatable read');
          await expect(
            staleSession.query(
              'select * from forecast_preparation_reference($1,$2,$3,$4,$5::jsonb)',
              [
                admin.id,
                admin.organizationId,
                sha(referenceRaceSource),
                2035,
                JSON.stringify(approvedAliases),
              ],
            ),
          ).rejects.toMatchObject({ code: '25000' });
        } finally {
          await staleSession.query('rollback');
          staleSession.release();
        }
        // A retry misses the uncommitted receipt, then queues behind a legitimate retirement.
        // The checkpoint only pauses the real stage before INSERT; it does not write a receipt.
        expect(
          (await dictionaries.restore(otherAdmin, 'tn_ved', published.id)).entry
            .retiredAt,
        ).toBeNull();
        const overlapSource = await workbook('retry-overlap');
        const overlapApproval = await approve(admin, overlapSource);
        const overlapPrepared = {
          ...submission,
          preparationApprovalId: overlapApproval.approvalId,
        };
        const checkpoint = await owner.connect();
        const inflight: Promise<unknown>[] = [];
        const watch = <T>(task: Promise<T>) => {
          inflight.push(task);
          void task.catch(() => undefined);
          return task;
        };
        let gateInstalled = false;
        try {
          await checkpoint.query('select pg_advisory_lock(1713120013,47)');
          await owner.query(`
            create function public.forecast_source_insert_checkpoint_fixture() returns trigger language plpgsql as $body$
            begin perform pg_advisory_xact_lock(1713120013,47); return new; end $body$;
            create trigger forecast_source_insert_checkpoint_fixture before insert on forecast_intake_source
            for each row execute function public.forecast_source_insert_checkpoint_fixture()
          `);
          gateInstalled = true;
          const first = watch(
            service.stage(admin, overlapSource, overlapPrepared),
          );
          await waitForAdvisory(1713120013, 47, 'ExclusiveLock');
          const retirement = watch(
            dictionaries.retire(otherAdmin, 'tn_ved', published.id),
          );
          await waitForAdvisory(2146711107, 3, 'ExclusiveLock');
          const retry = watch(
            service.stage(admin, overlapSource, overlapPrepared),
          );
          await waitForReferenceReaders(1);
          await checkpoint.query('select pg_advisory_unlock(1713120013,47)');
          const [winner, change, replay] = await Promise.all([
            first,
            retirement,
            retry,
          ]);
          expect(change.entry.retiredAt).not.toBeNull();
          expect(winner).toMatchObject({
            draftRows: 1,
            withheldRows: 0,
            replayed: false,
          });
          expect(replay).toEqual({ ...winner, replayed: true });
        } finally {
          try {
            await checkpoint.query('select pg_advisory_unlock(1713120013,47)');
          } finally {
            checkpoint.release();
          }
          await Promise.allSettled(inflight);
          if (gateInstalled)
            await owner.query(`
            drop trigger forecast_source_insert_checkpoint_fixture on forecast_intake_source;
            drop function public.forecast_source_insert_checkpoint_fixture()
          `);
        }
        expect(await counts()).toEqual({
          ...beforeReferenceRace,
          versions: beforeReferenceRace.versions + 1,
          lines: beforeReferenceRace.lines + 1,
          sources: beforeReferenceRace.sources + 1,
          audit: beforeReferenceRace.audit + 1,
        });
        writeNativeArtifact(
          'forecast-preparation-no-reset.json',
          JSON.stringify(
            {
              migrationCountBefore: upgraded.length,
              migrationCountAfter: preparedJournal.length,
              migrationPrefixPreserved: true,
              migrationSha256: preparedJournal[47]!.hash,
              historical0046ReceiptsPreserved: true,
              requiredExplicitActorBoundApproval: true,
              immutableApprovalAndAudit: true,
              noDraftOnChangedBytesHorizonAliasesOrLabel: true,
              ndaPreserved: true,
              noRuntimeTablePrivileges: true,
              concurrentWinners: 1,
              concurrentReplays: 1,
              rejectedMalformedDrafts: 2,
              sourceSha256: winner.sourceSha256,
              sourceRows: 6,
              draftRows: 2,
              withheldRows: 4,
              issues: 5,
              explicitAliasesAndOfficialTnVedSnapshot: true,
              exactDecimalAndLeadingZeros: true,
              referencePublicationAndRetirementWaitedForCommittedTnVedMembership: true,
              immutableReceiptsReplayWhileDictionaryWriterOpen: true,
              nativeReferenceRejectsStaleIsolation: true,
              directReceiptLookupRequiresReadCommitted: true,
              matchingReceiptSurvivesOverlapWithCatalogRetirement: true,
              missingReceiptPreservesReferenceConflict: true,
              noFpal: true,
              published: false,
              atomicAuditFailureRollbackAndRetry: true,
              volume: {
                rows: volumeRows,
                sourceBytes: volumeSource.length,
                concurrentSameAdminStageElapsedMs: volumeElapsedMs,
              },
            },
            null,
            2,
          ) + '\n',
        );
      } finally {
        await runtime?.end();
        if (createdRole)
          await owner.query(`drop owned by ${roleName}; drop role ${roleName}`);
        await owner.end();
      }
    }, 120000);
  },
);
