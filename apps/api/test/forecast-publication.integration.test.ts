import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { DictionariesService } from '../src/modules/dictionaries/dictionaries.service.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import {
  ForecastIntakeService,
  forecastPreparationStatement,
} from '../src/modules/forecast/forecast-intake.service.js';
import {
  ForecastPublicationService,
  forecastPublicationStatement,
  forecastResolutionStatement,
} from '../src/modules/forecast/forecast-publication.service.js';
import { stageForecastWorkbook } from '../src/modules/forecast/forecast-workbook.js';
import {
  absentLegacyFixtureProcesses,
  MissingLegacyFixtureStorage,
} from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { writeNativeArtifact } from './support/native-artifacts.js';

const folder = fileURLToPath(new URL('../drizzle', import.meta.url));
const hash = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
const excludedFp = 'Synthetic FPAL outside the contract';
const exactNegative = '-0.1234567890123456789';
const originalNegativeCell = `\t ${exactNegative}\u00a0`;
const exactPositive = '1.234567890123456789';
const volumeRows = 77_171;

async function fixtureBook(
  marker: string,
  horizon: number,
  variant: 'normal' | 'mixed' | 'no-eligible' | 'volume' = 'normal',
) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('consolidated');
  sheet.addRow([
    'id',
    'KPVED_code',
    'KPVED_name',
    'TNVED_code',
    'FPAL Code',
    'Commodity name',
    'sub_commodity_name',
    'Full Description',
    'Unit of Measure',
    `Total Estimated until ${horizon}`,
  ]);
  function add(
    row: number,
    description: string | null,
    unit: string,
    quantity: string | number | null,
  ) {
    sheet.addRow([
      `source-${marker}-${row}`,
      null,
      null,
      '08481',
      excludedFp,
      'Valves',
      'Fittings',
      description,
      unit,
      quantity,
    ]);
  }
  add(
    2,
    'Synthetic standard fitting',
    'Each',
    variant === 'no-eligible' ? null : exactPositive,
  );
  if (variant === 'mixed') {
    add(3, 'Synthetic adjustment fitting', 'Each', originalNegativeCell);
    add(4, 'Synthetic packing fitting', 'Unknown unit', '7.50');
    add(5, null, 'Kilogram', originalNegativeCell);
    add(6, 'Synthetic unknown quantity', 'Each', null);
    add(7, 'Synthetic measured zero', 'Each', 0);
  }
  if (variant === 'volume') {
    for (let row = 3; row <= volumeRows + 1; row++)
      add(row, 'Synthetic standard fitting', 'Each', exactPositive);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'Forecast edition on owned PostgreSQL',
  () => {
    it('resolves only reviewed rows, then seals an exact edition and keeps the previous one across publication', async () => {
      const owner = openTestPool();
      const role = 'forecast_publication_' + randomUUID().replaceAll('-', '');
      const roleName = pg.escapeIdentifier(role);
      let roleCreated = false;
      let runtime: pg.Pool | undefined;
      try {
        await resetDatabase(owner);
        const apply = (tag: string) =>
          applyMigrations(owner, folder, undefined, { untilTag: tag });
        await apply('0032_file_cutover_prepare');
        const drain = absentLegacyFixtureProcesses(owner);
        await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
        await reconcileLegacyFileStorage(
          owner,
          new MissingLegacyFixtureStorage(),
          {
            filesBucket: 'edition-fixture-files',
            legacyBucket: 'edition-fixture-legacy',
            drain,
          },
        );
        await apply('0046_forecast_intake');
        const [imbc] = (
          await owner.query<{ id: string }>(
            "select id from organizations where type='imbc'",
          )
        ).rows;
        const actor = async (
          role: 'administrator' | 'director',
          name: string,
        ): Promise<AuthUser> => {
          const email = name + '@forecast-edition.local';
          const [row] = (
            await owner.query<{ id: string }>(
              "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
              [imbc!.id, role, email],
            )
          ).rows;
          return {
            id: row!.id,
            organizationId: imbc!.id,
            organizationType: 'imbc',
            email,
            role,
            locale: 'en',
            fullName: null,
          };
        };
        const [admin, peer, director] = await Promise.all([
          actor('administrator', 'owner'),
          actor('administrator', 'peer'),
          actor('director', 'director'),
        ]);
        async function dictionary(
          dict: string,
          code: string,
          parent: string | null = null,
        ) {
          const [row] = (
            await owner.query<{ id: string }>(
              'insert into dictionary_entry(dictionary_id,code,parent_entry_id) select id,$2,$3 from dictionary where code=$1 returning id',
              [dict, code, parent],
            )
          ).rows;
          return row!.id;
        }
        const commodityId = await dictionary(
          'forecast_commodity',
          'edition-fixture-valves',
        );
        const subcommodityId = await dictionary(
          'forecast_subcommodity',
          'edition-fixture-fitting',
          commodityId,
        );
        const unitId = await dictionary('unit', 'edition-fixture-each');
        const approvedAltUnitId = await dictionary(
          'unit',
          'edition-fixture-kilogram',
        );
        const unapprovedUnitId = await dictionary(
          'unit',
          'edition-fixture-unapproved',
        );
        await owner.query(
          "insert into dictionary_entry_translation(dictionary_entry_id,language,name) values ($1,'en','Fixture unit')",
          [unitId],
        );
        await owner.query(
          "insert into dictionary_entry(dictionary_id,code) select id,'0848199999' from dictionary where code='tn_ved' on conflict do nothing",
        );
        const officialCodes = (
          await owner.query<{ code: string }>(`
        select e.code from dictionary_entry e join dictionary d on d.id=e.dictionary_id
         where d.code='tn_ved' and e.retired_at is null and e.code ~ '^[0-9]{1,10}$' order by e.code collate "C"`)
        ).rows.map(({ code }) => code);
        const approvedAliases = {
          commodities: [{ source: 'Valves', dictionaryEntryId: commodityId }],
          subcommodities: [
            {
              source: 'Fittings',
              dictionaryEntryId: subcommodityId,
              parentCommodityId: commodityId,
            },
          ],
          units: [
            { source: 'Each', dictionaryEntryId: unitId },
            { source: 'Kilogram', dictionaryEntryId: approvedAltUnitId },
          ],
          kpved: [],
        };
        await owner.query(`create role ${roleName} nologin`);
        roleCreated = true;
        await applyAppRoleGrants(owner, role);
        runtime = new pg.Pool({
          connectionString: process.env.TEST_DATABASE_URL,
          options: `-c role=${role}`,
          max: 6,
        });
        const legacyBook = await fixtureBook('legacy', 2031);
        const legacy = await stageForecastWorkbook(legacyBook, 2031, {
          ...approvedAliases,
          tnVedCodes: officialCodes,
        });
        const legacyId = (
          await runtime.query<{ version_id: string }>(
            `
        select * from forecast_intake_stage($1,$2,$3,$4,2031,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,null)
      `,
            [
              admin.id,
              admin.organizationId,
              hash(legacyBook),
              legacyBook.length,
              JSON.stringify(approvedAliases),
              JSON.stringify(officialCodes),
              JSON.stringify(legacy.acceptedLines),
              JSON.stringify(legacy.issues),
            ],
          )
        ).rows[0]!.version_id;
        await apply('0047_forecast_preparation');
        await applyAppRoleGrants(owner, role);
        const db = drizzle(runtime, { schema, casing: 'snake_case' });
        const audit = new AuditService(db);
        const intake = new ForecastIntakeService(runtime, audit);
        const editions = new ForecastPublicationService(runtime, audit);
        const dictionaryService = new DictionariesService(db, runtime, audit);
        const stage = async (
          marker: string,
          horizonEndYear: number,
          variant?: 'normal' | 'mixed' | 'no-eligible' | 'volume',
        ) => {
          const book = await fixtureBook(marker, horizonEndYear, variant);
          const input = { horizonEndYear, approvedAliases };
          const reviewed = await intake.reviewPreparation(admin, book, input);
          const approval = await intake.approvePreparation(admin, book, {
            ...input,
            reviewedSourceSha256: reviewed.sourceSha256,
            reviewedReferenceSha256: reviewed.referenceSha256,
            statement: forecastPreparationStatement,
          });
          return intake.stage(admin, book, {
            ...input,
            preparationApprovalId: approval.approvalId,
          });
        };
        const first = await stage('first', 2031, 'mixed');
        expect(first).toMatchObject({
          sourceRows: 6,
          draftRows: 2,
          withheldRows: 4,
        });
        // Reproduce a genuine 0047 preparation and intake receipt written before the immutable
        // canonical provenance existed. Keep the original source issue, bytes, and approval.
        const historicalBook = await fixtureBook('unbound', 2031, 'mixed');
        const historicalInput = { horizonEndYear: 2031, approvedAliases };
        const historicalReview = await intake.reviewPreparation(
          admin,
          historicalBook,
          historicalInput,
        );
        const historicalApproval = await intake.approvePreparation(
          admin,
          historicalBook,
          {
            ...historicalInput,
            reviewedSourceSha256: historicalReview.sourceSha256,
            reviewedReferenceSha256: historicalReview.referenceSha256,
            statement: forecastPreparationStatement,
          },
        );
        const historicalParsed = await stageForecastWorkbook(
          historicalBook,
          2031,
          { ...historicalReview.approvedAliases, tnVedCodes: officialCodes },
        );
        const historicalIssues = historicalParsed.issues.map((issue) => {
          const quantity = issue.sourceValues.total_quantity;
          if (!quantity?.canonicalLine) return issue;
          return {
            ...issue,
            sourceValues: {
              total_quantity: { kind: quantity.kind, value: quantity.value },
            },
          };
        });
        const historical = (
          await runtime.query<{ version_id: string }>(
            `select * from public.forecast_intake_stage(
              $1,$2,$3,$4,$5,2031,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,null)`,
            [
              admin.id,
              admin.organizationId,
              historicalApproval.approvalId,
              historicalParsed.source.sha256,
              historicalParsed.source.byteLength,
              JSON.stringify(historicalReview.approvedAliases),
              JSON.stringify(officialCodes),
              JSON.stringify(historicalParsed.acceptedLines),
              JSON.stringify(historicalIssues),
            ],
          )
        ).rows[0]!.version_id;

        type Migration = { hash: string; created_at: string };
        const journal = async () =>
          (
            await owner.query<Migration>(
              'select hash,created_at from drizzle.__drizzle_migrations order by id',
            )
          ).rows;
        const before = await journal();
        expect(before).toHaveLength(48);
        await apply('0048_forecast_publication');
        const after = await journal();
        expect(after).toHaveLength(49);
        expect(after.slice(0, 48)).toEqual(before);
        expect(after[48]!.hash).toBe(
          hash(await readFile(folder + '/0048_forecast_publication.sql')),
        );
        await apply('0048_forecast_publication');
        expect(await journal()).toEqual(after);
        await applyAppRoleGrants(owner, role);

        const runtimePrivileges = await runtime.query<{ allowed: boolean }>(`
        select has_table_privilege(current_user, 'public.'||t, 'SELECT,INSERT,UPDATE,DELETE') allowed
         from unnest(array['forecast_edition_lines','forecast_publication','forecast_row_resolution','forecast_line','forecast_import_issue']) t`);
        expect(runtimePrivileges.rows).toEqual(
          Array.from({ length: 5 }, () => ({ allowed: false })),
        );
        await expect(
          editions.preview(director, first.versionId),
        ).rejects.toMatchObject({ code: 'forbidden' });
        await expect(editions.preview(admin, legacyId)).rejects.toMatchObject({
          code: 'forecast_legacy_preparation_required',
        });
        const unreviewed = await editions.preview(admin, first.versionId);
        expect(unreviewed).toMatchObject({
          expectedCurrentVersionId: null,
          eligibleRows: 2,
          unresolvedRows: 4,
          excludedRows: 4,
          horizonEndYear: 2031,
        });
        expect(
          (
            await editions.reviewRows(admin, first.versionId, {
              kind: 'issues',
              afterRow: 3,
              size: 2,
            })
          ).rows,
        ).toMatchObject([
          { rowNumber: 4, decision: null },
          { rowNumber: 5, decision: null },
        ]);
        const projection = async (id: string) =>
          (
            await owner.query(
              `
        select *,total_quantity::text as total_quantity from forecast_edition_lines where version_id=$1 order by description`,
              [id],
            )
          ).rows;
        expect(await projection(first.versionId)).toEqual([]);

        const publicationInput = (
          p: Awaited<ReturnType<typeof editions.preview>>,
        ) => ({
          operationKey: randomUUID(),
          expectedCurrentVersionId: p.expectedCurrentVersionId,
          reviewedScopeSha256: p.scopeSha256,
          statement: forecastPublicationStatement,
        });
        const row = (
          n: number,
          description: string,
          totalQuantity: string,
        ) => ({
          sourceId: `source-first-${n}`,
          kpvedCode: null,
          kpvedName: null,
          kpvedEntryId: null,
          tnVedCode: '08481',
          commodityId,
          subcommodityId,
          description,
          unitId,
          totalQuantity,
        });
        const choice = (rowNumber: number, kind: string, reason: string) => ({
          rowNumber,
          kind,
          reason,
          operationKey: randomUUID(),
          statement: forecastResolutionStatement,
        });
        const negative = {
          ...choice(
            3,
            'accept_negative',
            'The source records this as a demand adjustment.',
          ),
          line: row(3, 'Synthetic adjustment fitting', exactNegative),
        };
        await expect(
          editions.decideRow(admin, first.versionId, {
            ...negative,
            line: { ...negative.line, totalQuantity: '-1' },
          }),
        ).rejects.toMatchObject({ code: 'forecast_resolution_invalid' });
        await expect(
          editions.decideRow(admin, first.versionId, {
            ...negative,
            line: { ...negative.line, unitId: approvedAltUnitId },
          }),
        ).rejects.toMatchObject({ code: 'forecast_resolution_invalid' });
        await expect(
          editions.decideRow(admin, first.versionId, {
            ...negative,
            line: { ...negative.line, description: 'Different fitting' },
          }),
        ).rejects.toMatchObject({ code: 'forecast_resolution_invalid' });
        const mixedNegativeLine = {
          ...row(5, 'Newly supplied description', exactNegative),
          unitId: approvedAltUnitId,
        };
        for (const kind of ['accept_negative', 'correct']) {
          await expect(
            editions.decideRow(admin, first.versionId, {
              ...choice(
                5,
                kind,
                'The row still has its original signed amount.',
              ),
              line: mixedNegativeLine,
            }),
          ).rejects.toMatchObject({ code: 'forecast_resolution_invalid' });
        }
        await expect(
          editions.decideRow(admin, historical, {
            ...negative,
            operationKey: randomUUID(),
            line: { ...negative.line, sourceId: 'source-unbound-3' },
          }),
        ).rejects.toMatchObject({ code: 'forecast_resolution_invalid' });
        const [oldNegative] = (
          await editions.reviewRows(admin, historical, { kind: 'issues' })
        ).rows;
        expect(oldNegative).toMatchObject({ rowNumber: 3, decision: null });
        expect(
          oldNegative &&
            'issues' in oldNegative &&
            oldNegative.issues[0]?.sourceValues,
        ).toEqual({
          total_quantity: { kind: 'text', value: originalNegativeCell },
        });
        expect(await projection(historical)).toEqual([]);

        const accepted = await editions.decideRow(
          admin,
          first.versionId,
          negative,
        );
        expect(accepted).toMatchObject({
          rowNumber: 3,
          kind: 'accept_negative',
          replayed: false,
        });
        expect(
          await editions.decideRow(admin, first.versionId, negative),
        ).toEqual({ ...accepted, replayed: true });
        const correction = {
          ...choice(
            4,
            'correct',
            'The prepared source supports the approved unit Each.',
          ),
          line: row(4, 'Synthetic packing fitting', '7.50'),
        };
        await expect(
          editions.decideRow(admin, first.versionId, {
            ...correction,
            line: { ...correction.line, unitId: unapprovedUnitId },
          }),
        ).rejects.toMatchObject({ code: 'forecast_resolution_invalid' });
        await editions.decideRow(peer, first.versionId, correction);
        await editions.decideRow(
          admin,
          first.versionId,
          choice(6, 'withhold', 'No quantity can be verified.'),
        );
        const reviewedRows = (
          await editions.reviewRows(peer, first.versionId, { kind: 'issues' })
        ).rows;
        expect(reviewedRows).toMatchObject([
          {
            rowNumber: 3,
            decision: 'accept_negative',
            issues: [
              {
                resolvedAt: expect.any(String),
                sourceValues: {
                  total_quantity: {
                    value: originalNegativeCell,
                    canonicalLine: { version: 1, line: negative.line },
                  },
                },
              },
            ],
          },
          { rowNumber: 4, decision: 'correct' },
          { rowNumber: 5, decision: null },
          { rowNumber: 6, decision: 'withhold' },
        ]);
        const mixedNegative = reviewedRows.find((item) => item.rowNumber === 5);
        expect(
          mixedNegative &&
            'issues' in mixedNegative &&
            mixedNegative.issues.find(
              (issue) => issue.problem === 'negative_quantity',
            )?.sourceValues,
        ).toEqual({
          total_quantity: { kind: 'text', value: originalNegativeCell },
        });
        await expect(
          editions.publish(
            admin,
            first.versionId,
            publicationInput(unreviewed),
          ),
        ).rejects.toMatchObject({ code: 'forecast_edition_changed' });
        const preview = await editions.preview(admin, first.versionId);
        expect(preview).toMatchObject({
          eligibleRows: 4,
          correctedRows: 2,
          withheldRows: 1,
          unresolvedRows: 1,
          excludedRows: 2,
          classificationLabels: { [unitId]: { names: { en: 'Fixture unit' } } },
        });
        // Existing prepared content keeps the approved labels, even if the live dictionary changes.
        await dictionaryService.update(peer, 'unit', unitId, {
          names: { en: 'Later unit', kk: 'Жаңа бірлік', ru: 'Новая единица' },
          sortOrder: 0,
          parentCode: null,
        });
        expect(await editions.preview(admin, first.versionId)).toEqual(preview);
        const publishFirst = publicationInput(preview);
        const published = await editions.publish(
          admin,
          first.versionId,
          publishFirst,
        );
        expect(published).toMatchObject({
          previousVersionId: null,
          eligibleRows: 4,
          publishedBy: admin.id,
          replayed: false,
        });
        const rows = await projection(first.versionId);
        expect(rows.map((x) => [x.description, x.total_quantity])).toEqual([
          ['Synthetic adjustment fitting', exactNegative],
          ['Synthetic measured zero', '0'],
          ['Synthetic packing fitting', '7.50'],
          ['Synthetic standard fitting', exactPositive],
        ]);
        expect(
          rows.every(
            (x) => x.is_current && x.unit_labels.names.en === 'Fixture unit',
          ),
        ).toBe(true);
        expect(Object.keys(rows[0]!).sort()).toEqual(
          [
            'commodity_id',
            'commodity_labels',
            'description',
            'horizon_end_year',
            'is_current',
            'kpved_code',
            'kpved_name',
            'line_id',
            'subcommodity_id',
            'subcommodity_labels',
            'tn_ved_code',
            'total_quantity',
            'unit_id',
            'unit_labels',
            'version_id',
          ].sort(),
        );
        expect(JSON.stringify(rows)).not.toContain('source-first');
        expect(JSON.stringify(rows)).not.toContain(excludedFp);
        expect(JSON.stringify(rows)).not.toContain(
          'No quantity can be verified.',
        );
        await expect(
          editions.decideRow(
            admin,
            first.versionId,
            choice(5, 'withhold', 'Not available.'),
          ),
        ).rejects.toMatchObject({ code: 'forecast_draft_unavailable' });

        const empty = await stage('empty', 2035, 'no-eligible');
        await expect(
          editions.publish(
            admin,
            empty.versionId,
            publicationInput(await editions.preview(admin, empty.versionId)),
          ),
        ).rejects.toMatchObject({ code: 'forecast_edition_not_publishable' });
        const second = await stage('second', 2035);
        const third = await stage('third', 2036);
        const nextCandidates = await Promise.all(
          [second, third].map(async (candidate) => ({
            versionId: candidate.versionId,
            inputs: publicationInput(
              await editions.preview(admin, candidate.versionId),
            ),
          })),
        );
        const results = await Promise.allSettled(
          nextCandidates.map((c) =>
            editions.publish(admin, c.versionId, c.inputs),
          ),
        );
        const won = results.find((r) => r.status === 'fulfilled');
        const lost = results.find((r) => r.status === 'rejected');
        expect(won?.value).toMatchObject({
          previousVersionId: first.versionId,
          eligibleRows: 1,
          replayed: false,
        });
        expect(lost?.reason).toMatchObject({
          code: 'forecast_edition_changed',
        });
        expect(
          await editions.publish(admin, first.versionId, publishFirst),
        ).toEqual({ ...published, replayed: true });
        expect(await projection(first.versionId)).toEqual(
          rows.map((x) => ({ ...x, is_current: false })),
        );
        expect(
          (
            await owner.query(
              'select id from forecast_version where is_current',
            )
          ).rows,
        ).toEqual([{ id: won!.value.versionId }]);
        expect(
          (
            await owner.query(`
        select action,count(*)::int as n from audit_entries
         where action in ('forecast.row_resolved','forecast.row_withheld','forecast.published') group by action order by action`)
          ).rows,
        ).toEqual([
          { action: 'forecast.published', n: 2 },
          { action: 'forecast.row_resolved', n: 2 },
          { action: 'forecast.row_withheld', n: 1 },
        ]);
        await expect(
          owner.query(
            'update forecast_line set description=description where forecast_version_id=$1',
            [first.versionId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          owner.query(
            'update forecast_publication set scope=scope where version_id=$1',
            [first.versionId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        const volumeStarted = performance.now();
        const large = await stage('volume', 2037, 'volume');
        const largePreview = await editions.preview(admin, large.versionId);
        expect(largePreview).toMatchObject({
          sourceRows: volumeRows,
          eligibleRows: volumeRows,
          excludedRows: 0,
        });
        const largePublished = await editions.publish(
          admin,
          large.versionId,
          publicationInput(largePreview),
        );
        const volumeMilliseconds = Math.round(
          performance.now() - volumeStarted,
        );
        expect(largePublished).toMatchObject({
          eligibleRows: volumeRows,
          previousVersionId: won!.value.versionId,
        });
        expect(
          (
            await owner.query(
              `
          select count(*)::int n, max(total_quantity)::text exact from forecast_edition_lines where version_id=$1 and is_current
        `,
              [large.versionId],
            )
          ).rows,
        ).toEqual([{ n: volumeRows, exact: exactPositive }]);
        writeNativeArtifact(
          'forecast-edition-no-reset.json',
          JSON.stringify(
            {
              prefix: before.length,
              final: after.length,
              migrationSha256: after[48]!.hash,
              restoredExactJournal: true,
              preparedDraftKeptAcrossUpgrade: true,
              staleScopeRefused: true,
              originalNegativeAcceptedExactly: true,
              negativeAcceptanceRejectsChangedApprovedUnitOrDescription: true,
              unboundHistoricalNegativeRemainsWithheld: true,
              mixedNegativeAndMissingDescriptionRequiresRepreparation: true,
              correctionAndWithholdingAudited: true,
              manufacturerProjectionSealedAndUngrantableThisSlice: true,
              inheritedPreparedLabelsFrozen: true,
              archivePreserved: true,
              concurrentPublicationWinners: 1,
              volume: {
                rows: volumeRows,
                completedStagePreviewPublishMilliseconds: volumeMilliseconds,
              },
              rawWorkbookRetained: false,
            },
            null,
            2,
          ) + '\n',
        );
      } finally {
        await runtime?.end();
        if (roleCreated)
          await owner.query(`drop owned by ${roleName}; drop role ${roleName}`);
        await owner.end();
      }
    }, 120000);
  },
);
