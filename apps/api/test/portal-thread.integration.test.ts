import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import {
  portalInquiryListQuerySchema as query,
  portalInquiryCreateSchema as create,
  portalInquiryDetailSchema,
  portalInquiryListSchema,
  ROLES,
} from '@imbc/contracts';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { withQueueTransaction, type QueueDb } from '../src/database/transaction.js';
import type { Database } from '../src/database/database.module.js';
import { AuditService } from '../src/common/audit.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { OperatorRequestsService } from '../src/modules/operator-requests/operator-requests.service.js';
import { inquiryStore as store } from '../src/modules/operator-requests/thread-store.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('OP-05 PostgreSQL mailbox', () => {
  let pool: pg.Pool,
    workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,
    legacy: OperatorRequestsService;
  const runtime = 'inquiry_' + randomUUID().replaceAll('-', '');
  let roleCreated = false;
  let operators: AuthUser[],
    manufacturer: AuthUser,
    expert: AuthUser,
    outsiderMfr: AuthUser,
    profile: string,
    otherProfile: string;
  const deniedActors: AuthUser[] = [];
  let director: AuthUser;
  let oldSource: string, oldThread: string, oldMfrSource: string;
  function run<T>(work: (tx: Database, q: QueueDb) => Promise<T>) {
    return withQueueTransaction(pool, async (tx, q) => {
      await tx.execute(sql`set local role ${sql.identifier(runtime)}`);
      return work(tx, q);
    });
  }
  const send = (role: AuthUser, p: Parameters<typeof create.parse>[0], key = randomUUID()) =>
    run((tx) => store.create(tx, role, create.parse(p), key));
  const post = (role: AuthUser, id: string, body: string, key = randomUUID(), files: string[] = []) =>
    run((tx, q) =>
      store.append(tx, role, id, { body, attachmentIds: files }, key, (v) =>
        legacy.answerInTransaction(tx, q, role, v.kind, v.id, { reply: body, expectedUpdatedAt: v.updatedAt }, key),
      ),
    );
  const list = (role: AuthUser, filter: Parameters<typeof query.parse>[0] = {}) =>
    run((tx) => store.list(tx, role, query.parse(filter))).then((v) => portalInquiryListSchema.parse(v));
  const detail = (role: AuthUser, id: string) =>
    run((tx) => store.detail(tx, role, id)).then((v) => portalInquiryDetailSchema.parse(v));
  const org = async (type: string) =>
    (await pool.query('insert into organizations(type,name) values($1,$2)returning id', [type, 'QA ' + randomUUID()]))
      .rows[0].id as string;
  async function account(role: AuthUser['role'], organizationId: string, label: string): Promise<AuthUser> {
    const email = randomUUID() + '@inquiry.local',
      organizationType = ORGANIZATION_TYPE[role],
      fullName = label;
    const { rows } = await pool.query(
      "insert into user_accounts(organization_id,role,state,email,full_name) values($1,$2,'active',$3,$4)returning id",
      [organizationId, role, email, fullName],
    );
    return { id: rows[0].id, organizationId, organizationType, role, email, fullName, locale: 'en' };
  }
  beforeAll(async () => {
    pool = openTestPool('portal-thread-test');
    await resetDatabase(pool);
    await migrateThrough(pool,'0038_quarterly_lifecycle');
    const historyOwner=await account('operator',await org('operator'),'Historic sender');
    await pool.query("insert into imbc_requests(sender_id,operator_org_id,subject,message,state) values($1,$2,'Closed no answer fixture','No reply','closed')",[historyOwner.id,historyOwner.organizationId]);
    await migrateThrough(pool, '0064_subscription_product_match');
    const m = await seedSubmissionProfile(pool),
      foreign = await seedSubmissionProfile(pool);
    profile = m.profile;
    otherProfile = foreign.profile;
    manufacturer = m.actor;
    outsiderMfr = foreign.actor;
    workflow = await createVerifiedFixtureWorkflow(pool);
    await workflow.verify(m);
    await workflow.green(m);
    expert = workflow.expert;
    const office = await org('operator');
    operators = [
      await account('operator', office, 'First private operator'),
      await account('operator', office, 'Second private operator'),
      await account('operator', await org('operator'), 'Unrelated operator'),
    ];
    // IMBC-18 / NOT-32: the IMBC General Director reads the mailbox; the administrator and observer do not.
    for (const role of ROLES.filter((r) => ['administrator', 'observer'].includes(r)))
      deniedActors.push(
        await account(role, role === 'observer' ? await org('observer') : expert.organizationId, 'Denied ' + role),
      );
    director = await account('director', expert.organizationId, 'Read-only director');
    legacy = new OperatorRequestsService(pool, new AuditService(workflow.db), workflow.boss);
    const old = (await legacy.create(
      operators[0]!,
      'imbc_request',
      { subject: 'R2 original', message: 'R2 body', profileId: null },
      randomUUID(),
    )) as { id: string };
    oldSource = old.id;
    oldMfrSource = (
      (await legacy.create(
        operators[0]!,
        'operator_request',
        { sectionKind: 'products', freeText: 'R2 anonymous original' },
        randomUUID(),
        profile,
      )) as { id: string }
    ).id;
    await migrateThrough(pool);
    await pool.query('create role ' + runtime);
    roleCreated = true;
    await applyAppRoleGrants(pool, runtime);
    // The disposable fixture owns its queue schema; grant only what sending the original R2 notice needs.
    await pool.query('grant usage on schema pgboss_auth_test to ' + runtime);
    await pool.query('grant select,insert on all tables in schema pgboss_auth_test to ' + runtime);
    oldThread = (await pool.query('select id from portal_inquiry where old_imbc=$1', [oldSource])).rows[0].id;
  }, 120_000);
  afterAll(async () => {
    try {
      await workflow?.close();
      if (roleCreated) await pool.query('drop owned by ' + runtime + '; drop role ' + runtime);
    } finally {
      await pool?.end();
    }
  });
  it('installs additive, separately protected correspondence without replacing historical R2 stores', async () => {
    const { rows } =
      await pool.query(`select to_regclass('public.portal_inquiry') is not null as threads,to_regclass('public.portal_inquiry_read') is not null as personal,
  to_regclass('public.imbc_request') is not null as imbc,to_regclass('public.operator_request_party') is not null as protected_party`);
    expect(rows[0]).toEqual({ threads: true, personal: true, imbc: true, protected_party: true });
    for (const table of [
      'portal_inquiry',
      'portal_inquiry_message',
      'portal_inquiry_read',
      'portal_inquiry_command',
      'portal_inquiry_attachment',
      'portal_inquiry_list_snapshot',
    ])
      expect(
        (await pool.query("select has_table_privilege($1,$2,'select,insert,update,delete') priv", [runtime, table]))
          .rows[0].priv,
      ).toBe(false);
  });
  it('backfills old ACL, projects old writes live, and routes the first recipient message through exactly one R2 audit and notice', async () => {
    expect((await detail(operators[0]!, oldThread)).messages.map((x) => x.body)).toEqual(['R2 body']);
    await expect(detail(operators[1]!, oldThread)).rejects.toMatchObject({ status: 404 });
    const fresh = (await legacy.create(
      operators[0]!,
      'imbc_request',
      { subject: 'Live R2', message: 'Live body', profileId: null },
      randomUUID(),
    )) as { id: string };
    expect((await list(operators[0]!, { q: 'Live R2' })).total).toBe(1);
    for (const [actor, source, thread, rule] of [
      [expert, oldSource, oldThread, 'NOT-08'],
      [
        manufacturer,
        oldMfrSource,
        (await pool.query('select id from portal_inquiry where old_manufacturer=$1', [oldMfrSource])).rows[0].id,
        'NOT-14',
      ],
    ] as const) {
      const key = randomUUID();
      const result = await post(actor, thread, 'First canonical answer', key);
      expect(result.messages.map((x) => x.body)).toEqual([expect.any(String), 'First canonical answer']);
      expect(result.thread.status).toBe('received_reply');
      const replay = await post(actor, thread, 'First canonical answer', key);
      expect(replay.messages.map((x) => x.id)).toEqual(result.messages.map((x) => x.id));
      if (actor === manufacturer) {
        await expect(post(actor, thread, 'One more')).rejects.toMatchObject({ status: 409 });
        expect((await detail(actor, thread)).canReply).toBe(false);
      } else {
        await post(actor, thread, 'One more');
      }
      expect((await detail(actor, thread)).messages.map((x) => x.body)).toEqual([
        expect.any(String),
        'First canonical answer',
        ...(actor === manufacturer ? [] : ['One more']),
      ]);
      expect(
        (
          await pool.query(
            `select count(*)::int n from request_notification_outbox n join request_operation op on op.id=n.operation_id where n.rule=$1 and coalesce(op.imbc_request_id,op.operator_request_id)=$2`,
            [rule, source],
          )
        ).rows[0].n,
      ).toBe(1);
    }
    const before = (await legacy.read(operators[0]!, 'imbc_request', 'operator', fresh.id)) as { updatedAt: string };
    await legacy.answer(
      expert,
      'imbc_request',
      fresh.id,
      { expectedUpdatedAt: before.updatedAt, reply: 'Answer via old client' },
      randomUUID(),
    );
    expect(
      (await detail(expert, (await list(expert, { q: 'Live R2' })).items[0]!.id)).messages.map((m) => m.body),
    ).toEqual(['Live body', 'Answer via old client']);
  });
  it('uses creation dates in Almaty, isolates staff direct conversations, and does not invent a reply for terminal archives', async()=>{
    const op=operators[0]!;
    const d=await send(op,{counterparty:'manufacturer',profileId:profile,subject:'Temporal direct subject',body:'First',anonymous:true});
    const e=await send(expert,{counterparty:'operator',operatorOrganizationId:op.organizationId,subject:'Temporal follow-up',body:'Next'});
    await pool.query("update portal_inquiry set created_at=$2,updated_at=$3 where id=$1",[d.thread.id,'2026-11-05T20:10:00Z','2026-11-09T20:10:00Z']);
    await pool.query("update portal_inquiry set created_at=$2,updated_at=$2 where id=$1",[e.thread.id,'2026-11-06T20:10:00Z']);
    expect((await list(expert,{q:'Temporal',from:'2026-11-06',to:'2026-11-06'})).items.map(r=>r.id)).toEqual([d.thread.id]);
    expect((await list(expert,{q:'Temporal',sort:'date',order:'asc'})).items.map(r=>r.id)).toEqual([d.thread.id,e.thread.id]);
    const direct=await list(expert,{q:'Temporal',direction:'direct'});expect(direct.items).toHaveLength(1);expect(direct.tabs.direct).toBe(1);
    expect(direct.items[0]).toMatchObject({direction:'direct',staffDirect:{operator:expect.any(String),manufacturer:expect.any(String)}});
    expect((await list(manufacturer,{q:'Temporal'})).items[0]).not.toHaveProperty('staffDirect');
    const archived=(await list(expert,{q:'Closed no answer fixture'}));expect(archived.items[0]?.status).toBe('closed_without_reply');
    expect(archived.kpis.waiting).toBe(0);expect(archived.kpis.replied).toBe(0);
    expect((await detail(expert,archived.items[0]!.id)).canReply).toBe(false);
    await expect(post(expert,archived.items[0]!.id,'This is terminal')).rejects.toMatchObject({status:409});
  });
  it('returns only delivery targets to an active SME and uses live profile and organization IDs', async()=>{
    const label=(await pool.query('select name from organizations where id=$1',[operators[0]!.organizationId])).rows[0].name;
    const lookup=(a:AuthUser,kind:'operator'|'manufacturer',q:string)=>run(tx=>store.recipients(tx,a,{kind,q}));
    expect((await lookup(expert,'operator',label)).items).toContainEqual({id:operators[0]!.organizationId,name:label});
    const manufacturerName=(await pool.query('select name from organizations where id=$1',[manufacturer.organizationId])).rows[0].name;
    expect((await lookup(expert,'manufacturer',manufacturerName)).items).toContainEqual({id:profile,name:manufacturerName});
    await expect(lookup(manufacturer,'operator',label)).rejects.toMatchObject({status:403});
  });
  it('scopes each normalized filter/facet, anonymizes files and sender, and rejects cross-tenant attachment or thread reads', async () => {
    const [op, op2, foreign] = operators as [AuthUser, AuthUser, AuthUser];
    const fid = randomUUID();
    const file = {
      id: fid,
      name: 'An identifying operator name.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 512,
      storageKey: randomUUID(),
      sha256: '1'.repeat(64),
    };
    await run((tx) => store.registerAttachment(tx, op, file));
    await expect(
      send(op2, { counterparty: 'imbc', subject: 'Wrong bind', body: 'Not my staged file', attachmentIds: [fid] }),
    ).rejects.toMatchObject({ status: 404 });
    const res = await send(op, {
      counterparty: 'manufacturer',
      profileId: profile,
      subject: 'Anonymous contact',
      body: 'A neutral question',
      anonymous: true,
      attachmentIds: [fid],
    });
    const id = res.thread.id;
    expect(res.thread.attachmentCount).toBe(1);
    expect((await detail(op2, id)).messages[0]?.attachments[0]?.name).toBe(file.name);
    const safe = await detail(manufacturer, id);
    expect(safe.thread).toMatchObject({ direction: 'incoming', authorName: null, counterpartyName: null });
    expect(safe.messages[0]).toMatchObject({ authorName: null, attachments: [{ name: 'attachment.pdf' }] });
    expect((await run((tx) => store.getAttachment(tx, manufacturer, id, fid))).name).toBe('attachment.pdf');
    for (const actor of [foreign, outsiderMfr]) {
      await expect(detail(actor, id)).rejects.toMatchObject({ status: 404 });
      await expect(run((tx) => store.getAttachment(tx, actor, id, fid))).rejects.toMatchObject({ status: 404 });
    }
    for (const actor of deniedActors) await expect(list(actor)).rejects.toMatchObject({ status: 403 });
    const secret = op.fullName!;
    expect((await list(manufacturer, { author: secret })).total).toBe(0);
    expect((await list(manufacturer, { q: secret })).total).toBe(0);
    expect((await list(manufacturer, { q: 'neutral question' })).items.map((t) => t.id)).toContain(id);
    expect((await list(manufacturer)).authors).not.toContain(secret);
    expect((await list(op2, { q: 'Anonymous contact' })).total).toBe(1);
    await expect(
      send(op, {
        counterparty: 'manufacturer',
        profileId: otherProfile,
        subject: 'Hidden company',
        body: 'Cannot initiate',
      }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(post(op, id, 'Rebind', randomUUID(), [fid])).rejects.toMatchObject({ status: 404 });
    // P1-04 / roles-matrix 28.11: the SME may comment in the dialogue; the manufacturer keeps its single reply.
    const sme = await post(expert, id, 'SME comment');
    expect(sme.thread.status).toBe('open');
    expect(sme.messages.at(-1)).toMatchObject({ senderRole: 'expert', body: 'SME comment' });
    const replyKey = randomUUID();
    const reply = await post(manufacturer, id, 'Recipient reply', replyKey);
    expect(reply.thread.status).toBe('received_reply');
    expect((await post(manufacturer, id, 'Recipient reply', replyKey)).messages).toEqual(reply.messages);
    await expect(post(manufacturer, id, 'One more without files')).rejects.toMatchObject({ status: 409 });
    await expect(post(manufacturer, id, 'One more with someone else’s file', randomUUID(), [fid]))
      .rejects.toMatchObject({ status: 404 });
    const r = await list(op, { q: 'Anonymous contact', status: 'open' });
    expect(r.total).toBe(0);
    expect(r.kpis.replied).toBe(1);
    expect(r.tabs.all).toBe(0);
  });
  it('P1-03: only the author discards an own unsent upload; a sent file, another author or a reader role cannot', async () => {
    const [op, op2] = operators as [AuthUser, AuthUser];
    const staged = (n: string) => ({
      id: randomUUID(), name: n + '.pdf', mimeType: 'application/pdf', sizeBytes: 64, storageKey: randomUUID(), sha256: '2'.repeat(64),
    });
    const kept = staged('Unsent draft'), sent = staged('Sent with the inquiry');
    await run((tx) => store.registerAttachment(tx, op, kept));
    await run((tx) => store.registerAttachment(tx, op, sent));
    // A colleague of the same organisation and the read-only director are refused; the row is untouched.
    await expect(run((tx) => store.discardAttachment(tx, op2, kept.id))).rejects.toMatchObject({ status: 404 });
    await expect(run((tx) => store.discardAttachment(tx, director, kept.id))).rejects.toMatchObject({ status: 403 });
    await send(op, { counterparty: 'imbc', subject: 'Bound file', body: 'Keep this file', attachmentIds: [sent.id] });
    await expect(run((tx) => store.discardAttachment(tx, op, sent.id))).rejects.toMatchObject({ status: 404 });
    expect(await run((tx) => store.discardAttachment(tx, op, kept.id))).toBe(kept.storageKey);
    await expect(run((tx) => store.discardAttachment(tx, op, kept.id))).rejects.toMatchObject({ status: 404 });
    const left = (await pool.query('select id from portal_inquiry_attachment where id=any($1::uuid[])', [[kept.id, sent.id]])).rows;
    expect(left).toEqual([{ id: sent.id }]);
    // A discarded upload can no longer be attached to a new inquiry.
    await expect(
      send(op, { counterparty: 'imbc', subject: 'Late bind', body: 'Discarded file', attachmentIds: [kept.id] }),
    ).rejects.toMatchObject({ status: 404 });
  });
  it('IMBC-18 / NOT-32: the IMBC General Director reads exactly the SME projection and every write is refused', async () => {
    const [op, , foreign] = operators as [AuthUser, AuthUser, AuthUser];
    const fid = randomUUID(),
      file = { id: fid, name: 'Oversight drawing.pdf', mimeType: 'application/pdf', sizeBytes: 256, storageKey: randomUUID(), sha256: '2'.repeat(64) };
    await run((tx) => store.registerAttachment(tx, op, file));
    const toMaker = (
      await send(op, { counterparty: 'manufacturer', profileId: profile, subject: 'Oversight maker thread', body: 'Operator question', anonymous: true, attachmentIds: [fid] })
    ).thread.id;
    await post(manufacturer, toMaker, 'Maker answer');
    const toImbc = (await send(op, { counterparty: 'imbc', subject: 'Oversight IMBC thread', body: 'Question for IMBC' })).thread.id;
    // The same rows, tabs, figures and facets as the SME; only the personal read state is the reader's own.
    const same = (l: Awaited<ReturnType<typeof list>>) => ({ ...l, asOf: null, unreadCount: null, unreadRepliedCount: null, items: l.items.map((i) => ({ ...i, isRead: null })) });
    for (const filter of [{ q: 'Oversight' }, { q: 'Oversight', direction: 'direct' }, { q: 'Oversight', status: 'received_reply' }, { type: 'diligence' }])
      expect(same(await list(director, filter))).toEqual(same(await list(expert, filter)));
    const view = await list(director, { q: 'Oversight' });
    expect(view.items.map((i) => i.id).sort()).toEqual([toMaker, toImbc].sort());
    expect(view.items.find((i) => i.id === toMaker)).toMatchObject({ direction: 'direct', status: 'received_reply', anonymous: true, staffDirect: { operator: expect.any(String), manufacturer: expect.any(String) } });
    expect(view.tabs.direct).toBe(1);
    for (const id of [toMaker, toImbc]) {
      const [mine, sme] = [await detail(director, id), await detail(expert, id)];
      expect(mine.messages).toEqual(sme.messages);
      expect({ ...mine.thread, isRead: null }).toEqual({ ...sme.thread, isRead: null });
      expect(mine.canReply).toBe(false);
    }
    expect((await detail(expert, toImbc)).canReply).toBe(true);
    expect((await detail(director, toMaker)).messages.map((m) => m.body)).toEqual(['Operator question', 'Maker answer']);
    expect(await run((tx) => store.getAttachment(tx, director, toMaker, fid))).toEqual(await run((tx) => store.getAttachment(tx, expert, toMaker, fid)));
    // Every write of the director is refused by SQL: create, reply, attachment, personal read marks, delivery targets.
    const forbidden = { status: 403 };
    await expect(send(director, { counterparty: 'operator', operatorOrganizationId: op.organizationId, subject: 'Not mine', body: 'Refused' })).rejects.toMatchObject(forbidden);
    await expect(post(director, toImbc, 'Refused reply')).rejects.toMatchObject(forbidden);
    await expect(run((tx) => store.registerAttachment(tx, director, { ...file, id: randomUUID(), storageKey: randomUUID() }))).rejects.toMatchObject(forbidden);
    await expect(run((tx) => store.markRead(tx, director, toImbc, { version: 1, isRead: true }))).rejects.toMatchObject(forbidden);
    await expect(run((tx) => store.readAll(tx, director, view.asOf))).rejects.toMatchObject(forbidden);
    await expect(run((tx) => store.recipients(tx, director, { kind: 'operator', q: 'QA' }))).rejects.toMatchObject(forbidden);
    const traces = (
      await pool.query(
        `select (select count(*)::int from portal_inquiry where creator=$1 or last_actor=$1) threads,(select count(*)::int from portal_inquiry_message where sender=$1) messages,
         (select count(*)::int from portal_inquiry_attachment where owner_id=$1) files,(select count(*)::int from portal_inquiry_read where user_id=$1) marks,
         (select count(*)::int from portal_inquiry_command where actor=$1) commands,(select count(*)::int from audit_entries where user_id=$1 and action like 'inquiry.%') audit`,
        [director.id],
      )
    ).rows[0];
    expect(traces).toEqual({ threads: 0, messages: 0, files: 0, marks: 0, commands: 0, audit: 0 });
    expect((await detail(expert, toImbc)).thread.version).toBe(1);
    // Neighbouring roles keep their previous audience: an unrelated operator and manufacturer see nothing, the observer is refused.
    for (const actor of [foreign, outsiderMfr]) {
      await expect(detail(actor, toMaker)).rejects.toMatchObject({ status: 404 });
      await expect(detail(actor, toImbc)).rejects.toMatchObject({ status: 404 });
      await expect(run((tx) => store.getAttachment(tx, actor, toMaker, fid))).rejects.toMatchObject({ status: 404 });
    }
    await expect(detail(manufacturer, toImbc)).rejects.toMatchObject({ status: 404 });
    for (const actor of deniedActors) {
      await expect(list(actor)).rejects.toMatchObject(forbidden);
      await expect(detail(actor, toMaker)).rejects.toMatchObject(forbidden);
    }
    // The read row alone opens nothing to a director outside IMBC.
    const stray = await account('director', await org('operator'), 'Director in a foreign organisation');
    await expect(list(stray)).rejects.toMatchObject(forbidden);
  });
  it('deduplicates concurrent writes, rejects changed keys, separates users and refuses stale read marks', async () => {
    const [op, op2] = operators as [AuthUser, AuthUser];
    const key = randomUUID(),
      input = { counterparty: 'imbc', subject: 'Concurrent create', body: 'First' };
    const [x, y] = await Promise.all([send(op, input, key), send(op, input, key)]);
    expect(x.thread.id).toBe(y.thread.id);
    await expect(send(op, { ...input, body: 'Different' }, key)).rejects.toMatchObject({ status: 409 });
    const id = x.thread.id,
      k = randomUUID();
    expect(
      (
        await pool.query("select count(*)::int n from audit_entries where object_id=$1 and action='inquiry.created'", [
          id,
        ])
      ).rows[0].n,
    ).toBe(1);
    await Promise.all([post(expert, id, 'First reply', k), post(expert, id, 'First reply', k)]);
    await expect(post(expert, id, 'Changed', k)).rejects.toMatchObject({ status: 409 });
    expect((await detail(op, id)).thread.version).toBe(2);
    await run((tx) => store.markRead(tx, op, id, { version: 2, isRead: true }));
    expect((await detail(op2, id)).thread.isRead).toBe(false);
    expect((await detail(op, id)).thread.isRead).toBe(true);
    await Promise.all([post(op, id, 'Concurrent A'), post(expert, id, 'Concurrent B')]);
    expect((await detail(op, id)).thread.version).toBe(4);
    const audit = (
      await pool.query("select diff from audit_entries where object_id=$1 and action='inquiry.message_added'", [id])
    ).rows;
    expect(audit).toHaveLength(3);
    expect(audit.map((e) => Object.keys(e.diff).sort())).toEqual(
      Array(3).fill(['attachmentCount', 'messageId', 'version']),
    );
    await expect(run((tx) => store.markRead(tx, op, id, { version: 2, isRead: true }))).rejects.toMatchObject({
      status: 409,
    });
  });
  it('never advertises or executes a reply after its SQL write authority is withdrawn', async () => {
    const op = operators[0]!;
    const d = await send(op, { counterparty: 'imbc', subject: 'Policy scope', body: 'Start' });
    const row = (await pool.query("delete from policy_rule where role='expert' and action='inquiry.write' returning *"))
      .rows[0]!;
    try {
      expect((await detail(expert, d.thread.id)).canReply).toBe(false);
      await expect(post(expert, d.thread.id, 'No current right')).rejects.toMatchObject({ status: 403 });
    } finally {
      await pool.query('insert into policy_rule select * from jsonb_populate_record(null::policy_rule,$1::jsonb)', [
        JSON.stringify(row),
      ]);
    }
  });
  it('dispatches the sealed native event once, after binding, and rolls back everything when event persistence fails', async () => {
    const [op] = operators as [AuthUser];
    const p = create.parse({ counterparty: 'imbc', subject: 'Transactional event', body: 'Secret body' }),
      k = randomUUID();
    const seen: { threadId: string; messageId: string }[] = [];
    await expect(
      run((tx) =>
        store.create(tx, op, p, k, async () => {
          throw new Error('fixture receipt failure');
        }),
      ),
    ).rejects.toThrow('fixture receipt failure');
    expect((await list(op, { q: 'Transactional event' })).total).toBe(0);
    const capture = async (e: (typeof seen)[number]) => {
      seen.push(e);
    };
    const d = await run((tx) => store.create(tx, op, p, k, capture));
    await run((tx) => store.create(tx, op, p, k, capture));
    const k2 = randomUUID(),
      reply = { body: 'Answer', attachmentIds: [] };
    const result = await run((tx) => store.append(tx, expert, d.thread.id, reply, k2, undefined, capture));
    await run((tx) => store.append(tx, expert, d.thread.id, reply, k2, undefined, capture));
    expect(seen).toEqual([d.messages[0], result.messages[1]].map((m) => ({ threadId: d.thread.id, messageId: m!.id })));
  });
  it('bulk mark excludes an append that starts before the list and commits afterwards and rejects another user’s cutoff', async () => {
    const [op, op2] = operators as [AuthUser, AuthUser];
    const { thread } = await send(expert, {
      counterparty: 'operator',
      operatorOrganizationId: op.organizationId,
      subject: 'Concurrent bulk',
      body: 'Start',
    });
    const initial = await list(op2);
    expect(initial.unreadCount).toBeGreaterThan(initial.unreadRepliedCount);
    let ack!: () => void, release!: () => void;
    const wrote = new Promise<void>((resolve) => {
      ack = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writing = run(async (tx) => {
      await store.append(tx, expert, thread.id, { body: 'Uncommitted new message', attachmentIds: [] }, randomUUID());
      ack();
      await gate;
    });
    let seen;
    try {
      await Promise.race([wrote, writing]);
      seen = await list(op);
      expect(seen.items.find((i) => i.id === thread.id)?.version).toBe(1);
    } finally {
      release();
      await writing;
    }
    await run((tx) => store.readAll(tx, op, seen!.asOf));
    expect((await detail(op, thread.id)).thread.isRead).toBe(false);
    await expect(run((tx) => store.readAll(tx, op2, seen!.asOf))).rejects.toMatchObject({ status: 409 });
  });
});
