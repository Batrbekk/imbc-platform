import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import {
  ROLES,
  catalogDownloadContext,
  smeOverviewSchema,
  smeSurveyFieldViewSchema,
  smePlannedSurveyViewSchema,
  smeInspectionHistoryPageSchema,
  ownMainInformationSchema,
  siteSurveyRecordViewSchema,
  smeTaskDetailSchema,
  smeTaskPageSchema,
  type Role,
} from '@imbc/contracts';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { seedSubmissionProfile, submissionHandlers } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import * as schema from '../src/database/schema/index.js';
import { type Database } from '../src/database/database.module.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { AuditService } from '../src/common/audit.service.js';
import { POLICY, loadDatabasePolicy } from '../src/common/policy.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { PortalDiligenceService } from '../src/modules/due-diligence/portal-diligence.service.js';
import { SiteSurveyController } from '../src/modules/site-survey/site-survey.controller.js';
import { SiteSurveyService } from '../src/modules/site-survey/site-survey.service.js';
import { SiteSurveyPublicationService } from '../src/modules/site-survey/site-survey-publication.service.js';
import { SiteSurveyRequestsService } from '../src/modules/site-survey/site-survey-requests.service.js';
import { ProfileSectionsService } from '../src/modules/profiles/profile-sections.service.js';
import { ProfileSubmitService } from '../src/modules/profiles/profile-submit.service.js';
import { profileCandidateRevisions } from '../src/modules/profiles/profile-candidate.js';
import { SmeTasksController, SmeTaskAssignmentsController } from '../src/modules/sme-tasks/sme-tasks.controller.js';
import { SmeTasksService } from '../src/modules/sme-tasks/sme-tasks.service.js';
const actors: Record<string, AuthUser> = {};
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'D/REV-01/02, IMBC-09/16/21: canonical SME queue under the runtime role',
  () => {
    let pool: pg.Pool,
      runtime: pg.Pool,
      http: HttpStand,
      flow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,
      assignment: string,
      profile: string;
    const roleName = 'sme_task_' + randomUUID().replaceAll('-', '');
    async function call(who: string, path: string, body?: unknown) {
      return fetch(http.base + '/api/v1/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          cookie: 'imbc-session=' + who,
          origin: 'https://imbc.example.kz',
          'content-type': 'application/json',
          'x-imbc-catalog-context': catalogDownloadContext(actors[who]!),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    }
    beforeAll(async () => {
      pool = openTestPool('sme-task-workspace');
      await resetDatabase(pool);
      await migrateThrough(pool);
      flow = await createVerifiedFixtureWorkflow(pool);
      const mk = async (role: Role) => {
        const type = ORGANIZATION_TYPE[role],
          oid =
            type === 'imbc'
              ? (await pool.query("select id from organizations where type='imbc'")).rows[0].id
              : (
                  await pool.query('insert into organizations(type,name)values($1,$2)returning id', [
                    type,
                    randomUUID(),
                  ])
                ).rows[0].id;
        const email = randomUUID() + '@tasks.local',
          id = (
            await pool.query(
              "insert into user_accounts(organization_id,role,email,state,full_name)values($1,$2,$3,'active',$4)returning id",
              [oid, role, email, 'Staff ' + randomUUID()],
            )
          ).rows[0].id;
        return {
          id,
          organizationId: oid,
          organizationType: type,
          role,
          email,
          locale: 'en',
          fullName: null,
        } as AuthUser;
      };
      for (const role of ROLES) actors[role] = await mk(role);
      actors.peer = await mk('expert');
      const g = await seedSubmissionProfile(pool);
      profile = g.profile;
      const db = flow.db,
        candidates = await profileCandidateRevisions(db, { profileId: profile, organizationId: g.org }),
        revs = await db.select().from(schema.sectionRevision).where(eq(schema.sectionRevision.organizationId, g.org));
      const receipt = await new ProfileSubmitService(
        pool,
        new AuditService(db),
        flow.boss,
        submissionHandlers(),
      ).submit(g.actor, {
        operationKey: randomUUID(),
        accuracyConfirmed: true,
        expectedSections: candidates.map((c) => ({
          kind: c.kind,
          revisionId: c.revisionId!,
          editVersion: revs.find((r) => r.id === c.revisionId)!.editVersion,
        })),
      });
      assignment = receipt.assignmentId;
      await pool.query('create role ' + roleName + ' nologin');
      await applyAppRoleGrants(pool, roleName);
      runtime = new pg.Pool({ ...pool.options, options: '-c role=' + roleName });
      const rdb = drizzle(runtime, { schema }) as Database;
      http = await startHttp({
        controllers: [SmeTasksController, SmeTaskAssignmentsController, SiteSurveyController],
        actors,
        actorsBySession: { peer: actors.peer },
        providers: [
          { provide: POLICY, useValue: await loadDatabasePolicy(rdb) },
          {
            provide: SiteSurveyService,
            useValue: new SiteSurveyService(runtime, new AuditService(rdb), new SiteSurveyPublicationService()),
          },
          { provide: SmeTasksService, useValue: new SmeTasksService(runtime, new AuditService(rdb)) },
        ],
      });
    }, 120000);
    afterAll(async () => {
      await http?.close();
      await runtime?.end();
      await flow?.close();
      if (pool)
        try {
          await pool.query('drop owned by ' + roleName + ';drop role ' + roleName);
        } finally {
          await pool.end();
        }
    });
    it('separates six roles, administrative metadata, stable sources and the empty annual roster', async () => {
      for (const role of ROLES) {
        expect((await call(role, 'sme/tasks')).status, role).toBe(role === 'expert' ? 200 : 403);
        expect((await call(role, 'admin/sme-tasks')).status, role).toBe(role === 'administrator' ? 200 : 403);
      }
      const page = smeTaskPageSchema.parse(await (await call('expert', 'sme/tasks?tab=free')).json()),
        ov = smeOverviewSchema.parse(await (await call('expert', 'sme/overview')).json());
      expect(page.items.map((t) => t.id)).toEqual([assignment]);
      expect(page.items[0]).toMatchObject({ kind: 'initial_profile', owner: null, profileId: profile, revision: '0' });
      // The prototype's third queue line: an initial questionnaire has no changed-section count, site or product.
      expect(page.items[0]!.summary).toEqual({ changedSections: null, site: null, product: null });
      expect(ov).toMatchObject({
        free: page.total,
        mine: 0,
        unanswered: 0,
        pendingDiligence: 0,
        agar: { rosterLoaded: false },
      });
      expect(ov.upcoming.map((t) => t.id)).toEqual([assignment]);
    });
    it('P1-12: reads share the actor row, so a concurrent read of the same SME does not turn the overview into 503', async () => {
      const held = await pool.connect();
      try {
        await held.query('begin');
        // Another read of this SME (overview, nav count) already holds its account row the way reads now do.
        await held.query('select id from user_accounts where id=$1 for share', [actors.expert!.id]);
        const started = Date.now();
        const [tasks, overview, one] = await Promise.all([
          call('expert', 'sme/tasks?tab=all&limit=1'),
          call('expert', 'sme/overview'),
          call('expert', 'sme/tasks/initial_profile/' + assignment),
        ]);
        expect([tasks.status, overview.status, one.status]).toEqual([200, 200, 200]);
        expect(Date.now() - started).toBeLessThan(2000);
        // A write still waits for the reader and reports the bounded wait as 503 busy, as before.
        expect((await call('expert', 'sme/tasks/initial_profile/' + assignment + '/claim', { expectedRevision: '0' })).status).toBe(503);
      } finally {
        await held.query('rollback');
        held.release();
      }
    });
    it('serializes two claims, rejects stale changes, synchronizes release/manual reassignment with the actual workbench', async () => {
      const path = 'sme/tasks/initial_profile/' + assignment,
        body = { expectedRevision: '0' };
      const results = await Promise.all(
        ['expert', 'peer'].map(async (who) => ({ who, response: await call(who, path + '/claim', body) })),
      );
      if (!results.some((r) => r.response.ok))
        throw Error(
          'Claims: ' +
            (await Promise.all(results.map(async (r) => r.response.status + ' ' + (await r.response.clone().text())))),
        );
      expect(results.map((r) => r.response.status).sort()).toEqual([201, 409]);
      const winner = results.find((r) => r.response.ok)!.who,
        loser = winner === 'expert' ? 'peer' : 'expert';
      const first = smeTaskDetailSchema.parse(await (await call(winner, path)).json());
      expect(first.history).toHaveLength(1);
      expect(first.task.owner?.id).toBe(actors[winner]!.id);
      expect((await call(loser, path + '/release', { expectedRevision: first.task.revision })).status).toBe(403);
      expect((await call(winner, path + '/release', body)).status).toBe(409);
      const released = smeTaskDetailSchema.parse(
        await (await call(winner, path + '/release', { expectedRevision: first.task.revision })).json(),
      );
      expect(released.task.owner).toBeNull();
      expect(
        (await pool.query('select assigned_expert_id from manufacturer_profile where id=$1', [profile])).rows[0]
          .assigned_expert_id,
      ).toBeNull();
      const assigned = smeTaskDetailSchema.parse(
        await (
          await call('administrator', 'admin/sme-tasks/initial_profile/' + assignment + '/assign', {
            expectedRevision: released.task.revision,
            expertId: actors[loser]!.id,
            comment: 'Staff transfer',
          })
        ).json(),
      );
      expect(assigned.task.owner?.id).toBe(actors[loser]!.id);
      expect(assigned.history[0]?.comment).toBe('Staff transfer');
      // REV-01: the manager's comment is optional; an empty one is stored as absent.
      const back = smeTaskDetailSchema.parse(
        await (
          await call('administrator', 'admin/sme-tasks/initial_profile/' + assignment + '/assign', {
            expectedRevision: assigned.task.revision,
            expertId: actors[winner]!.id,
            comment: '  ',
          })
        ).json(),
      );
      expect(back.task.owner?.id).toBe(actors[winner]!.id);
      expect(back.history[0]).toMatchObject({ action: 'assign', comment: null });
      const again = smeTaskDetailSchema.parse(
        await (
          await call('administrator', 'admin/sme-tasks/initial_profile/' + assignment + '/assign', {
            expectedRevision: back.task.revision,
            expertId: actors[loser]!.id,
          })
        ).json(),
      );
      expect(again.task.owner?.id).toBe(actors[loser]!.id);
      expect(again.history[0]).toMatchObject({ action: 'assign', comment: null });
      for (const who of [loser, winner]) {
        const q = smeTaskPageSchema.parse(await (await call(who, 'sme/tasks?tab=mine')).json()),
          ov = smeOverviewSchema.parse(await (await call(who, 'sme/overview')).json());
        expect(q.total).toBe(who === loser ? 1 : 0);
        expect(ov.mine).toBe(q.total);
      }
      expect(
        (await pool.query('select expert_id from review_assignment where id=$1', [assignment])).rows[0].expert_id,
      ).toBe(actors[loser]!.id);
    });
    it('joins a replayed manufacturer request only once and attaches only a real same-profile survey result chosen by its owner', async () => {
      const g = await seedSubmissionProfile(pool);
      await flow.verify(g);
      await flow.green(g);
      const service = new SiteSurveyRequestsService(pool, new AuditService(flow.db)),
        key = randomUUID();
      const r = await service.request(g.actor, g.profile, {}, key);
      expect((await service.request(g.actor, g.profile, {}, key)).id).toBe(r.id);
      const path = 'sme/tasks/site_inspection/' + r.id;
      const rows = smeTaskPageSchema.parse(await (await call('expert', 'sme/tasks?kind=site_inspection')).json());
      expect(rows.items.map((t) => t.id)).toEqual([r.id]);
      const taken = smeTaskDetailSchema.parse(
        await (await call('expert', path + '/claim', { expectedRevision: '0' })).json(),
      );
      await flow.addSurvey(g);
      expect(
        (
          await call('expert', path + '/survey-result', {
            expectedRevision: taken.task.revision,
            resultId: randomUUID(),
          })
        ).status,
      ).toBe(409);
      const day = (await pool.query("select (now() at time zone 'Asia/Almaty')::date::text d")).rows[0].d;
      const eligible = await flow.addSurvey(g, null, day);
      const details = smeTaskDetailSchema.parse(await (await call('expert', path)).json());
      expect(details.surveyResults.map((x) => x.id)).toEqual([eligible.id]);
      expect(details.task.status).toBe('in_progress');
      expect(
        (await call('peer', path + '/survey-result', { expectedRevision: taken.task.revision, resultId: eligible.id }))
          .status,
      ).toBe(403);
      expect(
        smeTaskDetailSchema.parse(
          await (
            await call('expert', path + '/survey-result', {
              expectedRevision: taken.task.revision,
              resultId: eligible.id,
            })
          ).json(),
        ).task.status,
      ).toBe('completed');
    });
    it('pins a survey site and the negative decision together without a PDF under the assigned account only', async () => {
      const g = await seedSubmissionProfile(pool);
      await flow.verify(g);
      const rs = new SiteSurveyRequestsService(runtime, new AuditService(drizzle(runtime, { schema }) as Database));
      const sites = await rs.sites(g.actor, g.profile, null),
        site = sites.sites[0]!;
      expect(site.siteId).toBeTruthy();
      const prior = await rs.request(g.actor, g.profile, {}, randomUUID());
      const key = randomUUID(),
        req = await rs.request(g.actor, g.profile, { site: { revisionId: site.revisionId, siteId: site.siteId } }, key);
      await expect(rs.request(g.actor, g.profile, {}, key)).rejects.toMatchObject({ status: 409 });
      const casePath = 'sme/tasks/site_inspection/' + req.id;
      // The queue row of a sited request shows the named site's address; an unsited request falls back to its type.
      const queued = smeTaskPageSchema.parse(await (await call('expert', 'sme/tasks?kind=site_inspection&limit=100')).json());
      const named = queued.items.find((t) => t.id === req.id)!, legacy = queued.items.find((t) => t.id === prior.id)!;
      const address = (await pool.query("select nullif(concat_ws(', ',nullif(trim(city),''),nullif(trim(address),'')),'') a from production_site where identity_id=$1 limit 1", [site.siteId])).rows[0]?.a ?? null;
      expect(named.summary).toEqual({ changedSections: null, site: address, product: null });
      expect(legacy.summary?.site).toBeNull();
      const owned = smeTaskDetailSchema.parse(
        await (await call('expert', casePath + '/claim', { expectedRevision: '0' })).json(),
      );
      const raw = 'profiles/' + g.profile + '/site-surveys/requests/' + req.id + '/field';
      const oldPath = 'profiles/' + g.profile + '/site-surveys/requests/' + prior.id + '/field';
      await call('expert', 'sme/tasks/site_inspection/' + prior.id + '/claim', { expectedRevision: '0' });
      expect(smeSurveyFieldViewSchema.parse(await (await call('expert', oldPath)).json()).requestedSite).toBeNull();
      expect(smeSurveyFieldViewSchema.parse(await (await call('expert', raw)).json()).requestedSite).toEqual(site);
      expect((await call('peer', raw)).status).toBe(404);
      const today = (await pool.query("select (now() at time zone 'Asia/Almaty')::date::text d")).rows[0].d;
      const unrelated = await flow.addSurvey(g, null, today);
      const candidates = smeTaskDetailSchema.parse(await (await call('expert', casePath)).json());
      expect(candidates.surveyResults).toEqual([]);
      expect(
        (
          await call('expert', casePath + '/survey-result', {
            expectedRevision: owned.task.revision,
            resultId: unrelated.id,
          })
        ).status,
      ).toBe(409);
      const body = {
        expectedRevision: owned.task.revision,
        site: { siteId: site.siteId, revisionId: site.revisionId },
        visitStartedOn: today,
        visitEndedOn: null,
        result: 'no',
        expiresOn: null,
        comment: null,
        reportFileId: null,
      };
      const submit = async (b: unknown, idem: string, who = 'expert') =>
        fetch(http.base + '/api/v1/' + raw, {
          method: 'POST',
          headers: {
            cookie: 'imbc-session=' + who,
            origin: 'https://imbc.example.kz',
            'content-type': 'application/json',
            'x-imbc-catalog-context': catalogDownloadContext(actors[who]!),
            'idempotency-key': idem,
          },
          body: JSON.stringify(b),
        });
      expect((await submit({ ...body, result: 'yes' }, randomUUID())).status).toBe(400);
      expect((await submit({ ...body, site: { ...body.site, revisionId: randomUUID() } }, randomUUID())).status).toBe(
        409,
      );
      expect((await submit(body, randomUUID(), 'peer')).status).toBe(403);
      const idem = randomUUID(),
        [a, b] = await Promise.all([submit(body, idem), submit(body, idem)]);
      expect([a.status, b.status]).toEqual([201, 201]);
      const r = siteSurveyRecordViewSchema.parse(await a.json());
      // N5: each active SME got one notice per request (the replayed save did not add any); it opens the task.
      const asked = (
        await pool.query<{ user_id: string; n: number }>(
          "select user_id,count(*)::int n from portal_notice where dedup_key=$1 and event='assignment' group by user_id",
          ['sme-survey:' + req.id],
        )
      ).rows;
      expect(Object.fromEntries(asked.map((x) => [x.user_id, x.n]))).toMatchObject({
        [actors.expert!.id]: 1,
        [actors.peer!.id]: 1,
      });
      expect(asked.every((x) => x.n === 1)).toBe(true);
      // N6 / P1-11: the manufacturer gets one notice of the negative result and reads it in its own request list.
      const told = (
        await pool.query<{ user_id: string; event: string; category: string }>(
          'select user_id,event,category from portal_notice where dedup_key=$1',
          ['survey-result:' + r.id],
        )
      ).rows;
      expect(told).toEqual([{ user_id: g.actor.id, event: 'surveyed', category: 'programme' }]);
      const own = await rs.ownList(g.actor, g.profile, { offset: '0', limit: '1', order: 'desc' }, null);
      expect(own.items.map((x) => x.id)).toEqual([req.id]);
      expect(own.items[0]!.outcome).toMatchObject({ result: 'no', visitStartedOn: today, visitEndedOn: null });
      const oldest = await rs.ownList(g.actor, g.profile, { offset: '0', limit: '10' }, null);
      expect(oldest.items.map((x) => x.id)).toEqual([prior.id, req.id]);
      expect(oldest.items[0]!.outcome).toBeNull();
      expect(siteSurveyRecordViewSchema.parse(await b.json()).id).toBe(r.id);
      expect(r.report).toBeNull();
      const edit = (result: 'yes' | 'no', version: string) =>
        fetch(http.base + '/api/v1/profiles/' + g.profile + '/site-surveys/' + r.id, {
          method: 'PUT',
          headers: {
            cookie: 'imbc-session=expert',
            origin: 'https://imbc.example.kz',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            visitStartedOn: today,
            visitEndedOn: null,
            expiresOn: null,
            comment: 'Clarified visit note',
            reportFileId: null,
            result,
            expectedUpdatedAt: version,
          }),
        });
      const revised = await edit('no', r.updatedAt);
      expect(revised.status).toBe(200);
      const revision = siteSurveyRecordViewSchema.parse(await revised.json());
      expect(revision.comment).toBe('Clarified visit note');
      expect((await edit('yes', revision.updatedAt)).status).toBe(400);
      const end = smeSurveyFieldViewSchema.parse(await (await call('expert', raw)).json());
      expect(end.result?.id).toBe(r.id);
      expect(end.resultSite).toEqual(site);
      expect(end.sites).toEqual([]);
      expect(smeTaskDetailSchema.parse(await (await call('expert', casePath)).json()).task.status).toBe('completed');
      expect((await submit(body, randomUUID())).status).toBe(409);
      // The historical request has no requested site; now record an explicitly chosen, version-pinned site.
      const oldTask = smeTaskDetailSchema.parse(
        await (await call('expert', 'sme/tasks/site_inspection/' + prior.id)).json(),
      ).task;
      const signed = await flow.addSurvey(g, null, today);
      const positiveBody = {
        ...body,
        expectedRevision: oldTask.revision,
        result: 'yes',
        reportFileId: signed.reportFileId,
      };
      const positive = (context: string) =>
        fetch(http.base + '/api/v1/' + oldPath, {
          method: 'POST',
          headers: {
            cookie: 'imbc-session=expert',
            origin: 'https://imbc.example.kz',
            'content-type': 'application/json',
            'x-imbc-catalog-context': context,
            'idempotency-key': randomUUID(),
          },
          body: JSON.stringify(positiveBody),
        });
      expect((await positive(catalogDownloadContext(actors.peer!))).status).toBe(409);
      const saved = await positive(catalogDownloadContext(actors.expert!));
      expect(saved.status).toBe(201);
      const yes = siteSurveyRecordViewSchema.parse(await saved.json());
      expect(yes.reportFileVersionId).toBe(signed.reportFileVersionId);
      const old = smeSurveyFieldViewSchema.parse(await (await call('expert', oldPath)).json());
      expect(old.requestedSite).toBeNull();
      expect(old.resultSite).toEqual(site);
      // P1-11 (wave 2): «Развитие» reads the validity of a positive result (no end date here); a negative result has none.
      const closed = await rs.ownList(g.actor, g.profile, { offset: '0', limit: '10' }, null);
      expect(closed.items.map((x) => x.outcome?.result)).toEqual(['yes', 'no']);
      expect(closed.items[0]!.outcome).toMatchObject({ result: 'yes', visitStartedOn: today, expiresOn: null });
      expect(closed.items[1]!.outcome?.expiresOn ?? null).toBeNull();
      expect(JSON.stringify(closed)).not.toContain(signed.reportFileId);
    });
    it('records a planned visit without a request, preserves its actual site after publication and never offers it to close another task', async () => {
      const g = await seedSubmissionProfile(pool);
      await flow.verify(g);
      const root = 'profiles/' + g.profile + '/site-surveys/',
        view = async () => smePlannedSurveyViewSchema.parse(await (await call('expert', root + 'planned')).json());
      const httpForm = await call('expert', root + 'planned');
      expect(httpForm.status).toBe(200);
      const first = await view(),
        site = first.sites[0]!;
      expect(site.address).toBeTruthy();
      const fieldPath = root + 'field-history';
      const history = async (query = '') =>
        smeInspectionHistoryPageSchema.parse(await (await call('expert', fieldPath + query)).json());
      const requests = async () =>
        (await pool.query('select count(*)::int n from site_survey_request where profile_id=$1', [g.profile])).rows[0]
          .n;
      expect(await requests()).toBe(0);
      expect((await history()).total).toBe(0);
      for (const who of ['observer', 'operator', 'manufacturer', 'administrator']) {
        expect((await call(who, fieldPath)).status).toBe(403);
        expect((await call(who, root + 'planned')).status).toBe(403);
      }
      const today = (await pool.query("select (clock_timestamp() at time zone 'Asia/Almaty')::date::text d")).rows[0]
        .d as string;
      const pin = { siteId: site.siteId, revisionId: site.revisionId },
        body = {
          site: pin,
          visitStartedOn: today,
          visitEndedOn: null,
          expiresOn: null,
          result: 'no',
          comment: 'Synthetic planned site visit',
          reportFileId: null,
        };
      const post = (b: unknown, key: string, who = 'expert', expected = catalogDownloadContext(actors[who]!)) =>
        fetch(http.base + '/api/v1/' + root + 'planned', {
          method: 'POST',
          headers: {
            cookie: 'imbc-session=' + who,
            origin: 'https://imbc.example.kz',
            'content-type': 'application/json',
            'idempotency-key': key,
            'x-imbc-catalog-context': expected,
          },
          body: JSON.stringify(b),
        });
      expect((await post(body, randomUUID(), 'director')).status).toBe(403);
      expect((await post(body, randomUUID(), 'expert', catalogDownloadContext(actors.peer!))).status).toBe(409);
      expect((await post({ ...body, result: 'yes' }, randomUUID())).status).toBe(400);
      expect((await post({ ...body, visitStartedOn: '2199-01-01' }, randomUUID())).status).toBe(400);
      expect((await post({ ...body, site: { ...pin, siteId: randomUUID() } }, randomUUID())).status).toBe(409);
      const key = randomUUID(),
        twice = await Promise.all([post(body, key), post(body, key)]);
      expect(twice.map((r) => r.status)).toEqual([201, 201]);
      const one = siteSurveyRecordViewSchema.parse(await twice[0]!.json());
      expect(siteSurveyRecordViewSchema.parse(await twice[1]!.json()).id).toBe(one.id);
      expect(await requests()).toBe(0);
      expect((await history()).items).toEqual([
        { id: one.id, result: 'no', visitStartedOn: today, site, origin: 'planned' },
      ]);
      const amend = (patch: Record<string, unknown>) =>
        fetch(http.base + '/api/v1/' + root + one.id, {
          method: 'PUT',
          headers: {
            cookie: 'imbc-session=expert',
            origin: 'https://imbc.example.kz',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            visitStartedOn: today,
            visitEndedOn: null,
            result: 'no',
            expiresOn: null,
            comment: 'Amended',
            reportFileId: null,
            expectedUpdatedAt: one.updatedAt,
            ...patch,
          }),
        });
      expect((await amend({ expiresOn: '1999-01-01' })).status).toBe(400);
      expect((await amend({ visitStartedOn: '2199-01-01' })).status).toBe(400);
      expect((await amend({ result: 'yes' })).status).toBe(400);
      expect((await amend({})).status).toBe(200);

      // A pre-existing independent expert report stays unknown; never infer a site from today's profile.
      const signed = await flow.addSurvey(g, null, today);
      const generic = await history();
      expect(generic.items.find((r) => r.id === signed.id)).toMatchObject({ origin: 'unknown', site: null });
      const rs = new SiteSurveyRequestsService(runtime, new AuditService(drizzle(runtime, { schema }) as Database));
      const req = await rs.request(g.actor, g.profile, {}, randomUUID());
      const taskPath = 'sme/tasks/site_inspection/' + req.id;
      const owned = smeTaskDetailSchema.parse(
        await (await call('expert', taskPath + '/claim', { expectedRevision: '0' })).json(),
      );
      const positive = await post({ ...body, result: 'yes', reportFileId: signed.reportFileId }, randomUUID());
      expect(positive.status).toBe(201);
      const two = siteSurveyRecordViewSchema.parse(await positive.json());
      expect(two.reportFileVersionId).toBe(signed.reportFileVersionId);
      expect(
        (await call('expert', taskPath + '/survey-result', { expectedRevision: owned.task.revision, resultId: two.id }))
          .status,
      ).toBe(409);
      expect((await call('director', fieldPath)).status).toBe(200);
      const core = new ProfileSectionsService(pool, new AuditService(flow.db), submissionHandlers());
      const main = ownMainInformationSchema.parse(await core.read(g.actor, 'main_information'));
      const siteText = 'Accepted alternate address';
      await core.save(g.actor, 'main_information', {
        editVersion: main.editVersion,
        data: { ...main.data.editable, sites: main.data.editable.sites.map((r) => ({ ...r, address: siteText })) },
      });
      await flow.verify(g);
      // The prototype's third queue line for a change review: the number of changed sections.
      const changes = smeTaskPageSchema
        .parse(await (await call('expert', 'sme/tasks?tab=done&kind=profile_changes&limit=100')).json())
        .items.find((t) => t.profileId === g.profile)!;
      const n = (await pool.query('select count(*) filter(where review_required)::int n from review_assignment_section where review_assignment_id=$1', [changes.id])).rows[0].n;
      expect(n).toBeGreaterThan(0);
      expect(changes.summary).toEqual({ changedSections: n, site: null, product: null });
      expect((await view()).sites[0]).toMatchObject({ siteId: site.siteId, address: siteText });
      expect((await view()).sites[0]!.revisionId).not.toBe(site.revisionId);
      expect((await post(body, randomUUID())).status).toBe(409);
      expect((await post(body, key)).status).toBe(201);
      const page = await history('?offset=0&limit=1'),
        page2 = await history('?offset=1&limit=1');
      expect(page.total).toBe(3);
      expect(page2.total).toBe(3);
      expect(page.items[0]!.id).not.toBe(page2.items[0]!.id);
      const after = await history();
      expect(after.items.filter((r) => r.origin === 'planned').map((r) => r.site)).toEqual([site, site]);
      expect(await requests()).toBe(1);
    });
    it('keeps an operator diligence request, its exact inbox conversation, and its SME ownership together, without provider calls', async () => {
      const g = await seedSubmissionProfile(pool);
      await flow.verify(g);
      await flow.green(g);
      const dd = new PortalDiligenceService(pool, new AuditService(flow.db), flow.boss),
        key = randomUUID(),
        input = { subject: 'Synthetic follow-up', body: 'Please review this specific profile' };
      const record = await dd.request(actors.operator!, g.profile, input, key, null);
      expect((await dd.request(actors.operator!, g.profile, input, key, null)).id).toBe(record.id);
      const path = 'sme/tasks/due_diligence/' + record.id,
        first = smeTaskDetailSchema.parse(
          await (await call('expert', path + '/claim', { expectedRevision: '0' })).json(),
        );
      const view = smeOverviewSchema.parse(await (await call('expert', 'sme/overview')).json());
      expect(view.pendingDiligence).toBe(1);
      expect(view.recent.filter((x) => x.threadId === record.threadId)).toMatchObject([
        { id: record.id, kind: 'due_diligence', subject: 'Synthetic follow-up' },
      ]);
      const next = smeTaskDetailSchema.parse(
        await (
          await call('administrator', 'admin/sme-tasks/due_diligence/' + record.id + '/assign', {
            expectedRevision: first.task.revision,
            expertId: actors.peer!.id,
            comment: 'Use peer reviewer',
          })
        ).json(),
      );
      expect(next.task.owner?.id).toBe(actors.peer!.id);
      const notice = async () =>
        (
          await pool.query(
            "select public.portal_notice_destination(n) dest from portal_notice n where n.user_id=$1 and n.target_id=$2 and n.event='assignment'",
            [actors.peer!.id, record.id],
          )
        ).rows;
      expect(await notice()).toEqual([{ dest: '/reviews?source=due_diligence&task=' + record.id }]);
      await expect(
        dd.complete(actors.expert!, record.id, { reportId: randomUUID(), body: 'Not authorized' }, randomUUID(), null),
      ).rejects.toMatchObject({ status: 403 });
      expect((await dd.tasks(actors.peer!, { task: record.id }, null)).items.map((t) => t.id)).toEqual([record.id]);
      expect((await dd.tasks(actors.peer!, { task: randomUUID() }, null)).items).toEqual([]);
      expect((await call('peer', path + '/release', { expectedRevision: next.task.revision })).status).toBe(201);
      expect(await notice()).toEqual([{ dest: null }]);
    });
  },
);
