import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { catalogDownloadContext, portalInquiryDetailSchema, portalInquiryListSchema, ROLES } from '@imbc/contracts';
import { AuditService } from '../src/common/audit.service.js';
import { requestNoticeContext, renderRequestNotice } from '../src/notifications/request-notifications.js';
import type { NotifyJob } from '../src/notifications/enqueue.js';
import { loadDatabasePolicy, POLICY } from '../src/common/policy.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { PortalInquiriesController } from '../src/modules/operator-requests/thread-controller.js';
import { PortalInquiriesService } from '../src/modules/operator-requests/thread-service.js';
import { OperatorRequestsService } from '../src/modules/operator-requests/operator-requests.service.js';
import { InquiryContextGuard } from '../src/modules/operator-requests/thread-access.js';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { startHttp } from './support/http.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

// OPR-20 / GEN-08: only identity resolution is supplied by the harness. Cookies, HTTP, CSRF, persisted policy,
// application transactions, role grants, storage and strict response shapes run as in the product.
describe.skipIf(!process.env.TEST_DATABASE_URL)('OP-05 mailbox across HTTP sessions and PostgreSQL', () => {
  let pool: pg.Pool, appPool: pg.Pool, http: Awaited<ReturnType<typeof startHttp>>;
  const roleName = 'http_inquiry_' + randomUUID().replaceAll('-', '');
  let granted = false;
  let boss: PgBoss, runtimeDb: Database;
  const users: Partial<Record<AuthUser['role'], AuthUser>> = {};
  let colleague: AuthUser, other: AuthUser, producer: AuthUser, profileId: string;
  let historic: AuthUser, historicalSource: string;
  async function org(type: AuthUser['organizationType']) {
    if (type === 'imbc') {
      const existing = (await pool.query("select id from organizations where type='imbc'")).rows[0];
      if (existing) return existing.id as string;
    }
    return (
      await pool.query('insert into organizations(type,name)values($1,$2)returning id', [
        type,
        'Synthetic ' + randomUUID(),
      ])
    ).rows[0].id as string;
  }
  async function user(role: AuthUser['role'], organizationId: string): Promise<AuthUser> {
    const organizationType = ORGANIZATION_TYPE[role],
      email = randomUUID() + '@mailbox.local';
    const id = (
      await pool.query(
        "insert into user_accounts(organization_id,role,state,email,full_name)values($1,$2,'active',$3,$4)returning id",
        [organizationId, role, email, 'QA ' + role],
      )
    ).rows[0].id;
    return { id, role, organizationId, organizationType, email, locale: 'ru', fullName: 'QA ' + role };
  }
  function req(token: string, path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
    return fetch(http.base + '/api/v1/inquiries' + path, {
      method,
      headers: {
        origin: 'https://imbc.example.kz',
        cookie: 'imbc-session=' + token,
        'content-type': 'application/json',
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  beforeAll(async () => {
    pool = openTestPool('portal-mailbox-http');
    await resetDatabase(pool);
    await migrateThrough(pool, '0038_quarterly_lifecycle');
    const pre = await seedSubmissionProfile(pool);
    historic = await user('operator', await org('operator'));
    const legacyProfile = (await pool.query('select id from manufacturer_profiles where organization_id=$1', [pre.org]))
      .rows[0].id;
    historicalSource = (
      await pool.query(
        "insert into operator_requests(sender_id,operator_org_id,profile_id,section,free_text,state,reply,replied_at,created_at)values($1,$2,$3,'main',$4,'closed','A preserved archived reply','2026-01-03T09:10:11Z','2026-01-02T09:00:00Z')returning id",
        [historic.id, historic.organizationId, legacyProfile, ' '.repeat(270) + 'Archived enquiry'],
      )
    ).rows[0].id;
    await migrateThrough(pool);
    for (const role of ROLES) {
      users[role] = await user(role, await org(ORGANIZATION_TYPE[role]));
    }
    const seeded = await seedSubmissionProfile(pool);
    const workflow = await createVerifiedFixtureWorkflow(pool);
    try {
      await workflow.verify(seeded);
      await workflow.green(seeded);
    } finally {
      await workflow.close();
    }
    producer = seeded.actor;
    profileId = seeded.profile;
    colleague = await user('operator', users.operator!.organizationId);
    other = await user('operator', await org('operator'));
    await pool.query('CREATE ROLE ' + roleName + ' NOLOGIN');
    granted = true;
    await applyAppRoleGrants(pool, roleName);
    appPool = new pg.Pool({ ...pool.options, options: '-c role=' + roleName, application_name: 'op05-http-runtime' });
    const db = drizzle(appPool, { schema }) as Database,
      audit = new AuditService(db);
    runtimeDb = db;
    boss = new PgBoss({
      connectionString: process.env.TEST_DATABASE_URL!,
      schema: 'pgboss_auth_test',
      supervise: false,
      schedule: false,
    });
    await boss.start();
    await boss.createQueue('notify');
    await pool.query('grant usage on schema pgboss_auth_test to ' + roleName);
    await pool.query('grant select,insert,update on all tables in schema pgboss_auth_test to ' + roleName);
    const legacy = new OperatorRequestsService(appPool, audit, boss);
    http = await startHttp({
      controllers: [PortalInquiriesController],
      actors: users,
      actorsBySession: { colleague, other, producer, historic },
      providers: [
        InquiryContextGuard,
        { provide: POLICY, useValue: await loadDatabasePolicy(db) },
        { provide: PortalInquiriesService, useValue: new PortalInquiriesService(appPool, audit, legacy, boss) },
      ],
    });
  }, 90_000);
  afterAll(async () => {
    try {
      await http?.close();
      await appPool?.end();
      await boss?.stop();
      if (granted) {
        await pool.query('DROP OWNED BY ' + roleName);
        await pool.query('DROP ROLE ' + roleName);
      }
    } finally {
      await pool?.end();
    }
  });
  it('migrates a supported R1 reply through 0039 to the inbox without inventing its author, date or read receipt', async () => {
    const checked = await pool.query(
      'select t.id,t.last_actor as last,m.sender,m.sent_at::text as stamp from portal_inquiry t join portal_inquiry_message m on m.inquiry_id=t.id and m.legacy_reply where t.old_manufacturer=$1',
      [historicalSource],
    );
    expect(checked.rows).toHaveLength(1);
    expect(checked.rows[0]).toMatchObject({ last: null, sender: null });
    const id = checked.rows[0].id;
    const res = await req('historic', '/' + id);
    expect(res.status).toBe(200);
    const dto = portalInquiryDetailSchema.parse(await res.json());
    expect(dto.thread).toMatchObject({ subject: 'Archived enquiry', isRead: false, status: 'received_reply' });
    expect(dto.messages[1]).toMatchObject({
      authorName: null,
      senderRole: 'manufacturer',
      body: 'A preserved archived reply',
    });
    expect(new Date(dto.messages[1]!.sentAt).toISOString()).toBe('2026-01-03T09:10:11.000Z');
    expect(await (await req('historic', '/badge')).json()).toEqual({ unreadRepliedCount: 1 });
  });
  it('lets the operator and SME exchange messages, preserves personal reads, rejects a stale tab before writes', async () => {
    const key = randomUUID(),
      body = { subject: 'Fixture specification', body: 'Are dimensions available?', counterparty: 'imbc' };
    const h = { 'idempotency-key': key, 'x-imbc-inquiry-context': catalogDownloadContext(users.operator!) };
    expect((await req('colleague', '', 'POST', body, h)).status).toBe(409);
    const created = await req('operator', '', 'POST', body, h);
    expect(created.status).toBe(201);
    const x = portalInquiryDetailSchema.parse(await created.json()),
      id = x.thread.id;
    expect(x.thread.direction).toBe('outgoing');
    expect(x.messages.map((m) => m.body)).toEqual([body.body]);
    // A-24: the author's own outgoing message is not an unread incoming reply; nothing reaches their badge.
    expect(x.thread.isRead).toBe(true);
    expect(await (await req('operator', '/badge')).json()).toEqual({ unreadRepliedCount: 0 });
    const outgoing = portalInquiryListSchema.parse(await (await req('operator', '?direction=outgoing&q=Fixture')).json());
    expect(outgoing.items.find((i) => i.id === id)?.isRead).toBe(true);
    const again = await req('operator', '', 'POST', body, h);
    expect(portalInquiryDetailSchema.parse(await again.json()).thread.id).toBe(id);
    const inbox = portalInquiryListSchema.parse(await (await req('expert', '?direction=incoming&q=Fixture')).json());
    expect(inbox.items.map((i) => i.id)).toEqual([id]);
    const reply = await req(
      'expert',
      '/' + id + '/messages',
      'POST',
      { body: 'The drawing is ready.' },
      { 'idempotency-key': randomUUID() },
    );
    expect(reply.status).toBe(200);
    const poll = await req('operator', '/' + id);
    expect(poll.headers.get('cache-control')).toMatch(/no-store/);
    const answer = portalInquiryDetailSchema.parse(await poll.json());
    expect(answer.thread).toMatchObject({ id, status: 'received_reply', version: 2, isRead: false });
    expect(answer.messages.map((m) => m.body)).toEqual([body.body, 'The drawing is ready.']);
    expect(await (await req('operator', '/badge')).json()).toEqual({ unreadRepliedCount: 1 });
    const jobs = (
      await pool.query<{ data: NotifyJob }>(
        "select data from pgboss_auth_test.job where name='notify' and data->'related'->>'type'='portal_inquiry_message' order by created_on,id",
      )
    ).rows.map((x) => x.data);
    expect(jobs.map((j) => j.rule).sort()).toEqual(['NOT-07', 'NOT-08']);
    expect((await requestNoticeContext(runtimeDb, jobs[0]!)).id).toBe(jobs[0]!.related!.id);
    const first = jobs.find((j) => j.rule === 'NOT-07')!;
    const mail = await renderRequestNotice(
      runtimeDb,
      first,
      'en',
      { source: 'imbc_mailbox', email: 'service@imbc.local', accountId: null, languageAccountId: null },
      'https://portal.example',
    );
    expect(mail.text).toContain('https://portal.example/imbc/requests/inbox');
    await expect(requestNoticeContext(runtimeDb, { ...first, rule: 'NOT-13' })).rejects.toThrow();
    expect((await req('operator', '/' + id + '/read', 'PUT', { isRead: true, version: 1 })).status).toBe(409);
    expect((await req('operator', '/' + id + '/read', 'PUT', { isRead: true, version: 2 })).status).toBe(200);
    expect(portalInquiryDetailSchema.parse(await (await req('operator', '/' + id)).json()).thread.isRead).toBe(true);
    expect(portalInquiryDetailSchema.parse(await (await req('colleague', '/' + id)).json()).thread.isRead).toBe(false);
    expect((await req('other', '/' + id)).status).toBe(404);
    expect((await req('manufacturer', '/' + id)).status).toBe(404);
    for (const role of ['administrator', 'observer']) expect((await req(role, '/' + id)).status).toBe(403);
    // P1-02 (owner's decision 05.12.2026, instead of IMBC-18 read-only of 01.12.2026): the IMBC General Director has no
    // register and no correspondence — every read and write is 403 with a denial record, and no body leaves.
    // The HTTP stand records SessionGuard refusals in its audit stub (support/http.ts).
    const denials = async () => http.audit.record.mock.calls
      .filter(([e]) => (e as { userId?: string; outcome?: string }).userId === users.director!.id && (e as { outcome?: string }).outcome === 'denied').length;
    const deniedBefore = await denials();
    const read = await req('director', '/' + id);
    expect(read.status).toBe(403);
    expect(await read.text()).not.toContain('The drawing is ready.');
    expect((await req('director', '?q=Fixture')).status).toBe(403);
    expect((await req('director', '/badge')).status).toBe(403);
    const writes: (() => Promise<Response>)[] = [
      () => req('director', '', 'POST', body, { 'idempotency-key': randomUUID() }),
      () => req('director', '/' + id + '/messages', 'POST', { body: 'Refused' }, { 'idempotency-key': randomUUID() }),
      () => req('director', '/' + id + '/read', 'PUT', { isRead: true, version: 2 }),
      () => req('director', '/read-all', 'POST', { asOf: new Date().toISOString() }),
      () => req('director', '/recipients?kind=operator&q=QA'),
    ];
    for (const write of writes) expect((await write()).status).toBe(403);
    expect(await denials()).toBeGreaterThanOrEqual(deniedBefore + 3 + writes.length);
    expect(portalInquiryDetailSchema.parse(await (await req('operator', '/' + id)).json()).thread.version).toBe(2);
    expect((await req('operator', '?from=2026-12-01&to=2026-11-01')).status).toBe(400);
  });
  it('keeps an anonymous operator private across the maker inbox, captures actual contact recipients once and routes the answer to the owner', async () => {
    const payload = {
      counterparty: 'manufacturer',
      profileId,
      subject: 'Specification',
      body: 'Confirm dimensions',
      anonymous: true,
    };
    const opKey = randomUUID(),
      replyKey = randomUUID();
    const created = await req('operator', '', 'POST', payload, { 'idempotency-key': opKey });
    expect(created.status).toBe(201);
    const subject = portalInquiryDetailSchema.parse(await created.json()),
      id = subject.thread.id;
    const makerView = portalInquiryDetailSchema.parse(await (await req('producer', '/' + id)).json());
    expect(makerView.thread).toMatchObject({ anonymous: true, authorName: null, counterpartyName: null });
    expect(makerView.messages[0]?.authorName).toBeNull();
    expect(makerView.canReply).toBe(true);
    expect(subject.canReply).toBe(false);
    expect((await req('manufacturer', '/' + id)).status).toBe(404);
    const append = (actor: string, body: string, key = randomUUID()) =>
      req(actor, '/' + id + '/messages', 'POST', { body }, { 'idempotency-key': key });
    expect((await append('operator', 'A follow-up')).status).toBe(409);
    // P1-04 / roles-matrix 28.11: the SME may step into the dialogue before the reply; P1-02: the director has no thread.
    const smeBefore = portalInquiryDetailSchema.parse(await (await req('expert', '/' + id)).json());
    expect(smeBefore.canReply).toBe(true);
    expect((await req('director', '/' + id)).status).toBe(403);
    expect((await append('director', 'Director note')).status).toBe(403);
    expect((await append('expert', 'IMBC note before the reply')).status).toBe(200);
    expect(portalInquiryDetailSchema.parse(await (await req('producer', '/' + id)).json()).canReply).toBe(true);
    const response = await append('producer', 'Confirmed', replyKey);
    expect(response.status).toBe(200);
    expect(portalInquiryDetailSchema.parse(await response.json()).canReply).toBe(false);
    expect((await append('producer', 'Confirmed', replyKey)).status).toBe(200);
    expect((await append('producer', 'Second reply')).status).toBe(409);
    expect((await append('operator', 'A follow-up after a reply')).status).toBe(409);
    // P1-04: after the single reply the SME still comments; the thread stays answered and nobody else may write.
    expect(portalInquiryDetailSchema.parse(await (await req('expert', '/' + id)).json()).canReply).toBe(true);
    const comment = await append('expert', 'IMBC comment after the reply');
    expect(comment.status).toBe(200);
    const smeAfter = portalInquiryDetailSchema.parse(await comment.json());
    expect(smeAfter.thread.status).toBe('received_reply');
    expect(smeAfter.canReply).toBe(true);
    expect((await append('producer', 'Reply after the SME comment')).status).toBe(409);
    const got = portalInquiryDetailSchema.parse(await (await req('operator', '/' + id)).json());
    expect(got.messages.map((m) => m.body)).toEqual([
      'Confirm dimensions',
      'IMBC note before the reply',
      'Confirmed',
      'IMBC comment after the reply',
    ]);
    expect(got.messages.map((m) => m.senderRole)).toEqual(['operator', 'expert', 'manufacturer', 'expert']);
    // The maker sees the SME comments with their author; the anonymous operator stays hidden (OPR-28).
    const maker = portalInquiryDetailSchema.parse(await (await req('producer', '/' + id)).json());
    expect(maker.messages.map((m) => m.authorName)).toEqual([null, 'QA expert', producer.fullName, 'QA expert']);
    expect(maker.thread).toMatchObject({ anonymous: true, authorName: null, counterpartyName: null });
    // In-app copies of the SME comments: the operator author and the maker, one each; no email beyond NOT-13/NOT-14.
    const notices = (
      await pool.query<{ user_id: string; n: number }>(
        "select n.user_id,count(*)::int n from portal_notice n join portal_inquiry_message m on 'inquiry:'||m.id=n.dedup_key where m.inquiry_id=$1 and m.sender_role='expert' group by n.user_id",
        [id],
      )
    ).rows;
    expect(Object.fromEntries(notices.map((r) => [r.user_id, r.n]))).toEqual({
      [users.operator!.id]: 2,
      [producer.id]: 2,
    });
    const jobs = (
      await pool.query<{ data: NotifyJob }>(
        "select data from pgboss_auth_test.job where name='notify' and data->>'profileId'=$1 and data->'related'->>'type'='portal_inquiry_message'",
        [profileId],
      )
    ).rows.map((r) => r.data);
    expect(jobs.map((j) => j.rule).sort()).toEqual(['NOT-13', 'NOT-14']);
    const sent = jobs.find((j) => j.rule === 'NOT-13')!,
      returned = jobs.find((j) => j.rule === 'NOT-14')!;
    const ctx = await requestNoticeContext(runtimeDb, sent);
    expect(ctx.contacts.length).toBeGreaterThan(0);
    expect(ctx.contacts.every((c) => !c.email || c.email.endsWith('.local'))).toBe(true);
    expect(JSON.stringify(jobs)).not.toContain('@');
    expect(returned.accountId).toBe(users.operator!.id);
    const c = ctx.contacts.find((x) => x.email)!;
    const notice = await renderRequestNotice(
      runtimeDb,
      sent,
      'en',
      { source: 'contact', email: c.email!, accountId: null, languageAccountId: c.languageAccountId },
      'https://portal.example',
    );
    expect(notice.text).toContain('https://portal.example/manufacturer/requests/inbox');
    expect(notice.text).not.toContain(users.operator!.fullName);
  });
  it('delivers one deduplicated SME answer to the manufacturer who opened the thread',async()=>{
    const start=await req('producer','','POST',{counterparty:'imbc',subject:'Fixture: maker inquiry',body:'Please clarify'}, {'idempotency-key':randomUUID()});
    expect(start.status).toBe(201);
    const id=portalInquiryDetailSchema.parse(await start.json()).thread.id;
    const h={'idempotency-key':randomUUID()}, msg={body:'Fixture: IMBC reply'};
    for(let i=0;i<2;i++)expect((await req('expert','/'+id+'/messages','POST',msg,h)).status).toBe(200);
    const jobs=(await pool.query<{data:NotifyJob}>("select j.data from pgboss_auth_test.job j join portal_inquiry_message m on m.id::text=j.data->'related'->>'id' where j.name='notify' and m.inquiry_id=$1",[id])).rows;
    expect(jobs).toHaveLength(1); const job=jobs[0]!.data;
    expect(job).toMatchObject({rule:'NOT-08',accountId:producer.id});
    const {requestPersonRecipients,requestRecipientLanguage}=await import('../src/notifications/request-notifications.js');
    const recipients=await requestPersonRecipients(runtimeDb,job);
    expect(recipients.map(r=>r.accountId)).toEqual([producer.id]);
    const receiver=recipients[0]!;expect(await requestRecipientLanguage(runtimeDb,job,receiver)).not.toBeNull();
    const mail=await renderRequestNotice(runtimeDb,job,'ru',receiver,'https://portal.example');
    expect(mail.text).toContain('https://portal.example/manufacturer/requests?inquiry='+id);
    expect(mail.text).toContain(msg.body);
  });

});
