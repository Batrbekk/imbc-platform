import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import {
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  catalogDownloadContext,
  ROLES,
  type Role,
  directorAuditPageSchema,
  directorAuditDetailSchema,
} from '@imbc/contracts';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import type { Database } from '../src/database/database.module.js';
import { AuditService } from '../src/common/audit.service.js';
import { POLICY, loadDatabasePolicy } from '../src/common/policy.js';
import { SessionService } from '../src/modules/auth/session.service.js';
import { randomToken } from '../src/modules/auth/crypto.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { ActivityAuditController, LpsAuditController } from '../src/modules/audit/activity-audit.controller.js';
import { ActivityAuditService } from '../src/modules/audit/activity-audit.service.js';
import { DirectorAuditController } from '../src/modules/audit/director-audit.controller.js';
import { DirectorAuditService } from '../src/modules/audit/director-audit.service.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('AUD-01..03: event-time director journal over HTTP', () => {
  const roleName = 'portal_b3_' + randomUUID().replaceAll('-', ''),
    actors = {} as Record<Role, AuthUser>,
    tokens = {} as Record<Role, string>;
  const historic = randomUUID(),
    current = randomUUID(),
    boundary = randomUUID(),
    unknown = randomUUID(),
    objectId = randomUUID(),
    oldName = '=Тест, "A"',
    newName = 'Renamed actor';
  let pool: pg.Pool,
    app: pg.Pool,
    http: HttpStand,
    created = false;
  const get = (role: Role, suffix = '', ctx = catalogDownloadContext(actors[role])) =>
    fetch(http.base + '/api/v1/audit/director/events' + suffix, {
      headers: { cookie: 'imbc-session=' + tokens[role], [CATALOG_DOWNLOAD_CONTEXT_HEADER]: ctx },
    });
  beforeAll(async () => {
    pool = openTestPool('b3-event-journal');
    await resetDatabase(pool);
    await migrateThrough(pool, '0075_observer_public_projects');
    for (const role of ROLES) {
      const orgType = ORGANIZATION_TYPE[role];
      const org =
        (await pool.query('select id from organizations where type=$1 limit 1', [orgType])).rows[0]?.id ??
        (
          await pool.query('insert into organizations(type,name)values($1,$2)returning id', [
            orgType,
            'Fixture ' + role,
          ])
        ).rows[0].id;
      const email = randomUUID() + '@audit.local';
      const id = (
        await pool.query(
          "insert into user_accounts(organization_id,role,state,email,full_name)values($1,$2,'active',$3,$4)returning id",
          [org, role, email, role === 'expert' ? oldName : 'Audit ' + role],
        )
      ).rows[0].id;
      actors[role] = { id, email, organizationId: org, organizationType: orgType, role, fullName: null, locale: 'en' };
      const token = (tokens[role] = randomToken());
      await pool.query(
        "insert into sessions(token_hash,user_id,auth_version,idp_session_id,idp_auth_time,mfa_passed,expires_at)select $1,id,auth_version,$3,now(),true,now()+interval '1 hour' from user_accounts where id=$2",
        [createHash('sha256').update(token).digest('hex'), id, randomUUID()],
      );
      await pool.query("insert into responsibility_acceptances(user_id,text_version)values($1,'1')", [id]);
    }
    const a = actors.expert;
    await pool.query(
      "insert into audit_entries(id,user_id,organization_id,at,action,object_type,object_id,outcome) values($1,$2,$3,'2026-11-20 19:00+00','profile.verify','manufacturer_profile',$4,'denied')",
      [historic, a.id, a.organizationId, objectId],
    );
    await migrateThrough(pool);
    await pool.query('create role ' + roleName + ' nologin');
    created = true;
    await applyAppRoleGrants(pool, roleName);
    app = new pg.Pool({ ...pool.options, options: '-c role=' + roleName, application_name: 'b3-fixture' });
    const db = drizzle(app, { schema, casing: 'snake_case' }) as Database;
    await app.query(
      "insert into audit_entries(id,user_id,organization_id,action,object_type,object_id,ip,diff) values($1,$2,$3,'profile.verify','manufacturer_profile',$4,'192.0.2.1',$5)",
      [
        current,
        a.id,
        a.organizationId,
        objectId,
        JSON.stringify({
          before: { status: 'draft', note: 'internal-only', payload: 'private' },
          after: { status: 'verified', note: 'private' },
          reader: 'hidden-metadata',
        }),
      ],
    );
    await app.query(
      "insert into audit_entries(id,user_id,organization_id,at,action,object_type,object_id,outcome) values($1,$2,$3,'2026-11-20 18:59:59+00','profile.verify','manufacturer_profile',$4,'failed')",
      [boundary, a.id, a.organizationId, objectId],
    );
    await app.query(
      "insert into audit_entries(id,action,object_type,object_id,outcome,diff) values($1,'private-unrecognized-action','private-internal-object','hidden-metadata','test-result',$2)",
      [unknown, JSON.stringify({ before: { status: 'internal-only' }, after: { status: 'verified' } })],
    );
    http = await startHttp({
      controllers: [DirectorAuditController, ActivityAuditController, LpsAuditController],
      sessions: new SessionService(db, {} as never),
      providers: [
        { provide: ActivityAuditService, useValue: new ActivityAuditService(app, new AuditService(db)) },
        { provide: POLICY, useValue: await loadDatabasePolicy(db) },
        { provide: DirectorAuditService, useValue: new DirectorAuditService(db, new AuditService(db)) },
      ],
    });
  }, 120000);
  afterAll(async () => {
    await http?.close();
    await app?.end();
    try {
      if (created) await pool.query('drop owned by ' + roleName + '; drop role ' + roleName);
    } finally {
      await pool?.end();
    }
  });
  it('keeps role and name at event time; pre-migration and backdated records have identifiers only; runtime cannot rewrite them', async () => {
    for (const id of [historic, boundary]) {
      const res = await get('director', '/' + id);
      expect(res.status).toBe(200);
      const v = directorAuditDetailSchema.parse(await res.json());
      expect(v.actor).toMatchObject({
        userId: actors.expert.id,
        role: null,
        name: null,
        identitySource: 'identifiers',
      });
    }
    // Change the account after recording. Never use current identity to rewrite a historical decision.
    await pool.query("update user_accounts set full_name=$2,role='director' where id=$1", [actors.expert.id, newName]);
    try {
      const res = await get('director', '/' + current);
      expect(res.status).toBe(200);
      const v = directorAuditDetailSchema.parse(await res.json());
      expect(v.actor).toMatchObject({ role: 'expert', name: oldName, identitySource: 'event' });
      expect(v.changes).toEqual([{ field: 'status', before: 'draft', after: 'verified' }]);
      // P1-08 (owner's decision 05.12.2026): the director's event card carries the IP; never the hidden metadata.
      expect(v.ip).toBe('192.0.2.1');
      const { ip: _ip, ...rest } = v;
      expect(JSON.stringify(rest)).not.toMatch(/192\.0\.2|hidden-metadata|internal-only|private|Renamed/);
    } finally {
      await pool.query("update user_accounts set role='expert',full_name=$2 where id=$1", [actors.expert.id, oldName]);
    }
    for (const priv of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'])
      expect(
        (await app.query("select has_table_privilege(current_user,'audit_event_actor_context',$1) x", [priv])).rows[0]
          .x,
      ).toBe(false);
  });
  it('keeps the legacy journal scopes while administrative-only IP and unrestricted changes cannot return through old director routes', async () => {
    const target = randomUUID(), event = randomUUID();
    await app.query(
      "insert into audit_entries(user_id,organization_id,object_type,object_id,action,outcome,ip,diff,id) values($1,$2,'lps_entry',$3,'lps.edit','ok','192.0.2.10',$4,$5)",
      [
        actors.director.id,
        actors.director.organizationId,
        target,
        JSON.stringify({
          before: { potential: 'medium', private_payload: 'fixture-private', manufacturerProfileId: objectId },
          after: { potential: 'high', private_payload: 'fixture-private' },
        }), event,
      ],
    );
    const projected = directorAuditDetailSchema.parse(await (await get('administrator', '/' + event)).json());
    expect(projected.before).toEqual({ potential: 'medium', manufacturerProfileId: objectId });
    expect(projected.after).toEqual({ potential: 'high' });
    const legacy = (role: Role, path: string) =>
      fetch(http.base + '/api/v1/' + path + '?objectId=' + target, {
        headers: { cookie: 'imbc-session=' + tokens[role] },
      });
    for (const path of ['audit', 'lps/audit']) {
      const asDirector = await legacy('director', path);
      expect(asDirector.status).toBe(200);
      const d = (await asDirector.json()) as { total: number; items: [{ ip: string | null; diff: unknown }] };
      expect(d.total).toBe(1);
      expect(d.items[0].ip).toBeNull();
      expect(JSON.stringify(d.items[0].diff)).not.toContain('fixture-private');
      expect(d.items[0].diff).toMatchObject({
        before: { potential: 'medium', manufacturerProfileId: objectId },
        after: { potential: 'high' },
      });
      const asAdmin = await legacy('administrator', path);
      expect(asAdmin.status).toBe(200);
      const a = (await asAdmin.json()) as { items: [{ ip: string | null; diff: unknown }] };
      expect(a.items[0].ip).toBe('192.0.2.10');
      // Delta v1.4: with the catalogue the administrator also reads the internal profile link.
      expect(a.items[0].diff).toEqual({
        before: { potential: 'medium', manufacturerProfileId: objectId }, after: { potential: 'high' },
      });
    }
    expect((await legacy('expert', 'audit')).status).toBe(403);
    const specialist = await legacy('expert', 'lps/audit');
    expect(specialist.status).toBe(200);
    expect(((await specialist.json()) as { items: [{ ip: string | null }] }).items[0].ip).toBeNull();
  });
  it('uses Almaty whole days, coherent filtered totals/facets and a full spreadsheet-safe export independent of UI pagination', async () => {
    const base = '?objectType=manufacturer_profile&objectId=' + objectId;
    const reply = await get('director', base + '&limit=1&sort=oldest');
    expect(reply.status).toBe(200);
    const page = directorAuditPageSchema.parse(await reply.json());
    expect(page).toMatchObject({
      total: 3,
      limit: 1,
      summary: { entries: 3, success: 1, denied: 1, failed: 1, users: 1, organizations: 1 },
      facets: { roles: ['expert', 'unknown'], actions: ['profile.verify'], categories: ['profiles'] },
    });
    const day = await get('director', base + '&from=2026-11-21&to=2026-11-21');
    expect(directorAuditPageSchema.parse(await day.json()).items.map((x) => x.id)).toContain(historic);
    expect(await (await get('director', base + '&from=2026-11-21&to=2026-11-21')).text()).not.toContain(boundary);
    const search = await get('director', base + '&q=' + encodeURIComponent('тест expert'));
    expect(directorAuditPageSchema.parse(await search.json()).items.map((x) => x.id)).toEqual([current]);
    const hidden = await get('director', '?q=hidden-metadata');
    expect(directorAuditPageSchema.parse(await hidden.json()).total).toBe(0);
    expect((await get('director', base + '&from=2026-11-22&to=2026-11-21')).status).toBe(400);
    const csv = await get('director', '/export' + base);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toMatch(/text\/csv/);
    const contents = await csv.text();
    expect(contents).toContain(`"'=Тест, ""A"""`);
    for (const id of [current, historic, boundary]) expect(contents).toContain(id);
    const adminRows = (await (await get('administrator', '/export' + base)).text()).split('\r\n');
    expect(adminRows[0]).toMatch(/,"ip"$/);
    expect(adminRows.find(row => row.includes(historic))).toMatch(/,""$/);
    expect(adminRows.find(row => row.includes(current))).toMatch(/,"192\.0\.2\.1"$/);
    expect(contents).not.toMatch(/192\.0\.2|hidden-metadata|internal-only/);
    expect((await get('director', '/export' + base + '&limit=1')).status).toBe(400);
  });
  it('includes unclassified records without exposing arbitrary fields; director-only SQL policy and current BFF actor apply to detail, list and download', async () => {
    const custom = await get('director', '/' + unknown);
    expect(custom.status).toBe(200);
    expect(directorAuditDetailSchema.parse(await custom.json())).toMatchObject({
      action: 'unclassified',
      category: 'other',
      result: 'other',
      object: { type: 'unknown', id: null },
      changes: [],
    });
    const unclassifiedAdmin = directorAuditDetailSchema.parse(await (await get('administrator', '/' + unknown)).json());
    expect(unclassifiedAdmin).toMatchObject({ action: 'unclassified', before: null, after: null });
    for (const path of ['', '/' + current, '/export']) {
      expect((await get('director', path, 'stale')).status).toBe(409);
      // AUD-03 (delta v1.4): the administrator reads the same journal.
      for (const r of ROLES.filter((r) => r !== 'director' && r !== 'administrator')) expect((await get(r, path)).status, r + path).toBe(403);
      expect((await get('administrator', path)).status, 'administrator' + path).toBe(200);
    }
    await pool.query(
      "update policy_rule set effect='deny' where role='director' and action='audit.read' and data_class='e_administration'",
    );
    try {
      for (const path of ['', '/' + current, '/export']) expect((await get('director', path)).status).toBe(403);
    } finally {
      await pool.query(
        "update policy_rule set effect='allow' where role='director' and action='audit.read' and data_class='e_administration'",
      );
    }
  });
  it('AUD-03 (delta v1.4): the administrator gets the design categories, IP and sanitised before/after; both readers get the object name', async () => {
    const secretEvent = randomUUID();
    await app.query(
      "insert into audit_entries(id,user_id,organization_id,action,object_type,object_id,ip,diff) values($1,$2,$3,'account.blocked','account',$4,'192.0.2.44',$5)",
      [secretEvent, actors.administrator.id, actors.administrator.organizationId, actors.operator.id,
        JSON.stringify({
          before: { state: 'active', unlisted: 'fixture-private', status: { content: 'fixture-private' } },
          after: { state: 'blocked', nested: { content: 'fixture-private' }, rows: ['fixture-private'], status: 'fixture-private' },
        })],
    );
    const list = directorAuditPageSchema.parse(await (await get('administrator', '?kinds=users&objectId=' + actors.operator.id)).json());
    expect(list.items.map((x) => x.id)).toEqual([secretEvent]);
    expect(list.items[0]).toMatchObject({ kind: 'users', ip: '192.0.2.44', object: { type: 'account', name: 'Audit operator' } });
    const byObjectAndAction = directorAuditPageSchema.parse(await (await get(
      'administrator', '?q=' + encodeURIComponent('account.blocked Audit operator'),
    )).json());
    expect(byObjectAndAction.items.map((x) => x.id)).toContain(secretEvent);
    const detail = directorAuditDetailSchema.parse(await (await get('administrator', '/' + secretEvent)).json());
    expect(detail.before).toEqual({ state: 'active' });
    expect(detail.after).toEqual({ state: 'blocked' });
    const director = directorAuditDetailSchema.parse(await (await get('director', '/' + secretEvent)).json());
    // P1-08 (owner's decision 05.12.2026): the director's event card carries the IP and the same sanitised before/after.
    expect(director).toMatchObject({ ip: '192.0.2.44', before: { state: 'active' }, after: { state: 'blocked' } });
    expect(JSON.stringify(director)).not.toContain('fixture-private');
    // AUD-03: the general director reads the whole journal — the object's name too, as the administrator does.
    expect(director.object).toEqual({ type: 'account', id: actors.operator.id, name: 'Audit operator' });
    expect(director.changes).toEqual([{ field: 'state', before: 'active', after: 'blocked' }]);
    const directorList = directorAuditPageSchema.parse(await (await get('director', '?objectId=' + actors.operator.id)).json());
    expect(directorList.items.find((x) => x.id === secretEvent)).toMatchObject({ object: { type: 'account', name: 'Audit operator' } });
    expect(directorList.items.find((x) => x.id === secretEvent)).not.toHaveProperty('ip');
    const byName = directorAuditPageSchema.parse(await (await get('director', '?q=' + encodeURIComponent('account.blocked Audit operator'))).json());
    expect(byName.items.map((x) => x.id)).toContain(secretEvent);
    const csv = await (await get('administrator', '/export?kinds=users&objectId=' + actors.operator.id)).text();
    expect(csv).toContain('event_kind');
    expect(csv).toContain(secretEvent);
    expect(csv.split('\r\n')[0]).toMatch(/,"ip"$/);
    expect(csv.split('\r\n').find(line => line.includes(secretEvent))).toMatch(/,"192\.0\.2\.44"$/);
    const directorCsv = (await (await get('director', '/export?objectId=' + actors.operator.id)).text()).split('\r\n');
    expect(directorCsv[0]).toContain('"object_name"');
    expect(directorCsv[0]).not.toContain('event_kind');
    expect(directorCsv[0]).not.toContain('"ip"');
    expect(directorCsv.find((line) => line.includes(secretEvent))).toMatch(/"Audit operator"$/);
    expect(directorCsv.join('\n')).not.toContain('192.0.2.44');
    const filtered = '?objectId=' + actors.operator.id + '&q=192.0.2.44';
    for (const role of ['director','administrator'] as const) {
      const response = await get(role, filtered);
      expect(response.status).toBe(200);
      const page = directorAuditPageSchema.parse(await response.json());
      // P1-№9 (owner's decision 05.12.2026, P1-08: the director's card shows the IP): «Пользователь, объект или IP» finds the
      // event by its IP for both readers; the director's rows and CSV still carry no IP.
      const ids = [secretEvent];
      expect(page.items.map(r => r.id)).toEqual(ids);
      expect([page.total, page.summary.entries]).toEqual([ids.length, ids.length]);
      expect(page.facets.actions).toEqual(ids.length ? ['account.blocked'] : []);
      const exportResponse = await get(role, '/export' + filtered);
      expect(exportResponse.status).toBe(200);
      const contents = await exportResponse.text();
      expect(contents.includes(secretEvent)).toBe(true); // the same selection as the list
      expect(contents.includes('192.0.2.44')).toBe(role === 'administrator');
    }
    expect((await get('administrator', '?kinds=nothing')).status).toBe(400);
  });
  it('QA-18: admin identifies real event types and a request number, without revealing correspondence, keys, or new director fields', async () => {
    const secret = 'qa-private-sentinel';
    const org = actors.operator.organizationId;
    for (const [action, type, raw, visible] of [
      ['pull_api.revoked','api_access',{secret},{revoked:true}],
      ['agar_cdp.updated','agar_cdp_record',{before:{status:'requested'},after:{status:'shortlisted',execution_percent:'24.50',comment:secret},requestFingerprint:secret},{status:'shortlisted',executionPercent:24.5}],
      ['site_survey.updated','site_survey_record',{before:{result:'no'},after:{result:'yes',visit_started_on:'2026-11-01',comment:secret}},{inspectionPassed:true,startedOn:'2026-11-01'}],
      ['news.edit','news',{before:{state:'hidden'},after:{state:'published',titleChanged:true,version:2,body:secret}},{state:'published',titleChanged:true,version:2}],
    ] as const) {
      const event = randomUUID(), object = randomUUID();
      await app.query('insert into audit_entries(id,user_id,organization_id,action,object_type,object_id,outcome,diff) values($1,$2,$3,$4,$5,$6,\'ok\',$7)',
        [event,actors.administrator.id,org,action,type,object,JSON.stringify(raw)]);
      const admin = directorAuditDetailSchema.parse(await (await get('administrator','/'+event)).json());
      expect(admin.object.id).toBe(object); expect(admin.object.type).not.toBe('unknown'); expect(admin.after).toMatchObject(visible);
      expect(JSON.stringify(admin)).not.toContain(secret);
      if (type === 'site_survey_record' || type === 'agar_cdp_record') {
        const director = directorAuditDetailSchema.parse(await (await get('director','/'+event)).json());
        expect(director.object.type).toBe('unknown'); expect(director.after).toBeNull();
      }
    }
    const thread = (await pool.query("insert into portal_inquiry(origin,recipient,creator,operator_org,subject,anonymous,last_actor) values('operator','expert',$1,$2,$3,false,$1) returning id,number",
      [actors.operator.id,org,secret])).rows[0];
    const number = 'REQ-'+String(thread.number).padStart(4,'0'), event = randomUUID(), denied = randomUUID();
    for (const [id,outcome] of [[event,'ok'],[denied,'denied']])
      await app.query("insert into audit_entries(id,user_id,organization_id,action,object_type,object_id,outcome) values($1,$2,$3,'inquiry.created','inquiry',$4,$5)",
        [id,actors.operator.id,org,thread.id,outcome]);
    const search = directorAuditPageSchema.parse(await (await get('administrator','?q='+number)).json());
    expect(search.items.map(x=>x.id)).toContain(event); expect(search.items.map(x=>x.id)).not.toContain(denied);
    expect(search.items.find(x=>x.id===event)?.object.name).toBe(number); expect(JSON.stringify(search)).not.toContain(secret);
    expect((await app.query('select admin_audit_inquiry_number($1,$2) as n',[actors.director.id,event])).rows[0].n).toBeNull();
    expect((await app.query('select admin_audit_inquiry_number($1,$2) as n',[actors.administrator.id,randomUUID()])).rows[0].n).toBeNull();
    expect((await get('operator','?q='+number)).status).toBe(403);
    expect(directorAuditPageSchema.parse(await (await get('director','?q='+number)).json()).total).toBe(0);
    await expect(app.query('select subject from portal_inquiry limit 1')).rejects.toMatchObject({code:'42501'});
  });

  it('P1-08: five distinct subscription operations with their before/after; a refused call is an access event, not a subscription', async () => {
    const subscription = randomUUID(),
      op = actors.operator,
      ids = Object.fromEntries(['created', 'edited', 'paused', 'active', 'deleted', 'inactive', 'run', 'denied'].map((k) => [k, randomUUID()]));
    const write = (id: string, diff: object, extra: { objectType?: string; objectId?: string; outcome?: string; userId?: string } = {}) =>
      app.query(
        "insert into audit_entries(id,user_id,organization_id,action,object_type,object_id,outcome,ip,diff) values($1,$2,$3,'subscriptions.manage',$4,$5,$6,'192.0.2.80',$7)",
        [id, extra.userId ?? op.id, op.organizationId, extra.objectType ?? 'export_subscription', extra.objectId ?? subscription,
          extra.outcome ?? 'ok', JSON.stringify(diff)],
      );
    await write(ids.created!, { change: 'created', format: 'csv', period: 'weekly' });
    await write(ids.edited!, { change: 'edited', version: 2, before: { format: 'csv', period: 'weekly' }, after: { format: 'xlsx', period: 'weekly' },
      nameChanged: true, filtersChanged: false, name: 'fixture-private' });
    await write(ids.paused!, { change: 'paused' });
    await write(ids.active!, { change: 'active' });
    await write(ids.inactive!, { state: 'paused', reason: 'inactive_account' });
    await write(ids.deleted!, { change: 'deleted', before: { state: 'paused', format: 'csv', period: 'weekly', name: 'fixture-private' } });
    const earlierDeletion = randomUUID();
    await write(earlierDeletion, { change: 'deleted' });
    await write(ids.run!, { reason: 'render_failed' }, { objectType: 'subscription_run', objectId: randomUUID(), outcome: 'failed' });
    await write(ids.denied!, {}, { objectType: 'route', objectId: '/v1/catalog/subscriptions', outcome: 'denied', userId: actors.observer.id });
    const admin = directorAuditPageSchema.parse(await (await get('administrator', '?kinds=subscriptions&objectId=' + subscription + '&sort=oldest')).json());
    expect(admin.items.map((x) => [x.action, x.kind, x.ip])).toEqual([
      ['export_subscription.created', 'subscriptions', '192.0.2.80'],
      ['export_subscription.updated', 'subscriptions', '192.0.2.80'],
      ['export_subscription.paused', 'subscriptions', '192.0.2.80'],
      ['export_subscription.resumed', 'subscriptions', '192.0.2.80'],
      ['export_subscription.paused', 'subscriptions', '192.0.2.80'],
      ['export_subscription.deleted', 'subscriptions', '192.0.2.80'],
      ['export_subscription.deleted', 'subscriptions', '192.0.2.80'],
    ]);
    const sides = async (id: string) => {
      const d = directorAuditDetailSchema.parse(await (await get('administrator', '/' + id)).json());
      return [d.before, d.after];
    };
    expect(await sides(ids.created!)).toEqual([null, { state: 'active', format: 'csv', period: 'weekly' }]);
    expect(await sides(ids.edited!)).toEqual([
      { format: 'csv', period: 'weekly' },
      { format: 'xlsx', period: 'weekly', version: 2, nameChanged: true, filtersChanged: false },
    ]);
    expect(await sides(ids.paused!)).toEqual([{ state: 'active' }, { state: 'paused' }]);
    expect(await sides(ids.active!)).toEqual([{ state: 'paused' }, { state: 'active' }]);
    expect(await sides(ids.inactive!)).toEqual([{ state: 'active' }, { state: 'paused', reason: 'inactive_account' }]);
    // P1-08 (wave 2): a deletion keeps the previous state in «До», «После» is empty; an earlier row recorded none.
    expect(await sides(ids.deleted!)).toEqual([{ state: 'paused', format: 'csv', period: 'weekly' }, null]);
    expect(await sides(earlierDeletion)).toEqual([null, null]);
    expect(await sides(ids.run!)).toEqual([null, { reason: 'render_failed' }]);
    // P1-08 (owner's decision 05.12.2026): the director's card shows the IP and the applicable before/after — the same
    // sanitised fields as the administrator's, never the name or the selection.
    const director = directorAuditDetailSchema.parse(await (await get('director', '/' + ids.edited)).json());
    expect(director.action).toBe('export_subscription.updated');
    expect(director).toMatchObject({ ip: '192.0.2.80', before: { format: 'csv', period: 'weekly' },
      after: { format: 'xlsx', period: 'weekly', version: 2, nameChanged: true, filtersChanged: false } });
    expect(director.changes).toEqual([{ field: 'format', before: 'csv', after: 'xlsx' }]);
    const directorDeletion = directorAuditDetailSchema.parse(await (await get('director', '/' + ids.deleted)).json());
    expect(directorDeletion).toMatchObject({ ip: '192.0.2.80', before: { state: 'paused', format: 'csv', period: 'weekly' }, after: null });
    expect(JSON.stringify(directorDeletion)).not.toContain('fixture-private');
    // The director's list keeps no IP.
    const directorList = directorAuditPageSchema.parse(await (await get('director', '?objectId=' + subscription)).json());
    for (const item of directorList.items) expect(item).not.toHaveProperty('ip');
    expect(directorAuditDetailSchema.parse(await (await get('director', '/' + ids.paused)).json()).changes)
      .toEqual([{ field: 'state', before: 'active', after: 'paused' }]);
    // A refused page or API call is one access event of the session kind, with what it tried for the administrator.
    const kinds = directorAuditPageSchema.parse(await (await get('administrator', '?kinds=subscriptions')).json());
    expect(kinds.items.map((x) => x.id)).not.toContain(ids.denied);
    expect(kinds.items.find((x) => x.id === ids.run)).toMatchObject({ action: 'export_subscription.run', result: 'failed' });
    const denied = directorAuditDetailSchema.parse(await (await get('administrator', '/' + ids.denied)).json());
    expect(denied).toMatchObject({
      action: 'access.denied', category: 'access', kind: 'session', result: 'denied', object: { type: 'route', id: null },
      before: null, after: { requestedAction: 'subscriptions.manage' },
    });
    expect(directorAuditDetailSchema.parse(await (await get('director', '/' + ids.denied)).json())).toMatchObject({ action: 'access.denied', category: 'access' });
    const byAction = directorAuditPageSchema.parse(await (await get('director', '?actions=access.denied&userId=' + actors.observer.id)).json());
    expect(byAction.items.map((x) => x.id)).toEqual([ids.denied]);
    const csv = await (await get('administrator', '/export?objectId=' + subscription)).text();
    expect(csv).toContain('"export_subscription.resumed"');
    expect(csv).not.toContain('fixture-private');
    expect(csv).toContain('192.0.2.80');
  });
  it('pack 1, item 9: the technical migration record stays out of the director journal (rows, facets, card, CSV); IP is searchable', async () => {
    const technical = randomUUID();
    await app.query(
      "insert into audit_entries(id,action,object_type,object_id,outcome,ip,diff) values($1,'migration.import_retyped','dictionary',$2,'ok','192.0.2.91',$3)",
      [technical, randomUUID(), JSON.stringify({ from: 'temporary', to: 'workbook' })],
    );
    const director = directorAuditPageSchema.parse(await (await get('director', '?q=migration.import_retyped')).json());
    expect(director.items.map((x) => x.id)).not.toContain(technical);
    expect(director.items).toEqual([]);
    const whole = directorAuditPageSchema.parse(await (await get('director')).json());
    expect(whole.facets.actions).not.toContain('migration.import_retyped');
    expect((await get('director', '/' + technical)).status).toBe(404);
    expect(await (await get('director', '/export')).text()).not.toContain(technical);
    const admin = directorAuditPageSchema.parse(await (await get('administrator', '?actions=migration.import_retyped')).json());
    expect(admin.items.map((x) => x.id)).toEqual([technical]);
    // «Пользователь, объект или IP»: the director finds an event by its address (shown in the director's event card).
    const byIp = directorAuditPageSchema.parse(await (await get('director', '?q=192.0.2.44')).json());
    expect(byIp.items.length).toBeGreaterThan(0);
    expect(byIp.items.every((x) => !('ip' in x))).toBe(true);
  });
  it('projects the original from/to format used by account management and ignores unrecognised metadata', async () => {
    const event = randomUUID();
    await app.query("insert into audit_entries(id,action,object_type,object_id,diff) values($1,'account.role_changed','account',$2,$3)", [
      event, actors.expert.id, JSON.stringify({ from: 'expert', to: 'director', comment: 'fixture-private' }),
    ]);
    const detail = directorAuditDetailSchema.parse(await (await get('administrator', '/' + event)).json());
    expect(detail.before).toEqual({ role: 'expert' });
    expect(detail.after).toEqual({ role: 'director' });
  });
});
