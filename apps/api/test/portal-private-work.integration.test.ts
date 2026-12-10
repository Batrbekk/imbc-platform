import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { MemoryObjectStorage } from './support/memory-storage.js';
import { OperatorCooperationService } from '../src/modules/operator-cooperation/operator-cooperation.service.js';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ROLES,
  catalogPublicPageSchema,
  cooperationReviewsSchema,
  cooperationReviewMarkSchema,
  workFileSchema,
  workListSchema,
  workRowSchema,
  catalogDownloadContext,
} from '@imbc/contracts';
import { AuditService } from '../src/common/audit.service.js';
import { POLICY, loadDatabasePolicy } from '../src/common/policy.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { buffer } from 'node:stream/consumers';
import ExcelJS from 'exceljs';
import type { Env } from '../src/config/env.js';
import { PortalExportWorkspaceService } from '../src/modules/catalog/portal-export-workspace.service.js';
import { OperatorNotesService } from '../src/modules/operator-notes/operator-notes.service.js';
import { OperatorVisitsService } from '../src/modules/operator-visits/operator-visits.service.js';
import { CatalogDeliveryService } from '../src/modules/catalog/catalog-delivery.service.js';
import { CatalogDeliveryController } from '../src/modules/catalog/catalog-delivery.controller.js';
import { ExportSubscriptionExecutionService } from '../src/modules/catalog/export-subscription-execution.service.js';
import { ExportSubscriptionsService } from '../src/modules/catalog/export-subscriptions.service.js';
import { ExportSubscriptionDownloadService } from '../src/modules/catalog/export-subscription-download.service.js';
import { CatalogController } from '../src/modules/catalog/catalog.controller.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { OperatorCooperationReviewsController } from '../src/modules/operator-cooperation/operator-cooperation.controller.js';
import { PrivateWorkController, StaffOperatorActivityController } from '../src/modules/operator-private-work/controller.js';
import { PrivateWorkService } from '../src/modules/operator-private-work/service.js';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { startHttp } from './support/http.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('OP-03 private profile workspace over HTTP/PG', () => {
  let legacyNotes: OperatorNotesService, legacyVisits: OperatorVisitsService, workspace: PortalExportWorkspaceService;
  let legacy: OperatorCooperationService,
    worker: ExportSubscriptionExecutionService,
    subscriptions: ExportSubscriptionsService,
    download: ExportSubscriptionDownloadService;
  let pool: pg.Pool, runtime: pg.Pool, http: Awaited<ReturnType<typeof startHttp>>, profile: string, hidden: string;
  const actors: Partial<Record<AuthUser['role'], AuthUser>> = {},
    role = 'private_work_' + randomUUID().replaceAll('-', '');
  let granted = false,
    other: AuthUser,
    colleague: AuthUser;
  async function user(r: AuthUser['role'], orgId?: string) {
    const type = ORGANIZATION_TYPE[r];
    orgId ??=
      type === 'imbc'
        ? (await pool.query("select id from organizations where type='imbc'")).rows[0].id
        : (
            await pool.query('insert into organizations(type,name) values($1,$2) returning id', [
              type,
              'Fixture ' + randomUUID(),
            ])
          ).rows[0].id;
    const email = randomUUID() + '@unit.local',
      name = 'QA ' + r;
    const { id } = (
      await pool.query(
        "insert into user_accounts(organization_id,role,state,email,full_name) values($1,$2,'active',$3,$4) returning id",
        [orgId, r, email, name],
      )
    ).rows[0];
    return {
      id,
      organizationId: orgId!,
      role: r,
      organizationType: type,
      email,
      fullName: name,
      locale: 'ru',
    } as AuthUser;
  }
  function req(
    actor: string,
    suffix = '',
    method = 'GET',
    body?: unknown,
    key?: string,
    ctx?: string,
    company = profile,
    stages = true,
  ) {
    return fetch(http.base + '/api/v1/operator/companies/' + company + '/work' + suffix, {
      method,
      headers: {
        origin: 'https://imbc.example.kz',
        cookie: 'imbc-session=' + actor,
        ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }),
        ...(key ? { 'idempotency-key': key } : {}),
        ...(ctx ? { 'x-imbc-work-context': ctx } : {}),
        ...(stages ? { 'x-imbc-engagement-stages': '1' } : {}),
      },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    });
  }
  beforeAll(async () => {
    pool = openTestPool('portal-private-work');
    await resetDatabase(pool);
    await migrateThrough(pool);
    const major = (await pool.query('select organization_id from canonical_major_operator order by code')).rows;
    for (const r of ROLES) actors[r] = await user(r, r === 'operator' ? major[0].organization_id : undefined);
    colleague = await user('operator', actors.operator!.organizationId);
    other = await user('operator', major[1].organization_id);
    await pool.query('CREATE ROLE ' + role + ' NOLOGIN');
    granted = true;
    await applyAppRoleGrants(pool, role);
    runtime = new pg.Pool({ ...pool.options, options: '-c role=' + role });
    const db = drizzle(runtime, { schema }) as Database;
    const obj = new MemoryObjectStorage();
    const env = { S3_BUCKET_FILES: 'fixture' } as Env,
      audit = new AuditService(db),
      catalog = new CatalogService(db, {} as never, audit),
      delivery = new CatalogDeliveryService(db, audit, catalog, obj, env);
    workspace = new PortalExportWorkspaceService(db, audit, delivery, obj, env);
    legacyNotes = new OperatorNotesService(runtime, audit);
    legacyVisits = new OperatorVisitsService(runtime, audit);
    subscriptions = new ExportSubscriptionsService(db, audit);
    worker = new ExportSubscriptionExecutionService(db, audit, delivery, obj, env, {} as never);
    download = new ExportSubscriptionDownloadService(db, obj, env, audit);
    legacy = new OperatorCooperationService(runtime, new AuditService(db));
    http = await startHttp({
      controllers: [
        PrivateWorkController,
        StaffOperatorActivityController,
        CatalogDeliveryController,
        CatalogController,
        OperatorCooperationReviewsController,
      ],
      actors,
      actorsBySession: { colleague, other, outsider: await user('operator'), third: await user('operator', major[2].organization_id) },
      providers: [
        { provide: CatalogService, useValue: catalog },
        { provide: CatalogDeliveryService, useValue: delivery },
        { provide: OperatorCooperationService, useValue: legacy },
        { provide: POLICY, useValue: await loadDatabasePolicy(db) },
        {
          provide: PrivateWorkService,
          useValue: new PrivateWorkService(runtime, new AuditService(db), obj, { S3_BUCKET_FILES: 'fixture' }, legacy),
        },
      ],
    });
  }, 90000);
  beforeEach(async () => {
    const f = await seedSubmissionProfile(pool),
      flow = await createVerifiedFixtureWorkflow(pool);
    try {
      await flow.verify(f);
      await flow.green(f);
    } finally {
      await flow.close();
    }
    profile = f.profile;
    hidden = (await seedSubmissionProfile(pool)).profile;
  }, 90000);
  afterAll(async () => {
    try {
      await http?.close();
      await runtime?.end();
      if (granted) {
        await pool.query('DROP OWNED BY ' + role);
        await pool.query('DROP ROLE ' + role);
      }
    } finally {
      await pool?.end();
    }
  });
  it('shares only the stage and organisation code between the three canonical operators', async () => {
    const stages = ['none','avl','trial_orders','contract'] as const;
    const mark = await req('operator', '', 'POST', {kind:'cooperation',cooperation:'none',text:'Private author comment'}, randomUUID());
    expect(mark.status).toBe(201);
    const {id} = workRowSchema.parse(await mark.json());
    for (const [index, stage] of stages.entries()) {
      if (index) expect((await req('operator','/'+id,'PATCH',{kind:'cooperation',cooperation:stage,text:'Private author comment',expectedVersion:index},randomUUID())).status).toBe(200);
      for (const who of ['other','third']) {
        const data = workListSchema.parse(await (await req(who)).json());
        expect(data.items).toEqual([]);
        expect(data.peerMarks).toHaveLength(2);
        expect(data.peerMarks).toContainEqual({operator:'KPO',stage});
        expect(data.peerMarks!.every(m => Object.keys(m).length === 2)).toBe(true);
      }
    }
    const previousClient = workListSchema.parse(await (await req('operator', '', 'GET', undefined, undefined, undefined, profile, false)).json());
    expect(previousClient).not.toHaveProperty('peerMarks');
    expect(previousClient).not.toHaveProperty('engagementStage');
    expect(previousClient.items[0]).not.toHaveProperty('engagementStage');
    const oldEdit = await req('operator', '/'+id, 'PATCH', {kind:'cooperation', cooperation:true, expectedVersion:4}, randomUUID(), undefined, profile, false);
    expect(oldEdit.status).toBe(200);
    expect(await oldEdit.json()).not.toHaveProperty('engagementStage');
    expect(workListSchema.parse(await (await req('outsider')).json()).peerMarks).toEqual([]);
    expect((await req('outsider','','POST',{kind:'cooperation',cooperation:'contract',text:'Outsider'},randomUUID())).status).toBe(201);
    expect(workListSchema.parse(await (await req('other')).json()).peerMarks).toEqual([{operator:'KPO',stage:'contract'},{operator:'TCO',stage:'none'}]);
    expect((await req('other','/'+id,'DELETE',{expectedVersion:5},randomUUID())).status).toBe(404);
    expect((await req('operator','/'+id,'DELETE',{expectedVersion:5},randomUUID())).status).toBe(200);
    expect(workListSchema.parse(await (await req('other')).json()).peerMarks).toContainEqual({operator:'KPO',stage:'none'});
  });
  it('distinguishes tenant status from public approval; orders, replays and deletes only own records', async () => {
    for (const r of ROLES.filter((r) => r !== 'operator')) expect((await req(r)).status).toBe(403);
    expect((await req('operator', '', 'GET', undefined, undefined, undefined, hidden)).status).toBe(404);
    const org = actors.operator!.organizationId,
      ctx = catalogDownloadContext(actors.operator!);
    const initial = await (await req('operator')).json();
    expect(initial).toMatchObject({ cooperation: null, counts: { cooperation: 0, note: 0, visit: 0 }, items: [] });
    const b = { kind: 'cooperation', cooperation: true, text: 'Private synthetic note', attachmentIds: [] },
      k = randomUUID();
    expect((await req('colleague', '', 'POST', b, k, ctx)).status).toBe(409);
    const res = await req('operator', '', 'POST', b, k, ctx);
    expect(res.status).toBe(201);
    const row = workRowSchema.parse(await res.json());
    expect(row).toMatchObject({ kind: 'cooperation', own: true, version: 1, cooperation: true });
    expect(await (await req('operator', '', 'POST', b, k)).json()).toEqual(row);
    expect((await req('operator', '', 'POST', { ...b, text: 'different' }, k)).status).toBe(409);
    expect(await (await req('operator')).json()).toMatchObject({ cooperation: true, counts: { cooperation: 1 } });
    expect(await (await req('colleague')).json()).toMatchObject({ items: [{ id: row.id, own: false }] });
    expect(await (await req('other')).json()).toMatchObject({ cooperation: null, items: [] });
    const next = { ...b, cooperation: false, expectedVersion: 1 };
    expect((await req('other', '/' + row.id, 'PATCH', next, randomUUID())).status).toBe(404);
    expect((await req('colleague', '/' + row.id, 'PATCH', next, randomUUID())).status).toBe(403);
    expect((await req('operator', '/' + row.id, 'PATCH', next, randomUUID())).status).toBe(200);
    expect((await req('operator', '/' + row.id, 'PATCH', next, randomUUID())).status).toBe(409);
    expect(
      (
        await req(
          'operator',
          '',
          'POST',
          { kind: 'visit', date: '2999-01-01', text: '', attachmentIds: [] },
          randomUUID(),
        )
      ).status,
    ).toBe(400);
    expect(
      (await req('operator', '', 'POST', { kind: 'note', text: ' ', attachmentIds: [] }, randomUUID())).status,
    ).toBe(400);
    const dk = randomUUID();
    expect((await req('operator', '/' + row.id, 'DELETE', { expectedVersion: 2 }, dk)).status).toBe(200);
    expect((await req('operator', '/' + row.id, 'DELETE', { expectedVersion: 2 }, dk)).status).toBe(200);
    expect(await (await req('operator')).json()).toMatchObject({ cooperation: null, items: [] });
    expect(
      (
        await pool.query(
          'select count(*)::int n from works_with_mark where operator_organization_id=$1 and profile_id=$2',
          [org, profile],
        )
      ).rows[0].n,
      // P1-05 (owner's decision 05.12.2026): the own mark counts at once — no SME request is raised any more.
    ).toBe(0);
  });
  it('publishes an attached file only inside its active owning entry and tenant, verifies exact bytes and revokes on removal', async () => {
    const bytes = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url)),
      form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), 'fixture.pdf');
    const draft = await req('operator', '/attachments', 'POST', form);
    expect(draft.status).toBe(201);
    const f = workFileSchema.parse(await draft.json());
    const input = { kind: 'visit', date: '2020-02-12', text: 'Fixture file', attachmentIds: [f.id] };
    expect((await req('colleague', '', 'POST', input, randomUUID())).status).toBe(404);
    const first = await req('operator', '', 'POST', input, randomUUID());
    expect(first.status).toBe(201);
    const note = workRowSchema.parse(await first.json());
    expect(note.attachments).toEqual([f]);
    const path = '/' + note.id + '/attachments/' + f.id;
    expect((await req('other', path)).status).toBe(404);
    expect((await req('expert', path)).status).toBe(403);
    const file = await req('colleague', path);
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
    expect((await req('operator', '', 'POST', input, randomUUID())).status).toBe(404);
    expect(
      (await req('operator', '/' + note.id, 'PATCH', { ...input, attachmentIds: [], expectedVersion: 1 }, randomUUID()))
        .status,
    ).toBe(200);
    expect((await req('operator', path)).status).toBe(404);
    expect((await req('operator', '/' + note.id, 'PATCH', { ...input, expectedVersion: 2 }, randomUUID())).status).toBe(
      404,
    );
  });
  // P1-05 (owner's decision 05.12.2026, instead of OPR-22 «SME and director read» of 30.11.2026): notes and visits are
  // visible to the operator's own organisation only; every IMBC read is refused with a denial record.
  it('P1-05: notes and visits stay inside the operator organisation; only the author edits or deletes a note (P1-06)', async () => {
    const notes = '/api/v1/profiles/' + profile + '/operator-activity';
    const input = { kind: 'note', text: 'Synthetic operator note', attachmentIds: [] };
    const note = workRowSchema.parse(await (await req('operator', '', 'POST', input, randomUUID())).json());
    // The HTTP stand records SessionGuard refusals in its audit stub (support/http.ts).
    const denials = async (actor: AuthUser) => http.audit.record.mock.calls
      .filter(([e]) => (e as { userId?: string; outcome?: string }).userId === actor.id && (e as { outcome?: string }).outcome === 'denied').length;
    for (const actor of ['expert', 'director'] as const) {
      const before = await denials(actors[actor]!);
      const response = await http.get(notes + '?kind=note', actor);
      expect(response.status, actor).toBe(403);
      expect(await response.text()).not.toContain(input.text);
      expect(await denials(actors[actor]!), actor).toBe(before + 1);
    }
    for (const actor of ['operator', 'manufacturer', 'observer', 'administrator'] as const)
      expect((await http.get(notes + '?kind=note', actor)).status).toBe(403);
    expect(await (await req('other')).json()).toMatchObject({ items: [] });
    // P1-06: a colleague of the same organisation and another operator organisation cannot change the author's note.
    const edit = { ...input, text: 'Synthetic operator note, corrected', expectedVersion: 1 };
    expect((await req('colleague', '/' + note.id, 'PATCH', edit, randomUUID())).status).toBe(403);
    expect((await req('other', '/' + note.id, 'PATCH', edit, randomUUID())).status).toBe(404);
    expect((await req('operator', '/' + note.id, 'PATCH', { ...edit, kind: 'visit', date: '2020-02-12' }, randomUUID())).status).toBe(400);
    const edited = await req('operator', '/' + note.id, 'PATCH', edit, randomUUID());
    expect(edited.status).toBe(200);
    expect(workRowSchema.parse(await edited.json())).toMatchObject({ id: note.id, text: edit.text, version: 2, own: true });
    // After a reload the author and the colleague read the correction; the other organisation still sees nothing.
    const reread = async (actor: 'operator' | 'colleague') =>
      workListSchema.parse(await (await req(actor)).json()).items.find((i) => i.id === note.id);
    expect(await reread('operator')).toMatchObject({ text: edit.text, own: true });
    expect(await reread('colleague')).toMatchObject({ text: edit.text, own: false });
    expect(await (await req('other')).json()).toMatchObject({ items: [] });
    expect((await http.get(notes + '?kind=note', 'expert')).status).toBe(403);
    expect((await req('operator', '/' + note.id, 'PATCH', edit, randomUUID())).status).toBe(409);
    expect((await req('colleague', '/' + note.id, 'DELETE', { expectedVersion: 2 }, randomUUID())).status).toBe(403);
    expect((await req('operator', '/' + note.id, 'DELETE', { expectedVersion: 2 }, randomUUID())).status).toBe(200);


    const bytes = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url)), form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), 'fixture.pdf');
    const attached = workFileSchema.parse(await (await req('operator', '/attachments', 'POST', form)).json());
    const visitInput = { kind: 'visit', date: '2020-02-12', text: 'Synthetic visit', attachmentIds: [attached.id] };
    const visit = workRowSchema.parse(await (await req('operator', '', 'POST', visitInput, randomUUID())).json());
    // The visit, its file and the bytes are the operator organisation's: the author and a colleague read them.
    expect(workListSchema.parse(await (await req('colleague')).json()).items.find((i) => i.id === visit.id)).toMatchObject({ attachments: [attached] });
    const own = await req('colleague', '/' + visit.id + '/attachments/' + attached.id);
    expect(own.status).toBe(200);
    expect(Buffer.from(await own.arrayBuffer())).toEqual(bytes);
    for (const actor of ['expert', 'director', 'operator', 'manufacturer', 'observer', 'administrator'] as const)
      expect((await http.get(notes + '?kind=visit', actor)).status, actor).toBe(403);
    const attachmentUrl = notes + '/' + visit.id + '/attachments/' + attached.id;
    for (const actor of ['expert', 'director', 'manufacturer', 'observer', 'administrator'] as const)
      expect((await http.get(attachmentUrl, actor)).status, actor).toBe(403);
    expect((await req('other', '/' + visit.id + '/attachments/' + attached.id)).status).toBe(404);
    // Read only: the staff surface has no write routes, and the operator's own section stays closed to the director.
    for (const method of ['POST', 'PUT', 'DELETE'] as const)
      expect((await http.send(method, notes + (method === 'POST' ? '' : '/' + visit.id), 'director', {})).status, method).toBe(404);
    expect((await req('director', '', 'POST', visitInput, randomUUID())).status).toBe(403);
    expect((await req('director', '/' + visit.id, 'DELETE', { expectedVersion: 1 }, randomUUID())).status).toBe(403);
  });
  it('roles-matrix 28.11 «читает сводные показатели»: the director gets visit and note counts over the earlier pages and the new section, once each, without an audit event', async () => {
    const summary = '/api/v1/profiles/' + profile + '/operator-activity/summary';
    expect(await (await http.get(summary, 'director')).json()).toEqual({ visits: 0, notes: 0 });
    // Earlier pages: a visit mark and a note (one more note deleted); new section: a note and a visit (one more note deleted).
    await legacyVisits.create(other, profile, { visitedOn: '2026-11-20', fileId: null }, randomUUID());
    await legacyNotes.create(other, profile, { body: 'Synthetic earlier note' }, randomUUID());
    const gone = await legacyNotes.create(other, profile, { body: 'Synthetic removed note' }, randomUUID());
    await legacyNotes.delete(other, profile, gone.id, { expectedUpdatedAt: gone.updatedAt }, randomUUID());
    expect((await req('operator', '', 'POST', { kind: 'note', text: 'Synthetic new note', attachmentIds: [] }, randomUUID())).status).toBe(201);
    expect((await req('colleague', '', 'POST', { kind: 'visit', date: '2026-11-21', text: 'Synthetic new visit', attachmentIds: [] }, randomUUID())).status).toBe(201);
    const removed = workRowSchema.parse(await (await req('operator', '', 'POST', { kind: 'note', text: 'Synthetic removed', attachmentIds: [] }, randomUUID())).json());
    expect((await req('operator', '/' + removed.id, 'DELETE', { expectedVersion: removed.version }, randomUUID())).status).toBe(200);
    const journal = async () => Number((await pool.query('select count(*) from audit_entries')).rows[0].count);
    const before = await journal();
    const response = await http.get(summary, 'director');
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ visits: 2, notes: 2 });
    expect(text).not.toMatch(/Synthetic|QA operator/);
    // Reading the counts on every profile opening is not a journal event.
    expect(await journal()).toBe(before);
    // P1-05 (05.12.2026): the SME reads neither the records nor their counts.
    for (const actor of ['expert', 'operator', 'manufacturer', 'observer', 'administrator'] as const)
      expect((await http.get(summary, actor)).status, actor).toBe(403);
    expect((await http.get('/api/v1/profiles/' + randomUUID() + '/operator-activity/summary', 'director')).status).toBe(404);
  });
  it('uses the previous validated private baseline after deleting new entries; a waiting request never appears approved', async () => {
    const a = actors.operator!,
      e = actors.expert!,
      mark = await legacy.request(
        a,
        profile,
        { requested: true, expectedRequestId: null, expectedUpdatedAt: null },
        randomUUID(),
      );
    // Owner's decision 30.11.2026 (migration 0107): a request of the earlier page is the operator's own record in the
    // section; its personal value is shown at once, the official one still waits for IMBC (OPR-19/20).
    expect(await (await req('operator')).json()).toMatchObject({
      cooperation: true,
      legacyPending: true,
      review: { requested: true, confirmed: null, decision: 'waiting' },
    });
    const waiting = await legacy.read(e, profile, mark.id);
    await legacy.decide(
      e,
      profile,
      mark.id,
      {
        requestId: waiting.requestId,
        decision: 'validated',
        expectedDecision: waiting.decision,
        expectedDecidedAt: waiting.decidedAt,
      },
      randomUUID(),
    );
    expect(await (await req('operator')).json()).toMatchObject({ cooperation: true, legacyPending: false });
    const override = workRowSchema.parse(
      await (await req('operator', '', 'POST', { kind: 'cooperation', cooperation: false }, randomUUID())).json(),
    );
    expect(await (await req('operator')).json()).toMatchObject({ cooperation: false });
    expect((await legacy.own(a, profile)).mark?.confirmed).toBe(true);
    expect((await req('operator', '/' + override.id, 'DELETE', { expectedVersion: 1 }, randomUUID())).status).toBe(200);
    expect(await (await req('operator')).json()).toMatchObject({ cooperation: true });
  });
  // P1-05 (owner's decision 05.12.2026, instead of the SME pre-moderation of 29.11.2026): the public «N из 3» counts
  // the latest own cooperation entry of each major operator at once; without one, the earlier confirmed mark.
  it('P1-05 / OPR-19/20: the own mark of a major operator changes the public N at once and keeps it after a reread', async () => {
    const rows = async () => {
      const result = await http.get('/api/v1/catalog/search', 'observer');
      expect(result.status).toBe(200);
      const page = catalogPublicPageSchema.parse(await result.json());
      const r = page.items.find((x) => x.profileId === profile)!;
      expect(r).toBeDefined();
      expect(r).not.toHaveProperty('operatorOrganizationId');
      return r.worksWithCount;
    };
    const ownFilterMatches = async (n: number) => {
      const res = await http.get('/api/v1/catalog/search?work=cooperation&worksWith=' + n, 'operator');
      expect(res.status).toBe(200);
      return catalogPublicPageSchema.parse(await res.json()).items.some((row) => row.profileId === profile);
    };
    const reviews = '/api/v1/profiles/' + profile + '/operator-cooperation-reviews';
    async function decideFor(actor: AuthUser, decision: 'validated' | 'rejected') {
      const list = cooperationReviewsSchema.parse(await (await http.get(reviews, 'expert')).json()),
        m = list.items.find((v) => v.operatorOrganizationId === actor.organizationId)!;
      expect(m).toMatchObject({ pending: true });
      const res = await fetch(http.base + reviews + '/' + m.id + '/decision', {
        method: 'POST',
        headers: {
          cookie: 'imbc-session=expert',
          origin: 'https://imbc.example.kz',
          'content-type': 'application/json',
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({
          requestId: m.requestId,
          decision,
          expectedDecision: 'waiting',
          expectedDecidedAt: null,
        }),
      });
      expect(res.status).toBe(201);
      return cooperationReviewMarkSchema.parse(await res.json());
    }
    await legacy.request(
      other,
      profile,
      { requested: true, expectedRequestId: null, expectedUpdatedAt: null },
      randomUUID(),
    );
    await decideFor(other, 'validated');
    expect(await rows()).toBe(1);
    const mark = async (v: boolean) => {
      const r = await req(
        'operator',
        '',
        'POST',
        { kind: 'cooperation', cooperation: v, text: 'Private work', attachmentIds: [] },
        randomUUID(),
      );
      expect(r.status).toBe(201);
    };
    const raised = async () => Number((await pool.query(
      'select count(*) from works_with_mark where operator_organization_id=$1 and profile_id=$2', [actors.operator!.organizationId, profile])).rows[0].count);
    await mark(true);
    expect(await rows()).toBe(2);
    expect(await ownFilterMatches(2)).toBe(true);
    expect(await (await req('operator')).json()).toMatchObject({ cooperation: true, review: null });
    expect(await raised()).toBe(0);
    // The same number on a reread through the operator's own cooperation read (the page refreshes «N из 3» from it).
    expect((await legacy.own(actors.operator!, profile)).confirmedMajorCount).toBe(2);
    await mark(false);
    expect(await rows()).toBe(1);
    expect(await (await req('operator')).json()).toMatchObject({ cooperation: false });
    // Deleting the own entries returns to the earlier baseline (no confirmed mark of this operator): N stays 1.
    for (const item of workListSchema.parse(await (await req('operator')).json()).items)
      expect((await req('operator', '/' + item.id, 'DELETE', { expectedVersion: item.version }, randomUUID())).status).toBe(200);
    expect(await rows()).toBe(1);
    await mark(true);
    expect(await rows()).toBe(2);
    expect((await req('other')).status).toBe(200);
    // The other operator's request of the earlier page is its own cooperation record in the section (migration 0107).
    expect(await (await req('other')).json()).toMatchObject({
      items: [expect.objectContaining({ kind: 'cooperation', cooperation: true, own: true })],
    });
  });
  it('OP-02/OP-06 selects the same tenant’s work in search, CSV and a scheduled report, without private columns', async () => {
    const actor = actors.operator!,
      expected = { expectedAccountId: actor.id, expectedOrganizationId: actor.organizationId },
      secret = 'SYNTHETIC PRIVATE TEXT';
    const bin = (
      await pool.query(
        'select o.bin from manufacturer_profile p join organizations o on o.id=p.organization_id where p.id=$1',
        [profile],
      )
    ).rows[0].bin;
    const selected = async (token: string, kind: string) => {
      const r = await fetch(http.base + '/api/v1/catalog/search?q=' + bin + '&work=' + kind, {
        headers: { cookie: 'imbc-session=' + token },
      });
      expect(r.status).toBe(200);
      return catalogPublicPageSchema.parse(await r.json()).items.map((x) => x.profileId);
    };
    expect(await selected('operator', 'notes')).not.toContain(profile);
    const query = (role: string) =>
      fetch(http.base + '/api/v1/catalog/search?work=notes', { headers: { cookie: 'imbc-session=' + role } });
    for (const r of ['observer', 'expert', 'director', 'administrator']) expect((await query(r)).status).toBe(403);
    expect((await req('operator', '', 'POST', { kind: 'note', text: secret }, randomUUID())).status).toBe(201);
    expect(await selected('operator', 'notes')).toEqual([profile]);
    expect(await selected('colleague', 'notes')).toEqual([profile]);
    expect(await selected('other', 'notes')).toEqual([]);
    expect(await selected('operator', 'visits')).toEqual([]);
    expect(await selected('operator', 'notes,visits')).toEqual([profile]);
    const visit = await legacyVisits.create(other, profile, { visitedOn: '2026-11-20', fileId: null }, randomUUID());
    expect(visit.profileId).toBe(profile);
    expect(await selected('other', 'visits')).toEqual([profile]);
    expect(await selected('operator', 'visits')).toEqual([]);
    const old = await legacyNotes.create(other, profile, { body: secret }, randomUUID());
    expect(await selected('other', 'notes')).toEqual([profile]);
    await legacyNotes.delete(other, profile, old.id, { expectedUpdatedAt: old.updatedAt }, randomUUID());
    expect(await selected('other', 'notes')).toEqual([]);
    const filters = { q: bin, work: ['notes'] },
      preview = await http.send('POST', '/api/v1/catalog/exports/preview', 'operator', filters);
    expect(await preview.json()).toMatchObject({ profileCount: 1 });
    const exported = await http.send('POST', '/api/v1/catalog/exports', 'operator', { format: 'csv', filters });
    expect(exported.status).toBe(201);
    const csv = await exported.text();
    expect(csv).toContain(bin);
    expect(csv).not.toContain(secret);
    const xlsx = await http.send('POST', '/api/v1/catalog/exports', 'operator', { format: 'xlsx', filters });
    expect(xlsx.status).toBe(201);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await xlsx.arrayBuffer()) as never);
    const exportedCells = JSON.stringify(workbook.getWorksheet('Manufacturers')!.getSheetValues());
    expect(exportedCells).toContain(bin);
    expect(exportedCells).not.toContain(secret);
    const sub = await subscriptions.create(
      actor,
      { ...expected, name: 'Work selection', operationId: randomUUID(), format: 'csv', period: 'daily', filters },
      null,
    );
    expect(sub.filters).toMatchObject(filters);
    const edited = await workspace.edit(
      actor,
      sub.id,
      {
        ...expected,
        expectedVersion: 1,
        operationId: randomUUID(),
        name: 'Work selection',
        format: 'csv',
        period: 'daily',
        filters: { ...filters, work: ['visits', 'notes'] },
      },
      null,
    );
    expect(edited.filters.work).toEqual(['notes', 'visits']);
    const listing = await workspace.list(actor, { ...expected, lang: 'en', q: 'Notes' }, null);
    expect(listing.items[0]?.filterLabels?.work).toMatchObject({ notes: 'Notes', visits: 'Visits' });
    await pool.query(
      `with t as(select clock_timestamp()-interval '10 seconds' slot) update export_subscriptions set next_due_at=t.slot,created_at=t.slot-interval '24 hours' from t where id=$1`,
      [sub.id],
    );
    expect(await worker.runDue()).toMatchObject({ published: 1, failed: 0 });
    const history = (await subscriptions.runs(actor, sub.id, expected, null)).items[0]!;
    expect(history).toMatchObject({ outcome: 'success', rowCount: 1 });
    const file = await download.open(actor, history.file!.id, null, false);
    const contents = (await buffer(file.stream!)).toString('utf8');
    expect(contents).toContain(bin);
    expect(contents).not.toContain(secret);
    await pool.query(
      "update policy_rule set effect='deny' where role='operator' and action='operator_notes.read' and condition='owner'",
    );
    try {
      expect((await query('operator')).status).toBe(403);
      await expect(download.open(actor, history.file!.id, null, false)).rejects.toMatchObject({ status: 404 });
      expect((await subscriptions.runs(actor, sub.id, expected, null)).items).toHaveLength(0);
      expect((await workspace.history(actor, { ...expected, lang: 'en' }, null)).items).toHaveLength(0);
    } finally {
      await pool.query(
        "update policy_rule set effect='allow' where role='operator' and action='operator_notes.read' and condition='owner'",
      );
    }
  });
});
