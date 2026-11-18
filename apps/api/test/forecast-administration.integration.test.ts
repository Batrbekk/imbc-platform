import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  forecastAdminPreviewSchema,
  forecastAdminReviewRowsSchema,
  forecastEditionPublicationReceiptSchema,
  forecastIntakeApprovalReceiptSchema,
  forecastIntakeReviewSchema,
  forecastIntakeStageReceiptSchema,
  forecastPublicationStatement,
  forecastResolutionStatement,
  forecastRowDecisionReceiptSchema,
} from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import ExcelJS from 'exceljs';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import { ForecastAdministrationController } from '../src/modules/forecast/forecast-administration.controller.js';
import { ForecastIntakeController } from '../src/modules/forecast/forecast-intake.controller.js';
import {
  ForecastIntakeService,
  forecastPreparationStatement,
} from '../src/modules/forecast/forecast-intake.service.js';
import { ForecastPublicationService } from '../src/modules/forecast/forecast-publication.service.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { nativeContext } from './support/native-cohort.js';
import { writeNativeArtifact } from './support/native-artifacts.js';

const folder = fileURLToPath(new URL('../drizzle', import.meta.url));
const rawFpal = 'synthetic-fpal-never-expose';
const rawEligibleId = 'synthetic-eligible-source-id';

