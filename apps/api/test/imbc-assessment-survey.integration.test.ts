import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  catalogDownloadContext,
  imbcAssessmentReadSchema,
  siteSurveyListReadSchema,
  siteSurveyRecordViewSchema,
  smeSurveyFieldViewSchema,
  smePlannedSurveyViewSchema,
  smeTaskDetailSchema,
  type Role,
} from '@imbc/contracts';
import { AuditService } from '../src/common/audit.service.js';
import { POLICY, loadDatabasePolicy } from '../src/common/policy.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { PG_POOL, type Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { SiteSurveyController } from '../src/modules/site-survey/site-survey.controller.js';
import { SiteSurveyPublicationService } from '../src/modules/site-survey/site-survey-publication.service.js';
import { SiteSurveyRequestsService } from '../src/modules/site-survey/site-survey-requests.service.js';
import { SiteSurveyService } from '../src/modules/site-survey/site-survey.service.js';
import { ImbcAssessmentController } from '../src/modules/site-survey/survey-assessment.controller.js';
import { SmeTaskAssignmentsController, SmeTasksController } from '../src/modules/sme-tasks/sme-tasks.controller.js';
import { SmeTasksService } from '../src/modules/sme-tasks/sme-tasks.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// «Оценка IMBC» (просьба IMBC 03.12.2026, B12; решение команды 05.12.2026), GEN-08, AUD-01: Специалист IMBC ставит
// оценку в записи обследования площадки своей задачи — сервер проверяет право и автора, пишет событие журнала; текущая
// оценка — последний по дате визит с оценкой; отдельный процент читают только SME, ГД и Администратор IMBC.
const actors: Record<string, AuthUser> = {};
describe.skipIf(!process.env.TEST_DATABASE_URL)('«Оценка IMBC» в записи обследования (B12, GEN-08)', () => {
  let pool: pg.Pool, runtime: pg.Pool, http: HttpStand, flow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
  let g: Awaited<ReturnType<typeof seedSubmissionProfile>>;
  const roleName = 'imbc_assessment_survey_' + randomUUID().replaceAll('-', '');
  const headers = (who: string, extra: Record<string, string> = {}) => ({
    cookie: 'imbc-session=' + who,
    origin: 'https://imbc.example.kz',
    'content-type': 'application/json',
    'x-imbc-catalog-context': catalogDownloadContext(actors[who]!),
    ...extra,
  });
  const call = (who: string, path: string, body?: unknown, key?: string) =>
    fetch(http.base + '/api/v1/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: headers(who, key ? { 'idempotency-key': key } : {}),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const day = async (offset: number) =>
    (await pool.query<{ d: string }>("select ((clock_timestamp() at time zone 'Asia/Almaty')::date + $1::int)::text d", [offset])).rows[0]!.d;
  const assessments = async () =>
    (
      await pool.query<{ percent: number; source: string; survey_record_id: string; recorded_by: string }>(
        'select percent::float8 as percent,source,survey_record_id,recorded_by from imbc_assessment where profile_id=$1 order by recorded_at',
        [g.profile],
      )
    ).rows;

  beforeAll(async () => {
    pool = openTestPool('imbc-assessment-survey');
    await resetDatabase(pool);
    await migrateThrough(pool);
    flow = await createVerifiedFixtureWorkflow(pool);
    const mk = async (role: Role) => {
      const type = ORGANIZATION_TYPE[role],
        oid =
          type === 'imbc'
            ? (await pool.query("select id from organizations where type='imbc'")).rows[0].id
            : (await pool.query('insert into organizations(type,name)values($1,$2)returning id', [type, randomUUID()])).rows[0].id;
      const email = randomUUID() + '@assessment.local',
        id = (
          await pool.query("insert into user_accounts(organization_id,role,email,state,full_name)values($1,$2,$3,'active',$4)returning id", [
            oid,
            role,
            email,
            'Staff ' + randomUUID(),
          ])
        ).rows[0].id;
      return { id, organizationId: oid, organizationType: type, role, email, locale: 'en', fullName: null } as AuthUser;
    };
    for (const role of ROLES) actors[role] = await mk(role);
    actors.peer = await mk('expert');
    g = await seedSubmissionProfile(pool);
    await flow.verify(g);
    await flow.green(g);
    await pool.query('create role ' + roleName + ' nologin');
    await applyAppRoleGrants(pool, roleName);
    runtime = new pg.Pool({ ...pool.options, options: '-c role=' + roleName });
    const rdb = drizzle(runtime, { schema }) as Database;
    http = await startHttp({
      controllers: [SmeTasksController, SmeTaskAssignmentsController, SiteSurveyController, ImbcAssessmentController],
      actors,
      actorsBySession: { peer: actors.peer },
      providers: [
        { provide: POLICY, useValue: await loadDatabasePolicy(rdb) },
        { provide: SiteSurveyService, useValue: new SiteSurveyService(runtime, new AuditService(rdb), new SiteSurveyPublicationService()) },
        { provide: SmeTasksService, useValue: new SmeTasksService(runtime, new AuditService(rdb)) },
        { provide: PG_POOL, useValue: runtime },
      ],
    });
  }, 180000);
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

  it('SME записывает оценку с результатом своей задачи обследования: проверка значения, автора, повтор, журнал', async () => {
    const rs = new SiteSurveyRequestsService(runtime, new AuditService(drizzle(runtime, { schema }) as Database));
    const site = (await rs.sites(g.actor, g.profile, null)).sites[0]!;
    const req = await rs.request(g.actor, g.profile, { site: { revisionId: site.revisionId, siteId: site.siteId } }, randomUUID());
    const owned = smeTaskDetailSchema.parse(await (await call('expert', 'sme/tasks/site_inspection/' + req.id + '/claim', { expectedRevision: '0' })).json());
    const path = 'profiles/' + g.profile + '/site-surveys/requests/' + req.id + '/field';
    const body = {
      expectedRevision: owned.task.revision,
      site: { siteId: site.siteId, revisionId: site.revisionId },
      visitStartedOn: await day(-2),
      visitEndedOn: null,
      result: 'no',
      expiresOn: null,
      comment: null,
      reportFileId: null,
      assessmentPercent: 72.5,
    };
    for (const percent of [72.55, 100.1, -1, '72.5'])
      expect((await call('expert', path, { ...body, assessmentPercent: percent }, randomUUID())).status, String(percent)).toBe(400);
    expect((await call('peer', path, body, randomUUID())).status).toBe(403);
    expect(await assessments()).toEqual([]);
    const key = randomUUID(),
      [a, b] = await Promise.all([call('expert', path, body, key), call('expert', path, body, key)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const record = siteSurveyRecordViewSchema.parse(await a.json());
    expect(siteSurveyRecordViewSchema.parse(await b.json()).id).toBe(record.id);
    // The same key with another value is another request, not a replay.
    expect((await call('expert', path, { ...body, assessmentPercent: 10 }, key)).status).toBe(409);
    expect(await assessments()).toEqual([{ percent: 72.5, source: 'expert', survey_record_id: record.id, recorded_by: actors.expert!.id }]);
    const audit = (
      await pool.query("select user_id,object_id,diff from audit_entries where action='imbc_assessment.recorded'")
    ).rows;
    expect(audit).toEqual([{ user_id: actors.expert!.id, object_id: record.id, diff: expect.objectContaining({ percent: 72.5, source: 'expert' }) }]);
    // The completed task shows the recorded assessment with its result.
    expect(smeSurveyFieldViewSchema.parse(await (await call('expert', path)).json()).assessmentPercent).toBe(72.5);
    // A-06: the saved assessment comes back in the record and the list of site surveys (the editor and the details read
    // them after F5) for IMBC readers; the write receipt itself does not carry it, so its fingerprint stays as before.
    expect(record.assessmentPercent).toBeUndefined();
    for (const who of ['expert', 'director']) {
      const one = await call(who, 'profiles/' + g.profile + '/site-surveys/' + record.id);
      expect(one.status, who).toBe(200);
      expect(siteSurveyRecordViewSchema.parse(await one.json()).assessmentPercent, who).toBe(72.5);
      const list = siteSurveyListReadSchema.parse(await (await call(who, 'profiles/' + g.profile + '/site-surveys')).json());
      expect(list.items.find((item) => item.id === record.id)?.assessmentPercent, who).toBe(72.5);
    }
  });

  it('текущая оценка — последний по дате визит с оценкой; визит без оценки и старая история её не меняют', async () => {
    const root = 'profiles/' + g.profile + '/site-surveys/planned';
    const site = smePlannedSurveyViewSchema.parse(await (await call('expert', root)).json()).sites[0]!;
    const plan = (offset: number, assessmentPercent?: number) =>
      day(offset).then((visitStartedOn) =>
        call('expert', root, { site: { siteId: site.siteId, revisionId: site.revisionId }, visitStartedOn, visitEndedOn: null, result: 'no', expiresOn: null, comment: null, reportFileId: null, ...(assessmentPercent === undefined ? {} : { assessmentPercent }) }, randomUUID()),
      );
    const current = async (who = 'expert') => imbcAssessmentReadSchema.parse(await (await call(who, 'profiles/' + g.profile + '/imbc-assessment')).json()).current;
    expect(await current()).toMatchObject({ percent: 72.5, band: '60-80', source: 'expert', visitOn: await day(-2) });
    const unscored = await plan(-1);
    expect(unscored.status).toBe(201);
    expect(await current()).toMatchObject({ percent: 72.5, visitOn: await day(-2) });
    // A-06: a visit without an assessment reads as an explicit empty value, not as a missing field.
    const unscoredId = siteSurveyRecordViewSchema.parse(await unscored.json()).id;
    const listed = siteSurveyListReadSchema.parse(await (await call('expert', 'profiles/' + g.profile + '/site-surveys')).json());
    expect(listed.items.find((item) => item.id === unscoredId)?.assessmentPercent).toBeNull();
    // An older historical value of the analyst's workbook (owner only) does not override the newer visit.
    await pool.query(
      "insert into imbc_assessment(profile_id,organization_id,visit_on,percent,source,source_reference) values($1,$2,'2020-01-01',95,'analyst_workbook','imbc:import-enrich:assessment:v1 percent=95.0 source=0000000000000000')",
      [g.profile, g.org],
    );
    expect(await current()).toMatchObject({ percent: 72.5 });
    expect((await plan(0, 35)).status).toBe(201);
    expect(await current()).toMatchObject({ percent: 35, band: '20-40', source: 'expert', visitOn: await day(0) });
    // The director and the administrator read it too.
    for (const who of ['director', 'administrator']) expect(await current(who)).toMatchObject({ percent: 35 });
  });

  it('отдельный процент: SME, ГД и Администратор IMBC — да; Оператор, Наблюдатель, производитель — 403 с записью отказа; ГД не пишет', async () => {
    const route = 'profiles/' + g.profile + '/imbc-assessment';
    for (const role of ROLES) {
      const response = await call(role, route);
      expect(response.status, role).toBe(['expert', 'director', 'administrator'].includes(role) ? 200 : 403);
      // The refusal carries no assessment: no percent field and no stored value (the problem `instance` is a random UUID).
      if (response.status === 403) {
        const body = (await response.json()) as Record<string, unknown>;
        expect(body, role).not.toHaveProperty('percent');
        expect(Object.values(body).filter((v) => v === 35 || v === 72 || v === '35' || v === '72'), role).toEqual([]);
      }
    }
    // SessionGuard records each refusal (GEN-10).
    const refused = http.audit.record.mock.calls.map(([event]) => event as { action: string; outcome?: string; userId?: string });
    for (const role of ['operator', 'observer', 'manufacturer'])
      expect(refused.some((e) => e.action === 'imbc_assessment.read' && e.outcome === 'denied' && e.userId === actors[role]!.id), role).toBe(true);
    expect((await call('expert', 'profiles/' + randomUUID() + '/imbc-assessment')).status).toBe(404);
    // A director cannot write: the planned visit (SME only) refuses with or without an assessment.
    const site = smePlannedSurveyViewSchema.parse(await (await call('expert', 'profiles/' + g.profile + '/site-surveys/planned')).json()).sites[0]!;
    const response = await call(
      'director',
      'profiles/' + g.profile + '/site-surveys/planned',
      { site: { siteId: site.siteId, revisionId: site.revisionId }, visitStartedOn: '2024-01-01', visitEndedOn: null, result: 'no', expiresOn: null, comment: null, reportFileId: null, assessmentPercent: 50 },
      randomUUID(),
    );
    expect(response.status).toBe(403);
    expect((await assessments()).filter((a) => a.source === 'expert').map((a) => a.percent)).toEqual([72.5, 35]);
  });
});
