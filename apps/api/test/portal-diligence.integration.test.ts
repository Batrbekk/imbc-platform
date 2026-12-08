import 'reflect-metadata';
import {SmeJournalWorker} from '../src/modules/due-diligence/sme-journal-worker.js';
import {AdataPrefillJob,type AdataClientFactory} from '../src/worker/adata-prefill.job.js';
import {AdataClient} from '../src/modules/adata/adata.client.js';
import {DiligenceService} from '../src/modules/due-diligence/diligence.service.js';
import {SmeTasksService} from '../src/modules/sme-tasks/sme-tasks.service.js';
import {QUEUES} from '../src/jobs/queues.js';import type {Env} from '../src/config/env.js';
import {SmeJournalService} from '../src/modules/due-diligence/sme-journal.service.js';
import {SmeJournalController} from '../src/modules/due-diligence/sme-journal.controller.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { beforeAll, afterAll, it, expect, describe } from 'vitest';
import {
  ROLES,computeBinCheckDigit,smeDiligenceRunDetailSchema,smeDiligenceJournalSchema,
  catalogDownloadContext,catalogFilterSchema,
  portalDiligenceReportSchema,
  portalDiligencePreviewSchema,
  portalDiligenceRequestSchema,
  portalDiligenceTasksSchema,
  portalDiligenceViewSchema,
  portalInquiryListQuerySchema,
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
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { assertOverviewFiltersAllowed } from '../src/modules/catalog/catalog-overview.js';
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
        controllers: [SmeJournalController, PortalDiligenceController, PortalDiligenceTasksController],
        actors,
        actorsBySession: { colleague: actors.colleague!, other: actors.other! },
        providers: [
          PortalDiligenceContext,
          {provide:SmeJournalService,useValue:new SmeJournalService(app,audit,flow.boss)},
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
    it('exposes the private BIN journal only to the current SME and reads it without invoking a provider', async () => {
      const before=await usage();
      const route='portal-diligence/journal';
      const response=await request('expert',route);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({items:[],total:0,summary:{reports:0,lowRisk:0,otherRisk:0,pendingRequests:0}});
      for(const role of ['operator','observer','director','administrator','manufacturer']) {
        expect((await request(role,route)).status,role).toBe(403);
      }
      expect(await usage()).toEqual(before);
    });
    it('keeps the BA summary separate from internal data even for the owner preview or a guessed report', async () => {
      const old = await usage();
      for (const role of ROLES) {
        const r = await request(role, path);
        expect(r.status, role).toBe(role === 'manufacturer' ? 403 : 200);
        if (role === 'manufacturer') continue;
        const b = portalDiligenceViewSchema.parse(await r.json());
        // Delta v1.4 (owner decisions 30.11.2026, instead of IMBC-09/DATA-13): every reader of the card gets the report.
        expect(b.access).toBe('report');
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
      // P1-12 N10: one DD request is one visible notice for each SME — «Новый запрос Due Diligence» to the thread,
      // not also «Новый запрос в IMBC»; the unread count follows the same destination filter.
      const shown = (
        await pool.query<{ event: string; dest: string }>(
          'select n.event,public.portal_notice_destination(n) dest from portal_notice n where n.user_id=$1 and n.target_id=$2 and public.portal_notice_destination(n) is not null',
          [actors.expert!.id, task!.threadId],
        )
      ).rows;
      expect(shown).toEqual([{ event: 'diligence', dest: '/imbc/requests?inquiry=' + task!.threadId }]);
      // SME-04: the incoming request shows BIN, author, operator organisation and subject from the expert's own thread projection.
      expect(tasks.items[0]).toMatchObject({ subject: body.subject, bin: expect.stringMatching(/^\d{12}$/) });
      expect(tasks.items[0]!.organizationName).toBeTruthy();
      // SME-07: only the expert's list marks the DD thread, and «Тип / Контрагент» separates it from ordinary operator mail.
      const mail = (type: string) =>
        inquiryTransaction(app, audit, actors.expert!, 'inquiry.read', '/v1/inquiries', null, (tx) =>
          inquiryStore.list(tx, actors.expert!, portalInquiryListQuerySchema.parse({ type })),
        );
      expect((await mail('diligence')).items.map((i) => [i.id, i.diligence])).toEqual([[task!.threadId, true]]);
      expect((await mail('operators')).items.some((i) => i.id === task!.threadId)).toBe(false);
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
      // Owner 06.12.2026: the report is built from Adata only. A body with typed values is refused by the server.
      const typed = {
        expectedSourceVersion: now.publication.sourceVersion,
        manual: {
          taxRegime: 'business regime',
          taxPayments: [{ year: 2025, total: '9007199254740993.01' }],
          contracts: { count: '4', total: '9999999999999999.08' },
        },
      };
      const reports = async () => (await pool.query('select count(*)::int n from portal_diligence_report')).rows[0].n;
      const before = await reports();
      for (const body of [typed, { ...typed, manual: {} }, { ...typed, manual: null }]) {
        const refused = await request('expert', path + '/reports', 'POST', body);
        expect(refused.status).toBe(422);
        expect(await refused.json()).toMatchObject({ code: 'diligence_manual_not_accepted' });
      }
      expect(await reports()).toBe(before);
      const draft = { expectedSourceVersion: now.publication.sourceVersion },
        publicationKey = randomUUID();
      // The preview is the same version publishing stores, under the publication right only.
      const previewed = await request('expert', path + '/preview');
      expect(previewed.status).toBe(200);
      const preview = portalDiligencePreviewSchema.parse(await previewed.json());
      expect(preview.sourceVersion).toBe(now.publication.sourceVersion);
      expect(preview.report).not.toHaveProperty('id');
      expect(preview.report.overview).not.toHaveProperty('manualFields');
      for (const role of ['director', 'administrator', 'operator', 'observer', 'manufacturer'])
        expect((await request(role, path + '/preview')).status, role).toBe(403);
      expect((await request('expert', 'profiles/' + randomUUID() + '/portal-diligence/preview')).status).toBe(404);
      expect((await request('director', path + '/reports', 'POST', draft)).status).toBe(403);
      const publication = await request('expert', path + '/reports', 'POST', draft, publicationKey);
      expect(publication.status).toBe(201);
      const report = portalDiligenceReportSchema.parse(await publication.json());
      expect(report).toMatchObject({ risk: 'green', taxPayments: [], contracts: null });
      expect(report).not.toHaveProperty('reliabilityIndex');
      expect(report.overview.manualFields).toBeUndefined();
      const { id: _published, ...stored } = report;
      expect(stored).toEqual(preview.report);
      const eligible = portalDiligenceTasksSchema.parse(
        await (await request('expert', 'portal-diligence/tasks')).json(),
      );
      expect(eligible.items.find((r) => r.id === task!.id)?.eligibleReportIds).toEqual([report.id]);
      expect((await view('director')).report?.id).toBe(report.id);
      expect((await view('administrator')).report?.id).toBe(report.id);
      // Delta v1.4 (owner decisions 30.11.2026): the operator and the observer read the risk level and the four tabs
      // of the published version; publication stays with the expert, and the operator's request keeps no report link.
      for (const role of ['operator', 'observer']) {
        const q = await view(role);
        expect(q).toMatchObject({ access: 'report', report: { id: report.id, risk: 'green' }, publication: { sourceVersion: null, canPublish: false } });
        expect(q.reports.map((x) => x.id)).toContain(report.id);
        expect((await request(role, path + '?reportId=' + report.id)).status).toBe(200);
        expect((await request(role, path + '?reportId=' + randomUUID())).status).toBe(404);
        expect((await request(role, path + '/reports', 'POST', draft)).status).toBe(403);
      }
      expect((await view('operator')).request?.reportId ?? null).toBeNull();
      // The manufacturer never reads its own report, also by a guessed version (prototype: no `showDueDiligence`).
      expect((await request('manufacturer', path + '?reportId=' + report.id)).status).toBe(403);
      // «Проверка Adata» (delta v1.4): the catalogue selects companies with and without a published report for every
      // catalogue reader; the Pull API and the overview do not accept the filter.
      const catalog = new CatalogService(drizzle(app, { schema }) as Database, {} as never, audit);
      const found = async (who: 'operator' | 'observer' | 'expert' | 'director', adata?: 'yes' | 'no') =>
        (await catalog.search(catalogFilterSchema.parse(adata ? { adata } : {}), who === 'operator' || who === 'observer' ? 'visible' : 'all', actors[who]!))
          .items.map((item) => item.profileId);
      for (const who of ['operator', 'observer', 'expert', 'director'] as const) {
        expect(await found(who, 'yes'), who).toContain(g.profile);
        expect(await found(who, 'no'), who).not.toContain(g.profile);
      }
      expect(() => assertOverviewFiltersAllowed(catalogFilterSchema.parse({ adata: 'yes' }), true)).toThrow();
      // OPR-01: a red result removes the profile from the catalogue projection, and with it the report.
      await flow.red!(g);
      for (const role of ['operator', 'observer']) expect((await request(role, path)).status, role).toBe(404);
      expect(await found('operator', 'yes')).not.toContain(g.profile);
      expect((await view('director')).report?.id).toBe(report.id);
      await flow.green(g);
      expect((await view('observer')).report?.id).toBe(report.id);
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
    it('shows the Adata director and founders to report readers and keeps an older manual version as published', async () => {
      // Owner 06.12.2026: «Сведения о компании» as in the approved design, from the stored Adata Main facts only.
      const org = (await pool.query('select organization_id o, (select bin from organizations where id=organization_id) b from manufacturer_profile where id=$1', [g.profile])).rows[0];
      await pool.query(
        "insert into external_check(profile_id,organization_id,connector) values($1,$2,'adata') on conflict (profile_id,connector) do nothing",
        [g.profile, org.o],
      );
      const attempt = (
        await pool.query(
          "insert into external_check_attempt(external_check_id,trigger,state,bin,requested_at,request_sent_at,completed_at,value) select id,'sme_rerun','received',$2,now(),now(),now(),jsonb_build_object('basic',jsonb_build_object('biin',$2::text)) from external_check where profile_id=$1 and connector='adata' returning id",
          [g.profile, org.b],
        )
      ).rows[0].id;
      await pool.query(
        `insert into adata_main_snapshot(profile_id,organization_id,bin,attempt_id,observed_at,content_hash,legal,phones,emails) select $1,$2,$3,id,completed_at,repeat('b',64),$5::jsonb,'{}'::text[],'{}'::text[] from external_check_attempt where id=$4`,
        [g.profile, org.o, org.b, attempt, JSON.stringify({ legalName: 'Legal', legalForm: 'LLP', directorFullName: 'Synthetic Director', stateRegisteredOn: '2009-11-23', legalAddress: 'Hidden address', founders: ['Synthetic Founder LLP'], oked: [] })],
      );
      const before = await usage();
      const preview = portalDiligencePreviewSchema.parse(await (await request('expert', path + '/preview')).json());
      expect(preview.report.overview).toMatchObject({
        director: 'Synthetic Director',
        founders: ['Synthetic Founder LLP'],
        registeredOn: '2009-11-23',
        legalForm: 'LLP',
      });
      expect(JSON.stringify(preview)).not.toContain('Hidden address');
      const published = await request('expert', path + '/reports', 'POST', { expectedSourceVersion: preview.sourceVersion });
      expect(published.status).toBe(201);
      const report = portalDiligenceReportSchema.parse(await published.json());
      for (const role of ['expert', 'director', 'administrator', 'operator', 'observer']) {
        const v = await view(role);
        expect(v.report?.id, role).toBe(report.id);
        expect(v.report).not.toHaveProperty('staffChecks');
        const opted = await request(role, path + '?reportId=' + report.id, 'GET', undefined, randomUUID(), {'x-imbc-report-checks':'staff'});
        expect(opted.status, role).toBe(200);
        const enriched = portalDiligenceViewSchema.parse(await opted.json()).report!;
        if (role === 'expert' || role === 'director') expect(enriched.staffChecks, role).toBeDefined();
        else expect(enriched, role).not.toHaveProperty('staffChecks');
        expect(v.report?.overview.director, role).toBe('Synthetic Director');
        expect(v.report?.overview.founders, role).toEqual(['Synthetic Founder LLP']);
      }
      expect((await request('manufacturer', path + '?reportId=' + report.id)).status).toBe(403);
      // NFR-06: a version published with values typed by hand before 06.12.2026 is read exactly as stored.
      const legacy = randomUUID(),
        projection = {
          risk: 'green',
          overview: { companyName: 'Legacy', bin: org.b, taxRegime: 'Manual regime', manualFields: ['taxRegime'] },
          registries: [],
          taxPayments: [],
          contracts: null,
        };
      await pool.query(
        `insert into portal_diligence_report(id,profile_id,bin,checked_on,source_at,published_by,projection,content_sha) values($1,$2,$3,'2026-11-01',now()-interval '30 days',$4,$5::jsonb,request_record_hash($5::jsonb))`,
        [legacy, g.profile, org.b, actors.expert!.id, JSON.stringify(projection)],
      );
      for (const role of ['expert', 'operator']) {
        const r = await request(role, path + '?reportId=' + legacy);
        expect(r.status, role).toBe(200);
        expect(portalDiligenceViewSchema.parse(await r.json()).report).toEqual({ id: legacy, checkedAt: '2026-11-01', ...projection });
      }
      expect(await usage()).toEqual(before);
    }, 60000);
    it('runs manual and catalog BINs without external traffic, preserves the last success and finishes only its own thread',async()=>{
      const outside='00423000000'+computeBinCheckDigit('00423000000'),inside='00424000000'+computeBinCheckDigit('00424000000');
      const r='portal-diligence/journal',key=randomUUID(),shape={selection:{mode:'bin',bin:outside,companyName:'Synthetic outside company'},basis:'Journal fixture — no catalog record'};
      const totals=()=>pool.query('select (select count(*) from manufacturer_profile)::int as profiles,(select count(*) from organizations)::int as organizations').then(x=>x.rows[0]);
      const before=await totals();const accepted=await Promise.all([request('expert',r,'POST',shape,key),request('expert',r,'POST',shape,key)]);
      expect(accepted.map(v=>v.status)).toEqual([202,202]);const initial=smeDiligenceRunDetailSchema.parse(await accepted[0]!.json());expect(smeDiligenceRunDetailSchema.parse(await accepted[1]!.json()).id).toBe(initial.id);
      expect((await request('expert',r,'POST',{...shape,basis:'another intention'},key)).status).toBe(409);
      expect((await request('expert',r,'POST',shape)).status).toBe(409);
      expect(initial).toMatchObject({profileId:null,bin:outside,basis:shape.basis,state:'queued',report:null});
      let starts=0,fail=false,lastBin='';
      const factory:AdataClientFactory=(token,timing)=>new AdataClient({baseUrl:'http://local-fixture.invalid',token,requestTimeoutMs:timing.requestTimeoutMs,fetch:async(input)=>{
        const url=new URL(String(input));if(url.origin!=='http://local-fixture.invalid')throw Error('External network forbidden');
        if(!url.pathname.includes('/check/')){starts++;lastBin=url.searchParams.get('iinBin')!;return Response.json({success:true,token:'only-in-fixture'})}
        return fail?Response.json({success:false},{status:400}):Response.json({message:'ready',data:{basic:{biin:lastBin},kzCoTrustworthyPlus:{rehabilitation_proceedings:false},privateToken:'never-in-DTO'}});
      }});
      const env={ADATA_API_TOKEN:'fixture',ADATA_MONTHLY_LIMIT:25} as Env,timing={firstPollDelayMs:0,pollIntervalMs:1,deadlineMs:3000,requestTimeoutMs:500},worker=new SmeJournalWorker(app,audit,flow.boss,env,factory,timing);
      await Promise.all([worker.process(initial.id),worker.process(initial.id)]);expect(starts).toBe(1);
      const detail=async(id:string)=>smeDiligenceRunDetailSchema.parse(await (await request('expert',r+'/'+id)).json());
      const completed=await detail(initial.id);expect(completed).toMatchObject({state:'succeeded',profileId:null,report:{overview:{bin:outside,taxRegime:null},taxPayments:[],contracts:null}});
      expect(JSON.stringify(completed)).not.toContain('never-in-DTO');expect(await totals()).toEqual(before);
      expect((await request('director',r+'/'+initial.id)).status).toBe(403);
      fail=true;const retry=smeDiligenceRunDetailSchema.parse(await(await request('expert',r,'POST',shape)).json());await worker.process(retry.id);expect((await detail(retry.id)).state).toBe('failed');expect((await detail(initial.id)).report).toEqual(completed.report);
      const filtered=smeDiligenceJournalSchema.parse(await(await request('expert',r+'?q='+outside+'&limit=1&offset=1')).json());expect(filtered.total).toBe(2);expect(filtered.items).toHaveLength(1);
      fail=false;const x=await seedSubmissionProfile(pool);await pool.query('update organizations set bin=$1 where id=$2',[inside,x.org]);await flow.verify(x);await flow.green(x);await flow.boss.createQueue(QUEUES.adataPrefill);
      const requestBody={subject:'Synthetic request for a current check',body:'Return the result in this thread.'};const taskResponse=await request('operator','profiles/'+x.profile+'/portal-diligence/requests','POST',requestBody);expect(taskResponse.status).toBe(201);
      const task=portalDiligenceRequestSchema.parse(await taskResponse.json()),runBody={selection:{mode:'profile',profileId:x.profile},basis:'Operator requested inspection',request:{id:task.id,reply:'The current check is complete.'}};
      expect((await request('expert',r,'POST',runBody)).status).toBe(403);
      const tasks=new SmeTasksService(app,audit),free=await tasks.detail(actors.expert!,'expert','due_diligence',task.id,null);
      await tasks.change(actors.expert!,'due_diligence',task.id,'claim',{expectedRevision:free.task.revision},null);
      const nr=await request('expert',r,'POST',runBody);expect(nr.status).toBe(202);const run=smeDiligenceRunDetailSchema.parse(await nr.json());
      const canonical=(await pool.query('select attempt_id from sme_diligence_run where id=$1',[run.id])).rows[0].attempt_id;expect(canonical).toBeTruthy();
      const db=drizzle(app,{schema}) as Database;await new AdataPrefillJob(db,env,audit,factory,timing).run({attemptId:canonical});await new DiligenceService(app,audit).refresh(x.profile,x.org);await worker.process(run.id);
      const saved=await detail(run.id);expect(saved).toMatchObject({profileId:x.profile,threadId:task.threadId,state:'succeeded',initiator:'operator',report:{overview:{bin:inside}}});expect(starts).toBe(3);
      const profile='profiles/'+x.profile+'/portal-diligence';const staff=portalDiligenceViewSchema.parse(await(await request('expert',profile)).json());expect(staff.report?.id).toBe(saved.reportId);
      const operator=portalDiligenceViewSchema.parse(await(await request('operator',profile)).json());expect(operator).toMatchObject({access:'report',report:{id:saved.reportId},request:{id:task.id,threadId:task.threadId,status:'completed',reportId:null}});
      const conversation=await inquiryTransaction(app,audit,actors.operator!,'inquiry.read','test',null,tx=>inquiryStore.detail(tx,actors.operator!,task.threadId));expect(JSON.stringify(conversation)).toContain(runBody.request.reply);
      const again=await request('expert',r,'POST',{selection:{mode:'bin',bin:inside},basis:'Later failed check'});expect(again.status).toBe(202);
      const bad=smeDiligenceRunDetailSchema.parse(await again.json());expect(bad.profileId).toBe(x.profile);fail=true;const attempt=(await pool.query('select attempt_id from sme_diligence_run where id=$1',[bad.id])).rows[0].attempt_id;await new AdataPrefillJob(db,env,audit,factory,timing).run({attemptId:attempt});await worker.process(bad.id);
      expect((await detail(bad.id)).state).toBe('failed');expect(portalDiligenceViewSchema.parse(await(await request('expert',profile)).json()).report?.id).toBe(saved.reportId);
    },120000);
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
      );
      expect(result.overview).not.toHaveProperty('manualFields');
      expect(result.registries).toHaveLength(1);
      expect(result.taxPayments[0]?.total).toBe('0');
      expect(result.contracts).toEqual({ count: '2', total: null });
      expect(JSON.stringify(result)).not.toContain('secret');
    });
  },
);
