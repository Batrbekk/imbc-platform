import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import { stageForecastWorkbook } from '../src/modules/forecast/forecast-workbook.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import {
  absentLegacyFixtureProcesses,
  MissingLegacyFixtureStorage,
} from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { writeNativeArtifact } from './support/native-artifacts.js';

const folder = fileURLToPath(new URL('../drizzle/', import.meta.url));
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'Release 2 forecast foundation on a nonempty previous schema',
  () => {
    it('keeps legacy forecasts and staged evidence private, with exact decimal storage and no automatic publication', async () => {
      const pool = openTestPool();
      const role = 'fixture_forecast_' + randomUUID().replaceAll('-', '');
      let roleCreated = false;
      try {
        await resetDatabase(pool);
        await applyMigrations(pool, folder, undefined, {
          untilTag: '0032_file_cutover_prepare',
        });
        const drain = absentLegacyFixtureProcesses(pool);
        await retireLegacyFileQueues(pool, 'pgboss_auth_test', drain);
        await reconcileLegacyFileStorage(
          pool,
          new MissingLegacyFixtureStorage(),
          {
            filesBucket: 'forecast-fixture-files',
            legacyBucket: 'forecast-fixture-legacy',
            drain,
          },
        );
        await applyMigrations(pool, folder, undefined, {
          untilTag: '0043_file_publication_pending',
        });
        const staff = (
          await pool.query<{ id: string }>(
            `insert into user_accounts(organization_id,email,role,state)
         select id,'owner@forecast.local','administrator','active' from organizations where type='imbc' returning id`,
          )
        ).rows[0]!.id;
        const legacy = (
          await pool.query<{ id: string }>(
            `insert into forecast_versions(row_count,is_published,published_at,imported_by)
         values(1,true,'2020-01-01 00:00:00+00',$1) returning id`,
            [staff],
          )
        ).rows[0]!.id;
        await pool.query(
          `insert into forecast_lines(version_id,tnved,commodity_group,commodity_type,description,unit,total_quantity)
         values($1,'08481','A','Legacy synthetic classification','Legacy synthetic description','Legacy unit',7.123)`,
          [legacy],
        );
        const legacyFacts = async () => ({
          versions: (
            await pool.query('select * from forecast_versions order by id')
          ).rows,
          lines: (await pool.query('select * from forecast_lines order by id'))
            .rows,
        });
        const journal = async () =>
          (
            await pool.query(
              'select hash,created_at from drizzle.__drizzle_migrations order by id',
            )
          ).rows;
        const oldJournal = await journal(),
          oldFacts = await legacyFacts();
        expect(oldJournal).toHaveLength(44);
        await applyMigrations(pool, folder, undefined, {
          untilTag: '0044_forecast_foundation',
        });
        const joined = await journal();
        expect(joined).toHaveLength(45);
        expect(joined.slice(0, oldJournal.length)).toEqual(oldJournal);
        const expected = JSON.parse(
          await readFile(
            new URL('../drizzle/meta/_journal.json', import.meta.url),
            'utf8',
          ),
        ) as {
          entries: { tag: string; when: number }[];
        };
        expect(joined).toEqual(
          await Promise.all(
            expected.entries.slice(0, joined.length).map(async (entry) => ({
              hash: createHash('sha256')
                .update(
                  await readFile(
                    new URL(`../drizzle/${entry.tag}.sql`, import.meta.url),
                  ),
                )
                .digest('hex'),
              created_at: String(entry.when),
            })),
          ),
        );
        await applyMigrations(pool, folder, undefined, {
          untilTag: '0044_forecast_foundation',
        });
        expect(await journal()).toEqual(joined);
        expect(await legacyFacts()).toEqual(oldFacts);
        expect(
          (await pool.query('select count(*)::int n from forecast_version'))
            .rows[0].n,
        ).toBe(0);
        expect(
          (
            await pool.query(
              'select count(*)::int n from forecast_classification',
            )
          ).rows[0].n,
        ).toBe(0);
        await pool.query(`create role ${pg.escapeIdentifier(role)} nologin`);
        roleCreated = true;
        await applyAppRoleGrants(pool, role);
        const access = (
          await pool.query<{ table_name: string; available: boolean }>(
            `select t table_name, has_table_privilege($1,'public.'||t,'SELECT,INSERT,UPDATE,DELETE') available
         from unnest(array['forecast_version','forecast_import_issue','forecast_line','forecast_classification']) t`,
            [role],
          )
        ).rows;
        expect(access).toHaveLength(4);
        expect(access.every((a) => !a.available)).toBe(true);

        const entry = async (
          kind: string,
          code: string,
          parent: string | null = null,
        ) =>
          (
            await pool.query<{ id: string }>(
              `insert into dictionary_entry(dictionary_id,code,parent_entry_id)
         select id,$2,$3 from dictionary where code=$1 returning id`,
              [kind, code, parent],
            )
          ).rows[0]!.id;
        const commodity = await entry('forecast_commodity', 'synthetic-valves');
        const subcommodity = await entry(
          'forecast_subcommodity',
          'synthetic-valve-fittings',
          commodity,
        );
        const unit = await entry('unit', 'synthetic-unit');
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
          'Total Estimated until 2035',
        ]);
        const exact = '7.123456789012345678901';
        sheet.addRow([
          null,
          null,
          null,
          '08481',
          'Excluded source marker',
          'Valves',
          'Valve fitting',
          'Approved fixture description',
          'Units',
          exact,
        ]);
        sheet.addRow([
          null,
          null,
          null,
          '08481',
          'Excluded source marker',
          'Valves',
          'Valve fitting',
          'Approved fixture description',
          'Units',
          '-0.2345',
        ]);
        const staged = await stageForecastWorkbook(
          Buffer.from(await workbook.xlsx.writeBuffer()),
          2035,
          {
            commodities: [{ source: 'Valves', dictionaryEntryId: commodity }],
            subcommodities: [
              {
                source: 'Valve fitting',
                parentCommodityId: commodity,
                dictionaryEntryId: subcommodity,
              },
            ],
            units: [{ source: 'Units', dictionaryEntryId: unit }],
            kpved: [],
            tnVedCodes: ['0848199999'],
          },
        );
        expect(staged.withheldRows).toEqual([3]);
        expect(staged.acceptedLines).toHaveLength(1);
        expect(staged.issues).toHaveLength(1);
        const version = (
          await pool.query<{ id: string }>(
            'insert into forecast_version(horizon_end_year,imported_by) values($1,$2) returning id',
            [staged.horizonEndYear, staff],
          )
        ).rows[0]!.id;
        for (const line of staged.acceptedLines)
          await pool.query(
            `insert into forecast_line(forecast_version_id,row_number,source_id,kpved_code,kpved_name,kpved_entry_id,tn_ved_code,
         commodity_id,subcommodity_id,description,unit_id,total_quantity) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [
              version,
              line.rowNumber,
              line.sourceId,
              line.kpvedCode,
              line.kpvedName,
              line.kpvedEntryId,
              line.tnVedCode,
              line.commodityId,
              line.subcommodityId,
              line.description,
              line.unitId,
              line.totalQuantity,
            ],
          );
        for (const issue of staged.issues)
          await pool.query(
            'insert into forecast_import_issue(forecast_version_id,row_number,field,problem,source_values) values($1,$2,$3,$4,$5)',
            [
              version,
              issue.rowNumber,
              issue.field,
              issue.problem,
              issue.sourceValues,
            ],
          );
        expect(
          (
            await pool.query(
              'select horizon_end_year,is_current,published_at from forecast_version',
            )
          ).rows,
        ).toEqual([
          { horizon_end_year: 2035, is_current: false, published_at: null },
        ]);
        expect(
          (
            await pool.query(
              'select tn_ved_code,kpved_code,total_quantity::text from forecast_line',
            )
          ).rows,
        ).toEqual([
          { tn_ved_code: '08481', kpved_code: null, total_quantity: exact },
        ]);
        expect(
          (
            await pool.query(
              'select row_number,field,problem,source_values,resolved_at from forecast_import_issue',
            )
          ).rows,
        ).toEqual([
          {
            row_number: 3,
            field: 'total_quantity',
            problem: 'negative_quantity',
            source_values: {
              total_quantity: {
                kind: 'text',
                value: '-0.2345',
                canonicalLine: {
                  version: 1,
                  line: {
                    sourceId: null,
                    kpvedCode: null,
                    kpvedName: null,
                    kpvedEntryId: null,
                    tnVedCode: '08481',
                    commodityId: commodity,
                    subcommodityId: subcommodity,
                    description: 'Approved fixture description',
                    unitId: unit,
                    totalQuantity: '-0.2345',
                  },
                },
              },
            },
            resolved_at: null,
          },
        ]);
        expect(
          (
            await pool.query(
              'select count(*)::int n from forecast_classification',
            )
          ).rows[0].n,
        ).toBe(0);
        const newCommodity = await entry(
          'forecast_commodity',
          'another-synthetic-commodity',
        );
        const unreferenced = await entry(
          'forecast_subcommodity',
          'unreferenced-synthetic-subcommodity',
          commodity,
        );
        // An administrator may reorganize unused taxonomy entries, but published/staged facts retain their parent.
        expect(
          (
            await pool.query(
              'update dictionary_entry set parent_entry_id=$1 where id=$2',
              [newCommodity, unreferenced],
            )
          ).rowCount,
        ).toBe(1);
        await expect(
          pool.query(
            'update dictionary_entry set parent_entry_id=$1 where id=$2',
            [newCommodity, subcommodity],
          ),
        ).rejects.toMatchObject({
          code: '23503',
          constraint: 'forecast_line_subcommodity_parent_fk',
        });
        expect(
          (
            await pool.query(
              'select parent_entry_id from dictionary_entry where id=$1',
              [subcommodity],
            )
          ).rows,
        ).toEqual([{ parent_entry_id: commodity }]);
        const group =
          (
            await pool.query<{ id: string }>(
              "select e.id from dictionary_entry e join dictionary d on d.id=e.dictionary_id where d.code='commodity_group' and e.code='A'",
            )
          ).rows[0]?.id ?? (await entry('commodity_group', 'A'));
        const approvedType = await entry(
          'commodity_type',
          'synthetic-approved-type',
          group,
        );
        await pool.query(
          'insert into forecast_classification(subcommodity_id,commodity_type_id,approved_by) values($1,$2,$3)',
          [subcommodity, approvedType, staff],
        );
        expect(
          (
            await pool.query(
              'select subcommodity_id,commodity_type_id,approved_by from forecast_classification',
            )
          ).rows,
        ).toEqual([
          {
            subcommodity_id: subcommodity,
            commodity_type_id: approvedType,
            approved_by: staff,
          },
        ]);
        writeNativeArtifact(
          'forecast-staging-migration.json',
          JSON.stringify(
            {
              before: oldJournal.length,
              after: joined.length,
              journalReplayExact: true,
              legacyVersions: oldFacts.versions.length,
              legacyLines: oldFacts.lines.length,
              newPublishedVersions: 0,
              runtimeAccessibleTables: 0,
              stagedRows: staged.sourceRows,
              draftLines: staged.acceptedLines.length,
              unresolvedRows: staged.withheldRows.length,
              exactNumericRetained: true,
              horizonEndYear: staged.horizonEndYear,
              inferredCrosswalks: 0,
              explicitCrosswalks: 1,
              retainedReferencedParent: true,
              unusedReparentAllowed: true,
            },
            null,
            2,
          ) + '\n',
        );
      } finally {
        if (roleCreated)
          await pool.query(
            `drop owned by ${pg.escapeIdentifier(role)};drop role ${pg.escapeIdentifier(role)}`,
          );
        await pool.end();
      }
    }, 90000);
  },
);
