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
  ) {
    return fetch(http.base + '/api/v1/operator/companies/' + company + '/work' + suffix, {
      method,
      headers: {
        origin: 'https://imbc.example.kz',
        cookie: 'imbc-session=' + actor,
        ...(body instanceof FormData ? {} : { 'content-type': 'application/json' }),
        ...(key ? { 'idempotency-key': key } : {}),
        ...(ctx ? { 'x-imbc-work-context': ctx } : {}),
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
      actorsBySession: { colleague, other },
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
    ).toBe(1);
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
  it('OPR-22–24: scopes existing work entries to the approved IMBC roles and preserves immutable notes', async () => {
    const notes = '/api/v1/profiles/' + profile + '/operator-activity';
    const input = { kind: 'note', text: 'Synthetic operator note', attachmentIds: [] };
    const note = workRowSchema.parse(await (await req('operator', '', 'POST', input, randomUUID())).json());
    const org = (await pool.query('select name from organizations where id=$1', [actors.operator!.organizationId])).rows[0].name;
    for (const actor of ['expert', 'director'] as const) {
      const response = await http.get(notes + '?kind=note', actor);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        items: [{ id: note.id, kind: 'note', date: note.date, text: input.text,
          authorName: actors.operator!.fullName, organizationName: org, attachments: [] }],
        hasMore: false,
      });
    }
    for (const actor of ['operator', 'manufacturer', 'observer', 'administrator'] as const)
      expect((await http.get(notes + '?kind=note', actor)).status).toBe(403);
    expect(await (await req('other')).json()).toMatchObject({ items: [] });
    expect((await req('operator', '/' + note.id, 'PATCH', { ...input, expectedVersion: 1 }, randomUUID())).status).toBe(400);
    expect((await req('colleague', '/' + note.id, 'DELETE', { expectedVersion: 1 }, randomUUID())).status).toBe(403);
    expect((await req('operator', '/' + note.id, 'DELETE', { expectedVersion: 1 }, randomUUID())).status).toBe(200);
    expect(await (await http.get(notes + '?kind=note', 'expert')).json()).toEqual({ items: [], hasMore: false });

    const bytes = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url)), form = new FormData();
    form.append('file', new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }), 'fixture.pdf');
    const attached = workFileSchema.parse(await (await req('operator', '/attachments', 'POST', form)).json());
    const visitInput = { kind: 'visit', date: '2020-02-12', text: 'Synthetic visit', attachmentIds: [attached.id] };
    const visit = workRowSchema.parse(await (await req('operator', '', 'POST', visitInput, randomUUID())).json());
    const response = await http.get(notes + '?kind=visit', 'expert');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ items: [{ id: visit.id, date: visitInput.date, attachments: [attached] }] });
    expect((await http.get(notes + '?kind=visit', 'director')).status).toBe(403);
    const attachmentUrl = notes + '/' + visit.id + '/attachments/' + attached.id;
    expect((await http.get(attachmentUrl, 'director')).status).toBe(403);
    const attachment = await http.get(attachmentUrl, 'expert');
    expect(attachment.status).toBe(200);
    expect(Buffer.from(await attachment.arrayBuffer())).toEqual(bytes);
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
    expect(await (await req('operator')).json()).toMatchObject({ cooperation: null, legacyPending: true });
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
  it('OPR-19/20 IMBC-16: confirmed public N follows SME decisions, never local marks or pending withdrawal', async () => {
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
    await mark(true);
    expect(await ownFilterMatches(1)).toBe(true);
    expect(await ownFilterMatches(2)).toBe(false);
    expect(await (await req('operator')).json()).toMatchObject({
      cooperation: true,
      review: { requested: true, confirmed: null, decision: 'waiting' },
    });
    expect(await rows()).toBe(1);
    await decideFor(actors.operator!, 'validated');
    expect(await rows()).toBe(2);
    expect(await (await req('operator')).json()).toMatchObject({
      review: { requested: true, confirmed: true, decision: 'validated' },
    });
    await mark(false);
    expect(await ownFilterMatches(2)).toBe(false);
    expect(await rows()).toBe(2);
    expect(await (await req('operator')).json()).toMatchObject({
      cooperation: false,
      review: { requested: false, confirmed: true, decision: 'waiting' },
    });
    await decideFor(actors.operator!, 'rejected');
    expect(await rows()).toBe(2);
    expect(await (await req('operator')).json()).toMatchObject({
      review: { requested: false, confirmed: true, decision: 'rejected' },
    });
    await mark(false);
    await decideFor(actors.operator!, 'validated');
    expect(await rows()).toBe(1);
    expect((await req('other')).status).toBe(200);
    expect(await (await req('other')).json()).toMatchObject({ items: [] });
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