describe.skipIf(!process.env.TEST_DATABASE_URL)('Forecast administration mounted against restricted PostgreSQL', () => {
  it('uploads, stages and publishes a verified workbook under fresh administrator authority and exact review receipts', async () => {
    expect(nativeContext().mode).toBe('current');
    const owner = openTestPool();
    let runtime: pg.Pool | undefined;
    let http: HttpStand | undefined;
    const role = 'forecast_admin_http_' + randomUUID().replaceAll('-', '');
    let roleCreated = false;
    try {
      await resetDatabase(owner);
      await applyMigrations(owner, folder, undefined, { untilTag: '0032_file_cutover_prepare' });
      const drain = absentLegacyFixtureProcesses(owner);
      await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
      await reconcileLegacyFileStorage(owner, new MissingLegacyFixtureStorage(), {
        filesBucket: 'forecast-http-fixture-files',
        legacyBucket: 'forecast-http-fixture-legacy',
        drain,
      });
      await applyMigrations(owner, folder, undefined, { untilTag: '0048_forecast_publication' });
      const organizationId = (await owner.query<{ id: string }>("select id from organizations where type='imbc'"))
        .rows[0]!.id;
      async function actor(role: 'administrator' | 'director'): Promise<AuthUser> {
        const email = role + '@forecast-http.local';
        const id = (
          await owner.query<{ id: string }>(
            "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
            [organizationId, role, email],
          )
        ).rows[0]!.id;
        return { id, organizationId, organizationType: 'imbc', role, email, fullName: null, locale: 'en' };
      }
      const [admin, director] = await Promise.all([actor('administrator'), actor('director')]);
      async function dictionary(dict: string, code: string, parent: string | null = null) {
        return (
          await owner.query<{ id: string }>(
            'insert into dictionary_entry(dictionary_id,code,parent_entry_id) select id,$2,$3 from dictionary where code=$1 returning id',
            [dict, code, parent],
          )
        ).rows[0]!.id;
      }
      const commodityId = await dictionary('forecast_commodity', 'admin-http-valves');
      const subcommodityId = await dictionary('forecast_subcommodity', 'admin-http-fittings', commodityId);
      const unitId = await dictionary('unit', 'admin-http-each');
      await owner.query(
        "insert into dictionary_entry(dictionary_id,code) select id,'0848199999' from dictionary where code='tn_ved' on conflict do nothing",
      );
      const approvedAliases = {
        commodities: [{ source: 'Valves', dictionaryEntryId: commodityId }],
        subcommodities: [{ source: 'Fittings', dictionaryEntryId: subcommodityId, parentCommodityId: commodityId }],
        units: [{ source: 'Each', dictionaryEntryId: unitId }],
        kpved: [],
      };

      const roleName = pg.escapeIdentifier(role);
      await owner.query(`create role ${roleName} nologin`);
      roleCreated = true;
      await applyAppRoleGrants(owner, role);
      runtime = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 5 });
      const audit = new AuditService(drizzle(runtime, { schema, casing: 'snake_case' }));
      const intake = new ForecastIntakeService(runtime, audit);
      const editions = new ForecastPublicationService(runtime, audit);
      const book = new ExcelJS.Workbook();
      const sheet = book.addWorksheet('consolidated');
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
        'Total Estimated until 2031',
      ]);
      sheet.addRow([
        rawEligibleId,
        null,
        null,
        '08481',
        rawFpal,
        'Valves',
        'Fittings',
        'Synthetic valve',
        'Each',
        '2.001',
      ]);
      const negative = '-0.1234567890123456789';
      sheet.addRow([
        'synthetic-adjustment',
        null,
        null,
        '08481',
        rawFpal,
        'Valves',
        'Fittings',
        'Synthetic adjustment',
        'Each',
        ` ${negative} `,
      ]);
      const bytes = Buffer.from(await book.xlsx.writeBuffer());
      const input = { horizonEndYear: 2031, approvedAliases };
      http = await startHttp({
        controllers: [ForecastAdministrationController, ForecastIntakeController],
        providers: [
          { provide: ForecastPublicationService, useValue: editions },
          { provide: ForecastIntakeService, useValue: intake },
        ],
        actors: { administrator: admin, director },
      });
      const api = http;
      async function expectHttp(res: Response, status: number, code?: string) {
        expect(res.status).toBe(status);
        expect(res.headers.get('cache-control')).toBe('no-store');
        if (code) expect(await res.json()).toMatchObject({ code });
        return res;
      }
      const browser = { expectedAccountId: admin.id, expectedOrganizationId: organizationId };
      const reviewInput = { ...input, ...browser };
      function upload(
        phase: 'review' | 'approve' | 'stage',
        parameters: unknown = reviewInput,
        source = bytes,
        role: 'administrator' | 'director' | 'anonymous' = 'administrator',
      ) {
        const form = new FormData();
        form.set('file', new Blob([new Uint8Array(source)], { type: 'application/octet-stream' }), 'synthetic.xlsx');
        form.set('input', JSON.stringify(parameters));
        return api.upload('/api/v1/admin/forecast/intake/' + phase, role === 'anonymous' ? undefined : role, form);
      }

      await expectHttp(await upload('review', reviewInput, bytes, 'anonymous'), 401, 'unauthenticated');
      await expectHttp(await upload('review', reviewInput, bytes, 'director'), 403, 'forbidden');
      await expectHttp(await upload('review', { ...reviewInput, expectedOrganizationId: randomUUID() }), 409, 'forecast_reviewer_changed');
      await expectHttp(await upload('review', { ...reviewInput, publishedBy: admin.id }), 400, 'validation');
      await expectHttp(await upload('stage'), 400, 'validation');
      await expectHttp(await upload('review', reviewInput, Buffer.from('not a workbook')), 415, 'file_type_not_allowed');
      const reviewedRes = await expectHttp(await upload('review'), 200);
      const reviewText = await reviewedRes.text();
      for (const absent of [rawFpal, rawEligibleId, 'synthetic.xlsx', 'approvedAliases', 'Synthetic valve'])
        expect(reviewText).not.toContain(absent);
      const reviewed = forecastIntakeReviewSchema.parse(JSON.parse(reviewText));
      expect(reviewed).toMatchObject({ reviewer: browser, sourceRows: 2, draftRows: 1, withheldRows: 1, issueCount: 1 });
      expect(reviewed.classificationLabels.map(row => row.id).sort()).toEqual([commodityId, subcommodityId, unitId].sort());
      expect((await owner.query('select count(*)::int as n from forecast_version')).rows[0]).toEqual({ n: 0 });
      const approvalInput = {
        ...reviewInput, reviewedSourceSha256: reviewed.sourceSha256, reviewedReferenceSha256: reviewed.referenceSha256,
        statement: forecastPreparationStatement,
      };
      await expectHttp(await upload('approve', { ...approvalInput, reviewedSourceSha256: 'a'.repeat(64) }), 409, 'forecast_preparation_mismatch');
      const approvalRes = await expectHttp(await upload('approve', approvalInput), 200);
      const approval = forecastIntakeApprovalReceiptSchema.parse(await approvalRes.json());
      expect(approval).toMatchObject({ reviewer: browser, approvedBy: admin.id, sourceSha256: reviewed.sourceSha256, replayed: false });
      expect((await owner.query('select count(*)::int as n from forecast_version')).rows[0]).toEqual({ n: 0 });

      const stageInput = { ...reviewInput, preparationApprovalId: approval.approvalId };
      const stagedRes = await expectHttp(await upload('stage', stageInput), 200);
      const staged = forecastIntakeStageReceiptSchema.parse(await stagedRes.json());
      const { versionId } = staged;
      expect(staged).toMatchObject({ reviewer: browser, sourceSha256: reviewed.sourceSha256, draftRows: 1, withheldRows: 1, replayed: false });
      const replayRes = await expectHttp(await upload('stage', stageInput), 200);
      expect(forecastIntakeStageReceiptSchema.parse(await replayRes.json())).toEqual({ ...staged, replayed: true });
      expect((await owner.query('select id, is_current from forecast_version')).rows).toEqual([{ id: versionId, is_current: false }]);

      const base = '/api/v1/admin/forecast/versions/' + versionId;
      const previewUrl = base + '/preview';
      const issuesUrl = base + '/rows?kind=issues&afterRow=2&size=10';
      const decisionsUrl = base + '/decisions';
      const publishUrl = base + '/publish';
      async function preview() {
        const res = await expectHttp(await api.get(previewUrl, 'administrator'), 200);
        return forecastAdminPreviewSchema.parse(await res.json());
      }
      await expectHttp(await api.get(previewUrl), 401, 'unauthenticated');
      await expectHttp(await api.get(previewUrl, 'director'), 403, 'forbidden');
      await expectHttp(await api.get(issuesUrl, 'manufacturer'), 403, 'forbidden');
      await expectHttp(await api.get(base + '/rows?kind=issues&size=101', 'administrator'), 400, 'validation');
      await expectHttp(await api.get(base + '/rows?kind=issues&kind=eligible', 'administrator'), 400, 'validation');

      const first = await preview();
      expect(first).toMatchObject({
        versionId,
        expectedCurrentVersionId: null,
        horizonEndYear: 2031,
        eligibleRows: 1,
        excludedRows: 1,
        reviewer: { expectedAccountId: admin.id, expectedOrganizationId: organizationId },
      });
      const eligibleRes = await expectHttp(await api.get(base + '/rows?kind=eligible&size=1', 'administrator'), 200);
      const eligible = await eligibleRes.text();
      expect(eligible).not.toContain(rawEligibleId);
      expect(eligible).not.toContain(rawFpal);
      expect(forecastAdminReviewRowsSchema.parse(JSON.parse(eligible))).toMatchObject({
        versionId,
        reviewer: first.reviewer,
        nextAfterRow: 2,
        kind: 'eligible',
        rows: [{ rowNumber: 2, description: 'Synthetic valve', totalQuantity: '2.001' }],
      });
      const issuesRes = await expectHttp(await api.get(issuesUrl, 'administrator'), 200);
      const issueText = await issuesRes.text();
      for (const absent of [rawFpal, 'sourceValues', 'canonicalLine', 'workbook', 'sourceSha256'])
        expect(issueText).not.toContain(absent);
      const issues = forecastAdminReviewRowsSchema.parse(JSON.parse(issueText));
      if (issues.kind !== 'issues') throw Error('The issue-page route must return issue rows.');
      expect(issues.rows).toHaveLength(1);
      const [row] = issues.rows;
      expect(row).toEqual({
        rowNumber: 3,
        decision: null,
        issues: [
          {
            field: 'total_quantity',
            problem: 'negative_quantity',
            sourceCell: { kind: 'text', value: ` ${negative} ` },
            resolvedAt: null,
          },
        ],
        negativeAcceptanceLine: {
          sourceId: 'synthetic-adjustment',
          kpvedCode: null,
          kpvedName: null,
          kpvedEntryId: null,
          tnVedCode: '08481',
          commodityId,
          subcommodityId,
          description: 'Synthetic adjustment',
          unitId,
          totalQuantity: negative,
        },
      });

      const decision = {
        ...first.reviewer,
        operationKey: randomUUID(),
        kind: 'accept_negative',
        rowNumber: 3,
        statement: forecastResolutionStatement,
        reason: 'Signed adjustment verified by IMBC.',
        line: row!.negativeAcceptanceLine,
      };
      const publication = {
        ...first.reviewer,
        operationKey: randomUUID(),
        statement: forecastPublicationStatement,
        expectedCurrentVersionId: first.expectedCurrentVersionId,
        reviewedScopeSha256: first.scopeSha256,
      };
      await expectHttp(
        await api.send('POST', decisionsUrl, 'administrator', {
          ...decision,
          expectedAccountId: randomUUID(),
        }),
        409,
        'forecast_reviewer_changed',
      );
      await expectHttp(
        await api.send('POST', publishUrl, 'administrator', {
          ...publication,
          expectedOrganizationId: randomUUID(),
        }),
        409,
        'forecast_reviewer_changed',
      );
      await expectHttp(
        await api.send('POST', publishUrl, 'administrator', {
          ...publication,
          publishedBy: director.id,
        }),
        400,
        'validation',
      );
      await expectHttp(await api.send('POST', publishUrl, 'director', publication), 403, 'forbidden');

      // The mounted cookie seam stays intentionally stale while PostgreSQL removes the authority.
      const expectAllDenied = async () => {
        await expectHttp(await upload('review'), 403, 'forbidden');
        await expectHttp(await upload('approve', approvalInput), 403, 'forbidden');
        await expectHttp(await upload('stage', stageInput), 403, 'forbidden');
        await expectHttp(await api.get(previewUrl, 'administrator'), 403, 'forbidden');
        await expectHttp(await api.get(issuesUrl, 'administrator'), 403, 'forbidden');
        await expectHttp(await api.send('POST', decisionsUrl, 'administrator', decision), 403, 'forbidden');
        await expectHttp(await api.send('POST', publishUrl, 'administrator', publication), 403, 'forbidden');
      };
      await owner.query("update user_accounts set state='inactive' where id=$1", [admin.id]);
      await expectAllDenied();
      await owner.query("update user_accounts set state='active' where id=$1", [admin.id]);
      const policySql = `update policy_rule set effect=$1
        where role='administrator' and data_class='f_forecast' and action='forecast.manage' and condition='none'`;
      expect((await owner.query(policySql, ['deny'])).rowCount).toBe(1);
      await expectAllDenied();
      expect((await owner.query(policySql, ['allow'])).rowCount).toBe(1);

      const counts = async () =>
        (
          await owner.query<{ decisions: number; publications: number; current: number; audits: number }>(`
        select (select count(*)::int from forecast_row_resolution) decisions,
          (select count(*)::int from forecast_publication) publications,
          (select count(*)::int from forecast_version where is_current) current,
          (select count(*)::int from audit_entries where action='forecast.published') audits
      `)
        ).rows[0];
      expect(await counts()).toEqual({ decisions: 0, publications: 0, current: 0, audits: 0 });
      const decisionRes = await expectHttp(await api.send('POST', decisionsUrl, 'administrator', decision), 200);
      expect(forecastRowDecisionReceiptSchema.parse(await decisionRes.json())).toMatchObject({
        decidedBy: admin.id,
        versionId,
        rowNumber: 3,
        kind: 'accept_negative',
        replayed: false,
      });
      const afterChoice = await api.get(issuesUrl, 'administrator');
      expect(forecastAdminReviewRowsSchema.parse(await afterChoice.json())).toMatchObject({
        rows: [{ rowNumber: 3, decision: 'accept_negative', negativeAcceptanceLine: null }],
      });
      await expectHttp(
        await api.send('POST', publishUrl, 'administrator', publication),
        409,
        'forecast_edition_changed',
      );

      const reviewedEdition = await preview();
      const body = { ...publication, reviewedScopeSha256: reviewedEdition.scopeSha256 };
      const receipts = await Promise.all(
        [1, 2].map(async () => {
          const res = await expectHttp(await api.send('POST', publishUrl, 'administrator', body), 200);
          return forecastEditionPublicationReceiptSchema.parse(await res.json());
        }),
      );
      expect(receipts.map(({ replayed }) => replayed).sort()).toEqual([false, true]);
      expect(receipts[0]).toEqual({ ...receipts[1], replayed: receipts[0]!.replayed });
      expect(receipts[0]).toMatchObject({ versionId, previousVersionId: null, publishedBy: admin.id, eligibleRows: 2 });
      expect(await counts()).toEqual({ decisions: 1, publications: 1, current: 1, audits: 1 });
      expect((await owner.query('select id from forecast_version where is_current')).rows).toEqual([{ id: versionId }]);
      writeNativeArtifact(
        'forecast-administration-mounted.json',
        JSON.stringify(
          {
            activeAdminAndCurrentClassFRequiredForAllFourRoutes: true,
            boundMultipartIntakeAndIdempotentDraftWithoutPublication: true,
            httpCacheControl: 'no-store',
            staleBrowserAndStaleEditionRejected: true,
            isolatedNegativeQuantity: negative,
            publishedEditions: 1,
            publishAuditEntries: 1,
            reviewCellAllowlist: true,
            syntheticWorkbookOnly: true,
          },
          null,
          2,
        ),
      );
    } finally {
      await http?.close();
      await runtime?.end();
      if (roleCreated) {
        const quoted = pg.escapeIdentifier(role);
        await owner.query(`drop owned by ${quoted}; drop role ${quoted}`);
      }
      await owner.end();
    }
  }, 120_000);
});
