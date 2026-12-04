import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  forecastAdminPreviewSchema,
  forecastAdminReviewRowsSchema,
  forecastAdminVersionsSchema,
  forecastCorrectionEvidenceSchema,
  forecastCorrectionOptionsSchema,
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
      // This writer was authoritative up to the addition of file-bound editions in 0090.
      await applyMigrations(owner, folder, undefined, {untilTag: '0089_sme_agar_decision'});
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

      const versionsUrl = '/api/v1/admin/forecast/versions';
      const base = versionsUrl + '/' + versionId;
      const scopedQuery = new URLSearchParams(browser).toString();
      const listUrl = `${versionsUrl}?${scopedQuery}`;
      const previewUrl = base + '/preview?' + scopedQuery;
      const issuesUrl = base + '/rows?kind=issues&afterRow=2&size=10&' + scopedQuery;
      const decisionsUrl = base + '/decisions';
      const publishUrl = base + '/publish';
      async function preview() {
        const res = await expectHttp(await api.get(previewUrl, 'administrator'), 200);
        return forecastAdminPreviewSchema.parse(await res.json());
      }
      await expectHttp(await api.get(previewUrl), 401, 'unauthenticated');
      await expectHttp(await api.get(previewUrl, 'director'), 403, 'forbidden');
      await expectHttp(await api.get(issuesUrl, 'manufacturer'), 403, 'forbidden');
      await expectHttp(await api.get(listUrl, 'director'), 403, 'forbidden');
      await expectHttp(await api.get(versionsUrl, 'administrator'), 400, 'validation');
      await expectHttp(await api.get(base + '/rows?kind=issues&size=101&' + scopedQuery, 'administrator'), 400, 'validation');
      await expectHttp(await api.get(base + '/rows?kind=issues&kind=eligible&' + scopedQuery, 'administrator'), 400, 'validation');
      const wrongScope = new URLSearchParams({ ...browser, expectedAccountId: director.id }).toString();
      await expectHttp(await api.get(`${versionsUrl}?${wrongScope}`, 'administrator'), 409, 'forecast_reviewer_changed');
      await expectHttp(await api.get(`${base}/preview?${wrongScope}`, 'administrator'), 409, 'forecast_reviewer_changed');
      await expectHttp(await api.get(`${base}/rows?kind=issues&${wrongScope}`, 'administrator'), 409, 'forecast_reviewer_changed');
      await expectHttp(await api.get(`${versionsUrl}/${randomUUID()}/preview?${scopedQuery}`, 'administrator'), 404, 'forecast_version_not_found');
      const saved = forecastAdminVersionsSchema.parse(await (await expectHttp(await api.get(listUrl, 'administrator'), 200)).json());
      expect(saved).toMatchObject({ reviewer: browser, rows: [{ id: versionId, state: 'draft', sourceRows: 2, publishedAt: null }], nextBefore: null });

      const first = await preview();
      expect(first).toMatchObject({
        versionId,
        expectedCurrentVersionId: null,
        state: 'draft',
        publishedAt: null,
        horizonEndYear: 2031,
        eligibleRows: 1,
        excludedRows: 1,
        reviewer: { expectedAccountId: admin.id, expectedOrganizationId: organizationId },
      });
      const eligibleRes = await expectHttp(await api.get(base + '/rows?kind=eligible&size=1&' + scopedQuery, 'administrator'), 200);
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
        await expectHttp(await api.get(listUrl, 'administrator'), 403, 'forbidden');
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
      expect(await preview()).toMatchObject({ state: 'current', expectedCurrentVersionId: versionId,
        scopeSha256: receipts[0]!.scopeSha256, publishedAt: receipts[0]!.publishedAt });

      sheet.getCell('H2').value = 'Synthetic replacement valve';
      const retainedQuantity = '1234.000000001';
      const originalKpved = 'retiring-kpved-source';
      const liveKpvedCode = '992211';
      const retiredKpvedId = await dictionary('kpved', '992210');
      const liveKpvedId = await dictionary('kpved', liveKpvedCode);
      const availableAliases = Array.from({ length: 26 }, (_, i) => `approved-${String(i + 1).padStart(2, '0')}`);
      const nextReviewInput = { ...reviewInput, approvedAliases: { ...approvedAliases,
        kpved: [{ source: originalKpved, dictionaryEntryId: retiredKpvedId },
          ...availableAliases.map(source => ({ source, dictionaryEntryId: liveKpvedId }))],
      } };
      sheet.addRow(['retained-correction-source', originalKpved, 'Original KP VED name', '08481', rawFpal, 'Valves', 'Fittings',
        'Synthetic row with a missing mapping', 'unapproved alias', retainedQuantity]);
      sheet.addRow(['explicit-removal-source', originalKpved, null, '08481', rawFpal, 'Valves', 'Fittings',
        'Synthetic row whose code can be cleared', 'unapproved alias', '2.01']);
      const nextBytes = Buffer.from(await book.xlsx.writeBuffer());
      const nextReview = forecastIntakeReviewSchema.parse(await (await expectHttp(await upload('review', nextReviewInput, nextBytes), 200)).json());
      const nextApproval = forecastIntakeApprovalReceiptSchema.parse(await (await expectHttp(await upload('approve', {
        ...approvalInput, ...nextReviewInput, reviewedSourceSha256: nextReview.sourceSha256, reviewedReferenceSha256: nextReview.referenceSha256,
      }, nextBytes), 200)).json());
      const nextDraft = forecastIntakeStageReceiptSchema.parse(await (await expectHttp(await upload('stage', {
        ...nextReviewInput, preparationApprovalId: nextApproval.approvalId,
      }, nextBytes), 200)).json());
      const nextEditionPath = `${versionsUrl}/${nextDraft.versionId}`;
      const evidenceUrl = `${nextEditionPath}/rows/4/correction?${scopedQuery}`;
      const beforeRetirement = forecastCorrectionEvidenceSchema.parse(await (await expectHttp(await api.get(evidenceUrl, 'administrator'), 200)).json());
      expect(beforeRetirement.selected.find(entry => entry.dictionary === 'kpved')).toMatchObject({ id: retiredKpvedId, approvedSource: originalKpved });
      await owner.query('update dictionary_entry set retired_at=clock_timestamp() where id=$1', [retiredKpvedId]);
      const response = await (await expectHttp(await api.get(evidenceUrl, 'administrator'), 200)).text();
      expect(response).not.toContain(rawFpal);
      expect(response).not.toContain('unapproved alias');
      const evidence = forecastCorrectionEvidenceSchema.parse(JSON.parse(response));
      expect(evidence).toMatchObject({ versionId: nextDraft.versionId, rowNumber: 4, reviewer: browser,
        defaults: { sourceId: 'retained-correction-source', tnVedCode: '08481', commodityId, subcommodityId,
          kpvedCode: originalKpved, kpvedEntryId: retiredKpvedId, description: 'Synthetic row with a missing mapping', totalQuantity: retainedQuantity },
      });
      expect(evidence.defaults?.unitId).toBeUndefined();
      expect(evidence.selected.map(entry => entry.id).sort()).toEqual([commodityId, subcommodityId].sort());
      const unapprovedUnit = await dictionary('unit', 'never-offered-forecast-unit');
      const optionsUrl = `${nextEditionPath}/correction-options?${scopedQuery}`;
      const choices = forecastCorrectionOptionsSchema.parse(await (await expectHttp(await api.get(`${optionsUrl}&kind=unit`, 'administrator'), 200)).json());
      expect(choices).toMatchObject({ items: [{ id: unitId, approvedSource: null }], nextAfter: null });
      expect(choices.items.map(entry => entry.id)).not.toContain(unapprovedUnit);
      const kpvedSearch = `${optionsUrl}&kind=kpved&q=${liveKpvedCode}`;
      const firstChoices = forecastCorrectionOptionsSchema.parse(await (await expectHttp(await api.get(kpvedSearch, 'administrator'), 200)).json());
      expect(firstChoices.items.map(entry => entry.approvedSource)).toEqual(availableAliases.slice(0, 25));
      expect(firstChoices.nextAfter).toMatch(/^[0-9a-f]{64}$/);
      const remaining = forecastCorrectionOptionsSchema.parse(await (await expectHttp(await api.get(
        `${kpvedSearch}&after=${firstChoices.nextAfter}`, 'administrator'), 200)).json());
      expect(remaining).toMatchObject({ items: [{ id: liveKpvedId, approvedSource: availableAliases[25] }], nextAfter: null });
      await expectHttp(await api.get(`${optionsUrl}&kind=kpved&after=${firstChoices.nextAfter}`, 'administrator'),
        409, 'forecast_correction_cursor_changed');
      await expectHttp(await api.get(`${optionsUrl}&kind=forecast_subcommodity`, 'administrator'), 400, 'validation');
      const outOfScope = forecastCorrectionOptionsSchema.parse(await (await expectHttp(await api.get(
        `${optionsUrl}&kind=forecast_subcommodity&parent=${randomUUID()}`, 'administrator'), 200)).json());
      expect(outOfScope.items).toEqual([]);
      const recheckUrl = `${nextEditionPath}/rows/4/correction/recheck`;
      const selectedValues = { ...browser, selection: [
        { dictionary: 'forecast_commodity', id: commodityId, parent: null, approvedSource: null },
        { dictionary: 'forecast_subcommodity', id: subcommodityId, parent: commodityId, approvedSource: null },
        { dictionary: 'unit', id: unitId, parent: null, approvedSource: null },
        { dictionary: 'kpved', id: retiredKpvedId, parent: null, approvedSource: originalKpved },
      ] };
      await expectHttp(await api.send('POST', recheckUrl, 'administrator', { ...selectedValues, expectedAccountId: director.id }),
        409, 'forecast_reviewer_changed');
      const recheck = forecastCorrectionEvidenceSchema.parse(await (await expectHttp(await api.send('POST', recheckUrl,
        'administrator', selectedValues), 200)).json());
      expect(recheck.retained).toEqual(['forecast_commodity', 'forecast_subcommodity', 'unit']);
      const lateAliasRecheck = forecastCorrectionEvidenceSchema.parse(await (await expectHttp(await api.send('POST', recheckUrl,
        'administrator', { ...browser, selection: [{ dictionary: 'kpved', id: liveKpvedId, parent: null, approvedSource: availableAliases[25] }] }),
        200)).json());
      expect(lateAliasRecheck.retained).toEqual(['kpved']);
      const correction = { ...browser, operationKey: randomUUID(), kind: 'correct', rowNumber: 4,
        statement: forecastResolutionStatement, reason: 'Confirmed equivalent unit against the approved source.',
        line: { ...evidence.defaults, unitId, kpvedCode: remaining.items[0]!.approvedSource, kpvedEntryId: liveKpvedId },
      };
      await expectHttp(await api.send('POST', `${nextEditionPath}/decisions`, 'administrator', {
        ...correction, line: { ...correction.line, unitId: unapprovedUnit },
      }), 400, 'forecast_resolution_invalid');
      const correctedReceipt = forecastRowDecisionReceiptSchema.parse(await (await expectHttp(await api.send('POST',
        `${nextEditionPath}/decisions`, 'administrator', correction), 200)).json());
      expect(correctedReceipt).toMatchObject({ rowNumber: 4, kind: 'correct' });
      const removalEvidence = forecastCorrectionEvidenceSchema.parse(await (await expectHttp(await api.get(
        `${nextEditionPath}/rows/5/correction?${scopedQuery}`, 'administrator'), 200)).json());
      const removal = { ...correction, operationKey: randomUUID(), rowNumber: 5,
        line: { ...removalEvidence.defaults, unitId, kpvedCode: null, kpvedEntryId: null } };
      const decisionUrl = `${nextEditionPath}/decisions`;
      await expectHttp(await api.send('POST', decisionUrl, 'administrator', removal), 409, 'forecast_correction_kpved_confirmation_required');
      expect((await owner.query('select 1 from forecast_line where forecast_version_id=$1 and row_number=5', [nextDraft.versionId])).rowCount).toBe(0);
      const confirmation = { ...removal, confirmedClearKpved: true };
      const removed = forecastRowDecisionReceiptSchema.parse(await (await expectHttp(await api.send('POST', decisionUrl, 'administrator', confirmation), 200)).json());
      const replay = forecastRowDecisionReceiptSchema.parse(await (await expectHttp(await api.send('POST', decisionUrl, 'administrator', confirmation), 200)).json());
      expect(replay).toEqual({ ...removed, replayed: true });
      expect((await owner.query(`select row_number,unit_id,total_quantity::text,kpved_code,kpved_entry_id from forecast_line
        where forecast_version_id=$1 and row_number in (4,5) order by row_number`, [nextDraft.versionId])).rows).toEqual([
        { row_number: 4, unit_id: unitId, total_quantity: retainedQuantity, kpved_code: availableAliases[25], kpved_entry_id: liveKpvedId },
        { row_number: 5, unit_id: unitId, total_quantity: '2.01', kpved_code: null, kpved_entry_id: null },
      ]);
      await expectHttp(await api.get(evidenceUrl, 'administrator'), 409, 'forecast_issue_row_unavailable');
      const nextPreview = forecastAdminPreviewSchema.parse(await (await expectHttp(await api.get(`${nextEditionPath}/preview?${scopedQuery}`, 'administrator'), 200)).json());
      await expectHttp(await api.send('POST', `${nextEditionPath}/publish`, 'administrator', {
        ...publication, operationKey: randomUUID(), expectedCurrentVersionId: versionId, reviewedScopeSha256: nextPreview.scopeSha256,
      }), 200);
      const published = forecastAdminVersionsSchema.parse(await (await expectHttp(await api.get(`${listUrl}&size=1`, 'administrator'), 200)).json());
      expect(published).toMatchObject({ rows: [{ id: nextDraft.versionId, state: 'current' }], nextBefore: nextDraft.versionId });
      const previous = forecastAdminVersionsSchema.parse(await (await expectHttp(await api.get(`${listUrl}&size=1&before=${published.nextBefore}`, 'administrator'), 200)).json());
      expect(previous).toMatchObject({ rows: [{ id: versionId, state: 'superseded' }], nextBefore: null });
      expect(await preview()).toMatchObject({ state: 'superseded', expectedCurrentVersionId: nextDraft.versionId,
        scopeSha256: receipts[0]!.scopeSha256, publishedAt: receipts[0]!.publishedAt });
      await expectHttp(await api.send('POST', publishUrl, 'administrator', {
        ...body, operationKey: randomUUID(), expectedCurrentVersionId: nextDraft.versionId,
      }), 409, 'forecast_draft_unavailable');
      const beforeUpgrade = await counts();
      await applyMigrations(owner, folder, undefined, {untilTag:'0093_forecast_file_reference_check'});
      await applyAppRoleGrants(owner, role);
      // The old URL is closed after 0090. Stale credentials never learn the new
      // publication precondition and no legacy replay can mutate the previous edition.
      await expectHttp(await api.send('POST', publishUrl, 'administrator', body), 409, 'forecast_documents_required');
      await owner.query("update user_accounts set state='inactive' where id=$1", [admin.id]);
      await expectAllDenied();
      await owner.query("update user_accounts set state='active' where id=$1", [admin.id]);
      expect((await owner.query(policySql, ['deny'])).rowCount).toBe(1);
      await expectAllDenied();
      expect((await owner.query(policySql, ['allow'])).rowCount).toBe(1);
      expect(await counts()).toEqual(beforeUpgrade);

      // The later SME-06 migration (0097) removed the administrative publisher. Up to 0123 an active administrator
      // with their NDA management policy restored is still refused by all legacy forecast operations.
      await applyMigrations(owner, folder, undefined, {untilTag:'0123_registry_wording'});
      await applyAppRoleGrants(owner, role);
      await expectAllDenied();
      expect(await counts()).toEqual(beforeUpgrade);
      // P1-10 (решение владельца 05.12.2026, 0124): the administrator imports the forecast again under forecast.manage.
      // Intake and version reads reopen, the pre-0090 publish URL stays closed, the director stays refused,
      // and a denied forecast.manage row closes every operation again.
      await applyMigrations(owner, folder);
      await applyAppRoleGrants(owner, role);
      await expectHttp(await upload('review'), 200);
      await expectHttp(await api.get(listUrl, 'administrator'), 200);
      await expectHttp(await api.get(previewUrl, 'administrator'), 200);
      await expectHttp(await api.send('POST', publishUrl, 'administrator', body), 409, 'forecast_documents_required');
      await expectHttp(await upload('review', reviewInput, bytes, 'director'), 403, 'forbidden');
      await expectHttp(await api.get(listUrl, 'director'), 403, 'forbidden');
      expect((await owner.query(policySql, ['deny'])).rowCount).toBe(1);
      await expectAllDenied();
      expect((await owner.query(policySql, ['allow'])).rowCount).toBe(1);
      expect(await counts()).toEqual(beforeUpgrade);
      writeNativeArtifact(
        'forecast-administration-mounted.json',
        JSON.stringify(
          {
            activeAdminAndCurrentClassFRequiredForAllFourRoutes: true,
            boundMultipartIntakeAndIdempotentDraftWithoutPublication: true,
            httpCacheControl: 'no-store',
            staleBrowserAndStaleEditionRejected: true,
            isolatedNegativeQuantity: negative,
            publishedEditions: 2,
            publishAuditEntries: 2,
            savedDraftAndCurrentAndPreviousVersions: true,
            approvedManualCorrectionPreservesExactQuantity: true,
            boundedOptionsReachLastApprovedAliasAndRejectWrongSearchCursor: true,
            retiredKpvedRequiresExplicitReplacementOrConfirmedRemoval: true,
            reopenedSelectionsRecheckedExactlyIncludingLateAliases: true,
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
