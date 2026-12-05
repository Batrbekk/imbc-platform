import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES, workListSchema } from '@imbc/contracts';
import { AuditService } from '../src/common/audit.service.js';
import { POLICY, loadDatabasePolicy } from '../src/common/policy.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { OperatorCooperationService } from '../src/modules/operator-cooperation/operator-cooperation.service.js';
import { OperatorNotesService } from '../src/modules/operator-notes/operator-notes.service.js';
import { OperatorVisitsService } from '../src/modules/operator-visits/operator-visits.service.js';
import { PrivateWorkController, StaffOperatorActivityController } from '../src/modules/operator-private-work/controller.js';
import { PrivateWorkService } from '../src/modules/operator-private-work/service.js';
import { MemoryObjectStorage } from './support/memory-storage.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { startHttp } from './support/http.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

/**
 * Owner's decision 30.11.2026 (delta v1.4, item 8; OPR-19…22, IMBC-04, NFR-06): migration 0107 moves the earlier notes,
 * visits and cooperation requests of operators into «Работа с компанией». The database is built on the previous
 * release (0106), filled with synthetic records through the previous application's writers, then upgraded: the copy
 * is exact and single, rights stay as before, a replay adds nothing and the previous writers keep working.
 */
describe.skipIf(!process.env.TEST_DATABASE_URL)('Migration 0107: earlier operator records in the new section', () => {
  const role = 'work_migration_' + randomUUID().replaceAll('-', ''),
    storage = new MemoryObjectStorage(),
    actors: Partial<Record<AuthUser['role'], AuthUser>> = {},
    longNote = 'Synthetic long earlier note. '.repeat(110).trim(),
    bytes = readFileSync(new URL('./fixtures/files/sample.pdf', import.meta.url));
  let pool: pg.Pool, runtime: pg.Pool | undefined, granted = false, profile: string, colleague: AuthUser, other: AuthUser;
  let http: Awaited<ReturnType<typeof startHttp>>, notes: OperatorNotesService, visits: OperatorVisitsService;
  let cooperation: OperatorCooperationService;
  const ids: Record<'note' | 'removed' | 'long' | 'visit' | 'otherVisit' | 'request', string> = {} as never;
  type Snapshot = Record<string, { n: number; hash: string }>;
  let before: Snapshot, after: Snapshot, auditBefore: number;
  const earlierTables = ['operator_note', 'operator_note_operation', 'operator_visit_mark', 'operator_visit_operation',
    'works_with_mark', 'works_with_mark_change', 'file_object', 'file_version'];
  const snapshot = async () => {
    const out: Snapshot = {};
    for (const t of earlierTables)
      out[t] = (await pool.query(`select count(*)::int n,md5(coalesce(string_agg(to_jsonb(x)::text,',' order by to_jsonb(x)::text),'')) hash from ${t} x`)).rows[0];
    return out;
  };
  async function user(r: AuthUser['role'], orgId?: string): Promise<AuthUser> {
    const type = ORGANIZATION_TYPE[r];
    orgId ??= type === 'imbc'
      ? (await pool.query("select id from organizations where type='imbc'")).rows[0].id
      : (await pool.query('insert into organizations(type,name) values($1,$2) returning id', [type, 'Fixture ' + randomUUID()])).rows[0].id;
    const email = randomUUID() + '@migration.local', fullName = 'QA ' + r + ' ' + randomUUID().slice(0, 4);
    const { id } = (await pool.query(
      "insert into user_accounts(organization_id,role,state,email,full_name) values($1,$2,'active',$3,$4) returning id",
      [orgId, r, email, fullName],
    )).rows[0];
    return { id, organizationId: orgId!, role: r, organizationType: type, email, fullName, locale: 'ru' } as AuthUser;
  }
  /** A previous-release visit file: the same metadata the earlier upload wrote, bytes in the private bucket. */
  async function visitFile(owner: AuthUser) {
    const object = (await pool.query(
      "insert into file_object(organization_id,purpose,data_class) values($1,'operator_visit_file','d_operator') returning id",
      [owner.organizationId],
    )).rows[0].id as string;
    const key = randomUUID();
    await pool.query(
      `insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_verified_at,uploaded_by,storage_key)
       values($1,1,'visit-act.pdf',$2,'application/pdf','application/pdf',$3,now(),$4,$5)`,
      [object, bytes.length, createHash('sha256').update(bytes).digest('hex'), owner.id, key],
    );
    await storage.put('fixture', key, bytes, 'application/pdf');
    return object;
  }
  const work = (actor: string) =>
    fetch(http.base + '/api/v1/operator/companies/' + profile + '/work', {
      headers: { origin: 'https://imbc.example.kz', cookie: 'imbc-session=' + actor },
    });
  const staff = (actor: AuthUser['role'], kind: 'note' | 'visit') => http.get('/api/v1/profiles/' + profile + '/operator-activity?kind=' + kind, actor);
  const entries = async () => (await pool.query(
    `select e.id,e.kind,e.author_user_id author,e.operator_organization_id org,e.event_date::text as day,e.body,e.created_at,e.deleted_at,
     e.cooperation_value value,e.migrated_from as source,e.migrated_from_id source_id from operator_relation_entries e order by e.created_at,e.id`,
  )).rows;

  beforeAll(async () => {
    pool = openTestPool('operator-work-migration');
    await resetDatabase(pool);
    await migrateThrough(pool, '0106_organization_soft_delete');
    const major = (await pool.query('select organization_id from canonical_major_operator order by code')).rows;
    for (const r of ROLES) actors[r] = await user(r, r === 'operator' ? major[0].organization_id : undefined);
    colleague = await user('operator', actors.operator!.organizationId);
    other = await user('operator', major[1].organization_id);
    const seeded = await seedSubmissionProfile(pool), flow = await createVerifiedFixtureWorkflow(pool);
    try {
      await flow.verify(seeded);
      await flow.green(seeded);
    } finally {
      await flow.close();
    }
    profile = seeded.profile;
    await pool.query('create role ' + role + ' nologin');
    granted = true;
    await applyAppRoleGrants(pool, role);
    runtime = new pg.Pool({ ...pool.options, options: '-c role=' + role });
    const audit = new AuditService(drizzle(runtime, { schema }) as Database);
    notes = new OperatorNotesService(runtime, audit);
    visits = new OperatorVisitsService(runtime, audit);
    cooperation = new OperatorCooperationService(runtime, audit);
    // The previous application writes its pages on the previous schema.
    ids.note = (await notes.create(actors.operator!, profile, { body: 'Synthetic earlier note' }, randomUUID())).id;
    const removed = await notes.create(colleague, profile, { body: 'Synthetic earlier removed note' }, randomUUID());
    await notes.delete(colleague, profile, removed.id, { expectedUpdatedAt: removed.updatedAt }, randomUUID());
    ids.removed = removed.id;
    ids.long = (await notes.create(actors.operator!, profile, { body: longNote }, randomUUID())).id;
    const visit = await visits.create(actors.operator!, profile, { visitedOn: '2026-11-02', fileId: await visitFile(actors.operator!) }, randomUUID());
    ids.visit = visit.id;
    await visits.decide(actors.expert!, profile, visit.id, { decision: 'validated', expectedDecision: 'waiting', expectedDecidedAt: null }, randomUUID());
    ids.otherVisit = (await visits.create(other, profile, { visitedOn: '2026-11-03', fileId: null }, randomUUID())).id;
    const mark = await cooperation.request(actors.operator!, profile, { requested: true, expectedRequestId: null, expectedUpdatedAt: null }, randomUUID());
    ids.request = mark.id;
    const waiting = await cooperation.read(actors.expert!, profile, mark.id);
    await cooperation.decide(actors.expert!, profile, mark.id, {
      requestId: waiting.requestId, decision: 'validated', expectedDecision: waiting.decision, expectedDecidedAt: waiting.decidedAt,
    }, randomUUID());
    expect((await pool.query('select count(*)::int n from operator_relation_entries')).rows[0].n).toBe(0);
    before = await snapshot();
    auditBefore = (await pool.query('select count(*)::int n from audit_entries')).rows[0].n;
    await migrateThrough(pool);
    after = await snapshot();
    await applyAppRoleGrants(pool, role);
    const db = drizzle(runtime, { schema }) as Database;
    http = await startHttp({
      controllers: [PrivateWorkController, StaffOperatorActivityController],
      actors,
      actorsBySession: { colleague, other },
      providers: [
        { provide: OperatorCooperationService, useValue: cooperation },
        { provide: POLICY, useValue: await loadDatabasePolicy(db) },
        { provide: PrivateWorkService, useValue: new PrivateWorkService(runtime, new AuditService(db), storage, { S3_BUCKET_FILES: 'fixture' }, cooperation) },
      ],
    });
  }, 180000);
  afterAll(async () => {
    try {
      await http?.close();
      await runtime?.end();
      if (granted) {
        await pool.query('drop owned by ' + role);
        await pool.query('drop role ' + role);
      }
    } finally {
      await pool?.end();
    }
  });

  it('moves each earlier record once with its author, organisation, date, file and deletion; the earlier tables stay as they were', async () => {
    expect(after).toEqual(before);
    const rows = await entries();
    expect(rows.map((r) => [r.source, r.source_id]).sort()).toEqual(
      [['operator_note', ids.note], ['operator_note', ids.removed], ['operator_note', ids.long], ['operator_visit_mark', ids.visit],
        ['operator_visit_mark', ids.otherVisit], ['works_with_mark_change', expect.any(String)]].sort(),
    );
    const source = (await pool.query(`select n.id,n.author_id author,n.operator_organization_id org,n.body,n.created_at,n.deleted_at,
      (n.created_at at time zone 'Asia/Almaty')::date::text as day from operator_note n`)).rows;
    for (const n of source)
      expect(rows.find((r) => r.source_id === n.id)).toMatchObject({
        kind: 'note', author: n.author, org: n.org, body: n.body, day: n.day, created_at: n.created_at, deleted_at: n.deleted_at,
      });
    expect(rows.find((r) => r.source_id === ids.removed)?.deleted_at).not.toBeNull();
    expect(rows.find((r) => r.source_id === ids.long)?.body).toBe(longNote);
    const marks = (await pool.query('select id,recorded_by author,operator_organization_id org,visited_on::text as day,recorded_at from operator_visit_mark')).rows;
    for (const m of marks)
      expect(rows.find((r) => r.source_id === m.id)).toMatchObject({ kind: 'visit', author: m.author, org: m.org, day: m.day, created_at: m.recorded_at, body: '' });
    const change = (await pool.query("select id,actor_id,operator_organization_id org,recorded_at from works_with_mark_change where action='works_with.requested'")).rows;
    expect(change).toHaveLength(1);
    expect(rows.find((r) => r.source === 'works_with_mark_change')).toMatchObject({
      kind: 'cooperation', value: true, author: change[0].actor_id, org: change[0].org, created_at: change[0].recorded_at, source_id: change[0].id,
    });
    // The file stays the same private object: same name, size, digest and storage key as the earlier upload.
    const file = (await pool.query(`select f.name,f.media_type,f.size_bytes,f.digest,f.storage_key,f.uploader,v.storage_key original,v.checksum
      from operator_relation_files f join operator_relation_entries e on e.id=f.entry_id
      join operator_visit_mark m on m.id=e.migrated_from_id join file_version v on v.id=m.file_version_id`)).rows;
    expect(file).toEqual([expect.objectContaining({ name: 'visit-act.pdf', media_type: 'application/pdf', size_bytes: bytes.length, uploader: actors.operator!.id })]);
    expect(file[0].storage_key).toBe(file[0].original);
    expect(file[0].digest).toBe(file[0].checksum);
    // The transfer is in the journal, once per record, by the system and next to the original history.
    const journal = (await pool.query("select user_id,organization_id,object_id,diff from audit_entries where action='operator_work.migrated'")).rows;
    expect(journal).toHaveLength(6);
    expect(journal.every((j) => j.user_id === null && rows.some((r) => r.id === j.object_id && r.org === j.organization_id))).toBe(true);
    expect((await pool.query('select count(*)::int n from audit_entries')).rows[0].n).toBe(auditBefore + 6);
  });

  it('is idempotent: a replay of the migrator and of the transfer adds nothing', async () => {
    const rows = await entries(), files = (await pool.query('select count(*)::int n from operator_relation_files')).rows[0].n,
      journal = (await pool.query('select count(*)::int n from audit_entries')).rows[0].n;
    await migrateThrough(pool);
    for (const [t, id] of [['operator_note', ids.note], ['operator_note', ids.removed], ['operator_visit_mark', ids.visit]] as const)
      await pool.query('select operator_work_absorb($1,$2,true)', [t, id]);
    await pool.query("select operator_work_absorb('works_with_mark_change',id,true) from works_with_mark_change");
    expect(await entries()).toEqual(rows);
    expect((await pool.query('select count(*)::int n from operator_relation_files')).rows[0].n).toBe(files);
    expect((await pool.query('select count(*)::int n from audit_entries')).rows[0].n).toBe(journal);
    // The runtime cannot run the transfer itself or rewrite the «перенесено из» link.
    await expect(runtime!.query("select operator_work_absorb('operator_note',$1,true)", [ids.note])).rejects.toMatchObject({ code: '42501' });
    await expect(runtime!.query("update operator_relation_entries set migrated_from_id=gen_random_uuid() where id=$1", [rows[0].id]))
      .rejects.toMatchObject({ code: '42501' });
  });

  it('OPR-22, OPR-21, OPR-19: the operator organisation sees its moved records; another operator does not', async () => {
    const own = workListSchema.parse(await (await work('operator')).json());
    expect(own.counts).toEqual({ cooperation: 1, visit: 1, note: 2 });
    expect(own.items.find((i) => i.kind === 'note' && i.text === 'Synthetic earlier note')).toMatchObject({ own: true, version: 1 });
    expect(own.items.find((i) => i.kind === 'note' && i.text === longNote)).toBeDefined();
    expect(own.items.some((i) => i.text === 'Synthetic earlier removed note')).toBe(false);
    expect(own.items.find((i) => i.kind === 'visit')).toMatchObject({
      date: '2026-11-02', authorName: actors.operator!.fullName,
      attachments: [expect.objectContaining({ name: 'visit-act.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length })],
    });
    // The cooperation request keeps its status: validated by IMBC on the canonical mark.
    expect(own).toMatchObject({ cooperation: true, legacyPending: false, review: { requested: true, confirmed: true, decision: 'validated' } });
    const mate = workListSchema.parse(await (await work('colleague')).json());
    expect(mate.items.map((i) => i.id).sort()).toEqual(own.items.map((i) => i.id).sort());
    expect(mate.items.every((i) => !i.own)).toBe(true);
    const foreign = workListSchema.parse(await (await work('other')).json());
    expect(foreign.items.map((i) => [i.kind, i.date])).toEqual([['visit', '2026-11-03']]);
    expect(foreign.items.some((i) => own.items.some((o) => o.id === i.id))).toBe(false);
    for (const r of ROLES.filter((r) => r !== 'operator')) expect((await work(r)).status, r).toBe(403);
  });

  // P1-05 (owner's decision 05.12.2026, instead of OPR-22 «SME and director read» of 30.11.2026): the moved notes and
  // visits are the operator organisation's only — the author and the colleagues read them, no other role does.
  it('P1-05: moved notes and visits are read inside the operator organisation only; IMBC and other roles are refused', async () => {
    const own = workListSchema.parse(await (await work('colleague')).json());
    expect(own.items.filter((i) => i.kind === 'note').map((i) => i.text).sort()).toEqual([longNote, 'Synthetic earlier note'].sort());
    expect(own.items.filter((i) => i.kind === 'visit').map((i) => i.date)).toEqual(['2026-11-02']);
    // The visit of another operator organisation stays with it.
    expect(workListSchema.parse(await (await work('other')).json()).items.map((i) => [i.kind, i.date])).toEqual([['visit', '2026-11-03']]);
    for (const actor of ['expert', 'director', 'operator', 'manufacturer', 'observer', 'administrator'] as const) {
      expect((await staff(actor, 'note')).status, actor).toBe(403);
      expect((await staff(actor, 'visit')).status, actor).toBe(403);
    }
  });

  it('the moved visit file is served from its original object to the operator organisation only (P1-05)', async () => {
    const own = workListSchema.parse(await (await work('operator')).json()),
      visit = own.items.find((i) => i.kind === 'visit')!, file = visit.attachments[0]!;
    const operatorPath = '/api/v1/operator/companies/' + profile + '/work/' + visit.id + '/attachments/' + file.id,
      staffPath = '/api/v1/profiles/' + profile + '/operator-activity/' + visit.id + '/attachments/' + file.id;
    for (const actor of ['operator', 'colleague']) {
      const r = await fetch(http.base + operatorPath, { headers: { cookie: 'imbc-session=' + actor } });
      expect(r.status, actor).toBe(200);
      expect(Buffer.from(await r.arrayBuffer())).toEqual(bytes);
    }
    expect((await fetch(http.base + operatorPath, { headers: { cookie: 'imbc-session=other' } })).status).toBe(404);
    for (const actor of ['expert', 'director', 'manufacturer', 'observer', 'administrator'] as const) expect((await http.get(staffPath, actor)).status, actor).toBe(403);
  });

  it('the director’s «Взаимодействия» count each record once and follow a deletion in the new section', async () => {
    const summary = '/api/v1/profiles/' + profile + '/operator-activity/summary';
    expect(await (await http.get(summary, 'director')).json()).toEqual({ visits: 2, notes: 2 });
    // P1-05 (05.12.2026): the counts are the director's «сводные показатели» only.
    expect((await http.get(summary, 'expert')).status).toBe(403);
    const own = workListSchema.parse(await (await work('operator')).json()),
      note = own.items.find((i) => i.kind === 'note' && i.text === 'Synthetic earlier note')!;
    const removed = await fetch(http.base + '/api/v1/operator/companies/' + profile + '/work/' + note.id, {
      method: 'DELETE',
      headers: { origin: 'https://imbc.example.kz', cookie: 'imbc-session=operator', 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ expectedVersion: note.version }),
    });
    expect(removed.status).toBe(200);
    expect(await (await http.get(summary, 'director')).json()).toEqual({ visits: 2, notes: 1 });
    // The earlier row itself is untouched.
    expect((await pool.query('select deleted_at from operator_note where id=$1', [ids.note])).rows[0].deleted_at).toBeNull();
  });

  it('NFR-06: the previous application still writes its pages on the new schema; each write lands in the section once', async () => {
    const count = async () => (await pool.query('select count(*)::int n from operator_relation_entries')).rows[0].n as number;
    const start = await count();
    const late = await notes.create(colleague, profile, { body: 'Synthetic note of the previous release' }, randomUUID());
    expect(await count()).toBe(start + 1);
    expect((await pool.query("select author_user_id,body from operator_relation_entries where migrated_from='operator_note' and migrated_from_id=$1", [late.id])).rows)
      .toEqual([{ author_user_id: colleague.id, body: 'Synthetic note of the previous release' }]);
    await notes.delete(colleague, profile, late.id, { expectedUpdatedAt: late.updatedAt }, randomUUID());
    expect((await pool.query("select deleted_at is not null gone from operator_relation_entries where migrated_from_id=$1", [late.id])).rows).toEqual([{ gone: true }]);
    await visits.create(other, profile, { visitedOn: '2026-11-10', fileId: null }, randomUUID());
    expect(await count()).toBe(start + 2);
    const mark = await cooperation.own(actors.operator!, profile);
    await cooperation.request(actors.operator!, profile, {
      requested: false, expectedRequestId: mark.mark!.requestId, expectedUpdatedAt: mark.mark!.updatedAt,
    }, randomUUID());
    expect(await count()).toBe(start + 3);
    expect(workListSchema.parse(await (await work('operator')).json())).toMatchObject({ cooperation: false, review: { requested: false, decision: 'waiting' } });
    // A request made in the new section is its own entry and is not copied a second time at commit.
    const fresh = await fetch(http.base + '/api/v1/operator/companies/' + profile + '/work', {
      method: 'POST',
      headers: { origin: 'https://imbc.example.kz', cookie: 'imbc-session=operator', 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ kind: 'cooperation', cooperation: true, text: '', attachmentIds: [] }),
    });
    expect(fresh.status).toBe(201);
    expect(await count()).toBe(start + 4);
    // P1-05 (owner's decision 05.12.2026): a mark of the new section raises no SME request; only the two earlier-page
    // requests of the previous release are in the cooperation ledger.
    expect((await pool.query("select count(*)::int n from works_with_mark_change where action='works_with.requested'")).rows[0].n).toBe(2);
    // Writes of the previous release after the upgrade are not journalled twice: their own audit event is the history.
    expect((await pool.query("select count(*)::int n from audit_entries where action='operator_work.migrated'")).rows[0].n).toBe(6);
  });

  it('keeps the history across a later organisation change of the author, as the earlier pages did; a write needs the organisation', async () => {
    const rel = (await pool.query('select id from operator_company_relations where operator_organization_id=$1 and profile_id=$2',
      [actors.operator!.organizationId, profile])).rows[0].id;
    // Insert time: an author or uploader outside the operator organisation is refused, also for the runtime.
    await expect(runtime!.query(
      "insert into operator_relation_entries(relation_id,operator_organization_id,kind,author_user_id,event_date,body) values($1,$2,'note',$3,current_date,'x')",
      [rel, actors.operator!.organizationId, other.id],
    )).rejects.toMatchObject({ code: '23503' });
    const moved = (await pool.query("insert into organizations(type,name) values('operator','Fixture moved operator') returning id")).rows[0].id;
    const mine = (await pool.query("select count(*)::int n from operator_relation_entries where author_user_id=$1", [colleague.id])).rows[0].n;
    expect(mine).toBeGreaterThan(0);
    await pool.query('update user_accounts set organization_id=$1 where id=$2', [moved, colleague.id]);
    try {
      expect((await pool.query('select count(*)::int n from operator_relation_entries where author_user_id=$1 and operator_organization_id=$2',
        [colleague.id, actors.operator!.organizationId])).rows[0].n).toBe(mine);
      expect(workListSchema.parse(await (await work('operator')).json()).counts).toMatchObject({ visit: 1 });
    } finally {
      await pool.query('update user_accounts set organization_id=$1 where id=$2', [actors.operator!.organizationId, colleague.id]);
    }
  });
});
