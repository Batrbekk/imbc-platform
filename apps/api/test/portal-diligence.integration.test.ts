import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { beforeAll, afterAll, it, expect, describe } from 'vitest';
import {
  ROLES,
  catalogDownloadContext,
  portalDiligenceReportSchema,
  portalDiligenceRequestSchema,
  portalDiligenceTasksSchema,
  portalDiligenceViewSchema,
  type Role,
} from '@imbc/contracts';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { POLICY, loadDatabasePolicy } from '../src/common/policy.js';
import { AuditService } from '../src/common/audit.service.js';
import {
  PortalDiligenceController,
  PortalDiligenceTasksController,
  PortalDiligenceContext,
} from '../src/modules/due-diligence/portal-diligence.controller.js';
import { PortalDiligenceService } from '../src/modules/due-diligence/portal-diligence.service.js';
import { sanitizeDiligenceReport } from '../src/modules/due-diligence/portal-diligence-projection.js';
import { inquiryStore } from '../src/modules/operator-requests/thread-store.js';
import { inquiryTransaction } from '../src/modules/operator-requests/thread-access.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'IMBC-09 OP-03 sanitized diligence HTTP and queue on a real migrated database',
  () => {
    let pool: pg.Pool,
      app: pg.Pool,
      flow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,
      g: Awaited<ReturnType<typeof seedSubmissionProfile>>,
      http: HttpStand,
      audit: AuditService,
      granted = false;
    const actors = {} as Record<string, AuthUser>,
      roleName = 'portal_dd_' + randomUUID().replaceAll('-', '');
    let path: string;
    const request = (
      who: string,
      url: string,
      method = 'GET',
      body?: unknown,
      key = randomUUID(),
      h: Record<string, string> = {},
    ) =>
      fetch(http.base + '/api/v1/' + url, {
        method,
        headers: {
          cookie: 'imbc-session=' + who,
          origin: 'https://imbc.example.kz',
          'content-type': 'application/json',
          'idempotency-key': key,
          'x-imbc-diligence-context': catalogDownloadContext(actors[who]!),
          ...h,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const usage = async () =>
      (
        await pool.query(
          'select (select count(*)::int from external_check_attempt) attempts,(select coalesce(sum(used),0)::int from adata_allowance) quota',
        )
      ).rows[0];
    const view = async (who: string) => portalDiligenceViewSchema.parse(await (await request(who, path)).json());
    beforeAll(async () => {
      pool = openTestPool('portal-diligence');
      await resetDatabase(pool);
      await migrateThrough(pool);
      const mk = async (role: Role, existing?: string) => {
        const type = ORGANIZATION_TYPE[role],
          org =
            existing ??
            (
              await pool.query(
                type === 'imbc'
                  ? "select id from organizations where type='imbc'"
                  : 'insert into organizations(type,name)values($1,$2)returning id',
                type === 'imbc' ? [] : [type, randomUUID()],
              )
            ).rows[0].id;
        const email = randomUUID() + '@diligence.local',
          id = (
            await pool.query(
              "insert into user_accounts(organization_id,role,email,state)values($1,$2,$3,'active')returning id",
              [org, role, email],
            )
          ).rows[0].id;
        return {
          id,
          role,
          email,
          organizationId: org,
          organizationType: type,
          fullName: null,
          locale: 'en',
        } as AuthUser;
      };
      for (const role of ROLES) actors[role] = await mk(role);
      actors.colleague = await mk('operator', actors.operator!.organizationId);
      actors.other = await mk('operator');
      g = await seedSubmissionProfile(pool);
      actors.manufacturer = g.actor;
      flow = await createVerifiedFixtureWorkflow(pool);
      await flow.verify(g);
      await flow.green(g);
      path = 'profiles/' + g.profile + '/portal-diligence';
      await pool.query('create role ' + roleName + ' nologin');
      granted = true;
      await applyAppRoleGrants(pool, roleName);
      await pool.query('grant usage on schema pgboss_auth_test to ' + roleName);
      await pool.query('grant select,insert,update on all tables in schema pgboss_auth_test to ' + roleName);
      app = new pg.Pool({ ...pool.options, options: '-c role=' + roleName, application_name: 'portal-dd-runtime' });
      const db = drizzle(app, { schema }) as Database;
      audit = new AuditService(db);
      http = await startHttp({
        controllers: [PortalDiligenceController, PortalDiligenceTasksController],
        actors,
        actorsBySession: { colleague: actors.colleague!, other: actors.other! },
        providers: [
          PortalDiligenceContext,
          { provide: POLICY, useValue: await loadDatabasePolicy(db) },
          { provide: PortalDiligenceService, useValue: new PortalDiligenceService(app, audit, flow.boss) },
        ],
      });
    }, 120000);
    afterAll(async () => {
      await http?.close();
      await app?.end();
      await flow?.close();
      try {
        if (granted) await pool.query('drop owned by ' + roleName + ';drop role ' + roleName);
      } finally {
        await pool?.end();
      }
    });
    it('keeps the BA summary separate from internal data even for the owner preview or a guessed report', async () => {
      const old = await usage();
      for (const role of ROLES) {
        const r = await request(role, path);
        expect(r.status, role).toBe(role === 'manufacturer' ? 403 : 200);
        if (role === 'manufacturer') continue;
        const b = portalDiligenceViewSchema.parse(await r.json());
        expect(b.access).toBe(['expert', 'director'].includes(role) ? 'report' : 'summary');
        expect(b.checkedAt).not.toBeNull();
        if (b.access === 'summary') {
          expect(b).toMatchObject({
            enhanced: false,
            report: null,
            reports: [],
            publication: { sourceVersion: null, canPublish: false },
          });
          expect((await request(role, path + '?reportId=' + randomUUID())).status).toBe(403);
        }
      }
      expect(await usage()).toEqual(old);
    });
    it('creates one scoped thread and one SME task atomically, publishes a verified version, and resolves the same thread without a provider call', async () => {
      const old = await usage(),
        key = randomUUID(),
        body = { subject: 'Please review', body: 'Please check the current information.' };
      expect(
        (await request('operator', path + '/requests', 'POST', body, key, { 'x-imbc-diligence-context': 'changed' }))
          .status,
      ).toBe(409);
      expect(
        (await request('operator', path + '/requests', 'POST', { ...body, attachmentIds: [randomUUID()] })).status,
      ).toBeGreaterThanOrEqual(400);
      expect((await pool.query('select count(*)::int n from portal_diligence_task')).rows[0].n).toBe(0);
      const responses = await Promise.all([
        request('operator', path + '/requests', 'POST', body, key),
        request('operator', path + '/requests', 'POST', body, key),
      ]);
      for (const r of responses) expect(r.status).toBe(201);
      const [task, replayed] = await Promise.all(
        responses.map(async (r) => portalDiligenceRequestSchema.parse(await r.json())),
      );
      expect(replayed?.id).toBe(task!.id);
      expect((await request('operator', path + '/requests', 'POST', { ...body, body: 'Different' }, key)).status).toBe(
        409,
      );
      expect((await request('colleague', path + '/requests', 'POST', body)).status).toBe(409);
      expect((await view('colleague')).request?.id).toBe(task!.id);
      expect((await view('other')).request).toBeNull();
      expect((await view('observer')).request).toBeNull();
      expect((await request('administrator', 'portal-diligence/tasks')).status).toBe(403);
      const tasks = portalDiligenceTasksSchema.parse(await (await request('expert', 'portal-diligence/tasks')).json());
      expect(tasks.items.map((i) => i.id)).toEqual([task!.id]);
      const earlier = await view('expert');
      const oldReport = portalDiligenceReportSchema.parse(
        await (
          await request('expert', path + '/reports', 'POST', {
            expectedSourceVersion: earlier.publication.sourceVersion,
          })
        ).json(),
      );
      expect(
        (
          await request('expert', 'portal-diligence/tasks/' + task!.id + '/complete', 'POST', {
            reportId: oldReport.id,
            body: 'Outdated',
          })
        ).status,
      ).toBe(409);
      await flow.green(g);
      const now = await view('expert');
      expect(
        (
          await request('expert', path + '/reports', 'POST', {
            expectedSourceVersion: earlier.publication.sourceVersion,
          })
        ).status,
      ).toBe(409);
      const draft = {
          expectedSourceVersion: now.publication.sourceVersion,
          manual: {
            taxRegime: 'business regime',
            taxPayments: [{ year: 2025, total: '9007199254740993.01' }],
            contracts: { count: '4', total: '9999999999999999.08' },
          },
        },
        publicationKey = randomUUID();
      expect((await request('director', path + '/reports', 'POST', draft)).status).toBe(403);
      const publication = await request('expert', path + '/reports', 'POST', draft, publicationKey);
      expect(publication.status).toBe(201);
      const report = portalDiligenceReportSchema.parse(await publication.json());
      expect(report).toMatchObject({
        risk: 'green',
        taxPayments: [{ year: 2025, tax: null, payroll: null, total: '9007199254740993.01' }],
        contracts: { count: '4', total: '9999999999999999.08' },
      });
      expect(report.overview.manualFields).toEqual([
        'contracts:count',
        'contracts:total',
        'tax:2025:total',
        'taxRegime',
      ]);
      const eligible = portalDiligenceTasksSchema.parse(
        await (await request('expert', 'portal-diligence/tasks')).json(),
      );
      expect(eligible.items.find((r) => r.id === task!.id)?.eligibleReportIds).toEqual([report.id]);
      expect((await view('director')).report?.id).toBe(report.id);
      for (const role of ['operator', 'observer', 'administrator']) {
        const q = await view(role);
        expect(q.report).toBeNull();
        expect(q.reports).toEqual([]);
        expect(JSON.stringify(q)).not.toContain('9007199254740993');
      }
      const completeKey = randomUUID(),
        url = 'portal-diligence/tasks/' + task!.id + '/complete',
        decision = { reportId: report.id, body: 'The review was completed.' };
      for (let i = 0; i < 2; i++) {
        const resolved = await request('expert', url, 'POST', decision, completeKey);
        expect(resolved.status).toBe(200);
        expect(portalDiligenceRequestSchema.parse(await resolved.json()).threadId).toBe(task!.threadId);
      }
      const finished = portalDiligenceTasksSchema.parse(
        await (await request('expert', 'portal-diligence/tasks?status=completed')).json(),
      );
      expect(finished.items.find((r) => r.id === task!.id)?.eligibleReportIds).toEqual([]);
      const op = (await view('operator')).request;
      expect(op).toMatchObject({ status: 'completed', reportId: null, threadId: task!.threadId });
      const conversation = await inquiryTransaction(
        app,
        audit,
        actors.operator!,
        'inquiry.read',
        '/v1/inquiries/:id',
        null,
        (tx) => inquiryStore.detail(tx, actors.operator!, task!.threadId),
      );
      expect(conversation.messages.map((m) => m.body)).toEqual([body.body, decision.body]);
      expect((await request('director', path + '?reportId=' + randomUUID())).status).toBe(404);
      expect(await usage()).toEqual(old);
    }, 60000);
    it('discloses only allowlisted company registry labels and preserves explicit zero / absent contract amounts', () => {
      const result = sanitizeDiligenceReport(
        {
          id: randomUUID(),
          bin: '000000000001',
          companyName: 'Fixture',
          checkedAt: '2026-11-29',
          risk: 'amber',
          evidence: [
            {
              subjectIndex: 0,
              group: 'company_tax',
              kind: 'tax_payment',
              year: 2025,
              tax: null,
              payroll: null,
              total: '0',
            },
            {
              subjectIndex: 0,
              group: 'company_procurement',
              kind: 'contracts',
              count: '2',
              sum: null,
              original: 'secret',
            },
            { subjectIndex: 0, group: 'director', kind: 'tax_regime', value: 'secret' },
          ],
          evaluation: {
            checks: [
              {
                catalogId: 'company_enterprise.06',
                group: 'company_enterprise',
                mark: 'finding',
                subjectName: 'secret',
                adataValue: 'secret',
              },
              { catalogId: 'director.01', group: 'director', mark: 'finding', subjectName: 'secret' },
            ],
          },
        },
        { taxPayments: [{ year: 2025, total: '0' }], contracts: { count: '2' } },
      );
      expect(result.overview.manualFields).toEqual([]);
      expect(result.registries).toHaveLength(1);
      expect(result.taxPayments[0]?.total).toBe('0');
      expect(result.contracts).toEqual({ count: '2', total: null });
      expect(JSON.stringify(result)).not.toContain('secret');
    });
  },
);
