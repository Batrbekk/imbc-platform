import { nativeContext } from './support/native-cohort.js';
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { ROLES, operatorNoteHistorySchema, type Role, type OperatorNoteRead } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyOperatorNotesGrants } from '../src/database/operator-notes-grants.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { withQueueTransaction, transactionWasRolledBack } from '../src/database/transaction.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { OperatorNotesController } from '../src/modules/operator-notes/operator-notes.controller.js';
import { OperatorNotesService } from '../src/modules/operator-notes/operator-notes.service.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { CatalogController } from '../src/modules/catalog/catalog.controller.js';
import {
  lockedOperatorNote,
  normalizeOperatorNote,
  operatorNoteClock,
  operatorNoteView,
  type OperatorNoteNative,
} from '../src/modules/operator-notes/operator-notes-store.js';
import { replaceOperatorNote } from '../src/modules/operator-notes/operator-notes-operation.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
/** Actual shared migrations/Review/DD proof + restricted PG/controllers. Only session resolve is synthetic. */
describe.skipIf(!process.env.TEST_DATABASE_URL)('OPR22–24 canonical ClassD operator notes', () => {
  vi.setConfig({ hookTimeout: 60000, testTimeout: 30000 });
  let pool: pg.Pool,
    appPool: pg.Pool,
    notes: OperatorNotesService,
    g: Awaited<ReturnType<typeof seedSubmissionProfile>>,
    hidden: typeof g,
    workflow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,
    operator: AuthUser,
    colleague: AuthUser,
    foreign: AuthUser;
  const actors = {} as Record<Role, AuthUser>,
    stands: HttpStand[] = [],
    roleName = 'imbc_operator_notes_' + randomUUID().replaceAll('-', ''),
    rolePassword = randomUUID();
  let roleCreated = false;
  const path = (p = g.profile) => `/api/v1/profiles/${p}/operator-notes`,
    create = (body = 'Private operator note') => notes.create(operator, g.profile, { body }, randomUUID());
  const stand = async (a: AuthUser) => {
    const catalog = new CatalogService(
      drizzle(appPool, { schema, casing: 'snake_case' }) as Database,
      {} as ConstructorParameters<typeof CatalogService>[1],
    );
    const h = await startHttp({
      controllers: [OperatorNotesController, CatalogController],
      providers: [
        { provide: OperatorNotesService, useValue: notes },
        { provide: CatalogService, useValue: catalog },
      ],
      organizationId: a.organizationId,
      accountIds: { [a.role]: a.id },
    });
    stands.push(h);
    return h;
  };
  const send = (h: HttpStand, method: string, url: string, a: Role, b: unknown, key: string | undefined) =>
    fetch(h.base + url, {
      method,
      headers: {
        origin: 'https://imbc.example.kz',
        'content-type': 'application/json',
        cookie: `imbc-session=${a}`,
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: JSON.stringify(b),
    });
  const counts = async () =>
    (
      await pool.query(`select (select count(*)::int from operator_note)n,(select count(*)::int from operator_note_operation)op,
  (select count(*)::int from audit_entries where action like 'operator_note.%')audit`)
    ).rows[0];
  beforeAll(async () => {
    if (new URL(process.env.TEST_DATABASE_URL!).port !== String(nativeContext().port))
      throw new Error('Verified disposable native database required');
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    workflow = await createVerifiedFixtureWorkflow(pool);
    g = await seedSubmissionProfile(pool);
    hidden = await seedSubmissionProfile(pool);
    await workflow.verify(g);
    await workflow.green(g);
    const imbc = (await pool.query("select id from organizations where type='imbc'")).rows[0].id;
    for (const role of ROLES) {
      const org =
        ORGANIZATION_TYPE[role] === 'imbc'
          ? imbc
          : (
              await pool.query('insert into organizations(name,type) values($1,$2) returning id', [
                'Operator notes fixture ' + role,
                ORGANIZATION_TYPE[role],
              ])
            ).rows[0].id;
      const a = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state,full_name) values($1,$2,$3,'active',$4) returning id",
          [org, randomUUID() + '@operator-notes.local', role, 'Author ' + role],
        )
      ).rows[0];
      actors[role] = {
        id: a.id,
        organizationId: org,
        organizationType: ORGANIZATION_TYPE[role],
        role,
        email: role + '@operator-notes.local',
        fullName: 'Author ' + role,
        locale: 'en',
      };
    }
    operator = actors.operator;
    const twin = (
      await pool.query(
        "insert into user_accounts(organization_id,email,role,state,full_name) values($1,$2,'operator','active','Colleague') returning id",
        [operator.organizationId, randomUUID() + '@operator-notes.local'],
      )
    ).rows[0];
    colleague = { ...operator, id: twin.id, fullName: 'Colleague' };
    const org = (
        await pool.query(
          "insert into organizations(name,type) values('Foreign operator notes fixture','operator') returning id",
        )
      ).rows[0].id,
      a = (
        await pool.query(
          "insert into user_accounts(organization_id,email,role,state) values($1,$2,'operator','active') returning id",
          [org, randomUUID() + '@operator-notes.local'],
        )
      ).rows[0];
    foreign = { ...operator, id: a.id, organizationId: org };
    await pool.query(`create role ${pg.escapeIdentifier(roleName)} login password ${pg.escapeLiteral(rolePassword)}`);
    roleCreated = true;
    await applyAppRoleGrants(pool, roleName);
    const client = await pool.connect();
    try {
      await client.query('begin');
      await applyOperatorNotesGrants(client, roleName);
      await client.query('commit');
    } finally {
      client.release();
    }
    const dsn = new URL(process.env.TEST_DATABASE_URL!);
    dsn.username = roleName;
    dsn.password = rolePassword;
    appPool = new pg.Pool({ connectionString: dsn.href, max: 6 });
    notes = new OperatorNotesService(
      appPool,
      new AuditService(drizzle(appPool, { schema, casing: 'snake_case' }) as Database),
    );
  });
  afterAll(async () => {
    for (const h of stands) await h.close();
    await appPool?.end();
    await workflow?.close();
    if (roleCreated) {
      await pool.query(`drop owned by ${pg.escapeIdentifier(roleName)}`);
      await pool.query(`drop role ${pg.escapeIdentifier(roleName)}`);
    }
    await pool?.end();
  });
  it('ClassD six-role current visible profile read/create scope and strict immutable POST/idempotency', async () => {
    for (const role of ROLES) {
      const h = await stand(actors[role]);
      // P1-05 (owner's decision 05.12.2026): operator notes are the operator organisation's only — IMBC reads none.
      expect((await h.get(path(), role)).status).toBe(role === 'operator' ? 200 : 403);
      expect((await send(h, 'POST', path(), role, { body: 'role probe' }, randomUUID())).status).toBe(
        role === 'operator' ? 201 : 403,
      );
    }
    const h = await stand(operator);
    expect((await send(h, 'POST', path(), 'operator', { body: 'No key' }, undefined)).status).toBe(400);
    for (const extra of [
      { authorId: colleague.id },
      { operatorOrganizationId: foreign.organizationId },
      { profileId: hidden.profile },
      { createdAt: '2001-01-01' },
    ])
      expect((await send(h, 'POST', path(), 'operator', { body: 'forged', ...extra }, randomUUID())).status).toBe(400);
    const key = randomUUID(),
      row = await notes.create(operator, g.profile, { body: 'Same request' }, key);
    expect(row).toMatchObject({
      authorId: operator.id,
      operatorOrganizationId: operator.organizationId,
      deletedAt: null,
    });
    expect(await notes.create(operator, g.profile, { body: 'Same request' }, key)).toEqual(row);
    await expect(notes.create(operator, g.profile, { body: 'Changed payload' }, key)).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(row.createdAt).toMatch(/\.\d{6}Z$/);
  });
  it('same-org accounts read all private notes, exact author alone logically deletes, body never edited', async () => {
    const row = await create(),
      h = await stand(colleague);
    expect(await notes.read(colleague, g.profile, row.id)).toEqual(row);
    expect((await notes.list(colleague, g.profile, {})).items.some((n) => n.id === row.id)).toBe(true);
    await expect(
      notes.delete(colleague, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, randomUUID()),
    ).rejects.toMatchObject({ code: 'not_found' });
    expect((await send(h, 'PUT', path() + '/' + row.id, 'operator', { body: 'edited' }, randomUUID())).status).toBe(
      404,
    );
    expect(
      (
        await send(
          await stand(operator),
          'DELETE',
          path() + '/' + row.id,
          'operator',
          { expectedUpdatedAt: row.updatedAt, body: 'edited' },
          randomUUID(),
        )
      ).status,
    ).toBe(400);
    const key = randomUUID(),
      removed = await notes.delete(operator, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, key);
    expect(removed.body).toBe(row.body);
    expect(removed.deletedAt).not.toBeNull();
    expect(removed.updatedAt > row.updatedAt).toBe(true);
    expect(await notes.delete(operator, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, key)).toEqual(removed);
    expect((await notes.list(colleague, g.profile, {})).items.some((n) => n.id === row.id)).toBe(false);
    expect(await notes.read(colleague, g.profile, row.id)).toEqual(removed);
    expect(
      operatorNoteHistorySchema.parse(await notes.history(colleague, g.profile, row.id, {})).items.map((e) => e.action),
    ).toEqual(['operator_note.deleted', 'operator_note.created']);
  });
  it('foreign operator and cross-profile/unknown history probes are opaque audited404; staff reads all owners', async () => {
    const own = await create(),
      other = await notes.create(foreign, g.profile, { body: 'Other organization' }, randomUUID()),
      h = await stand(operator);
    expect((await notes.list(operator, g.profile, {})).items.some((n) => n.id === other.id)).toBe(false);
    for (const [actor, id] of [
      [operator, other.id],
      [foreign, own.id],
    ] as const) {
      await expect(notes.read(actor, g.profile, id)).rejects.toMatchObject({ code: 'not_found' });
      await expect(notes.history(actor, g.profile, id, {})).rejects.toMatchObject({ code: 'not_found' });
    }
    // P1-05 (05.12.2026): neither the SME nor the director reads another organisation's notes.
    await expect(notes.list(actors.expert, g.profile, {})).rejects.toMatchObject({ code: 'forbidden' });
    await expect(notes.read(actors.director, g.profile, other.id)).rejects.toMatchObject({ code: 'forbidden' });
    const before = (await pool.query("select count(*)::int n from audit_entries where outcome='denied'")).rows[0].n;
    expect((await h.get(path('bad'), 'operator')).status).toBe(404);
    expect((await h.get(path() + '/bad', 'operator')).status).toBe(404);
    expect((await pool.query("select count(*)::int n from audit_entries where outcome='denied'")).rows[0].n).toBe(
      before + 2,
    );
    await expect(notes.read(actors.expert, hidden.profile, own.id)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(notes.history(operator, g.profile, own.id, { beforeId: randomUUID() })).rejects.toMatchObject({
      code: 'not_found',
    });
  });
  it('current policy/actor/account/org authority, hidden graph and DDred revoke operator access; IMBC reads no notes (P1-05)', async () => {
    const row = await create(),
      h = await stand(operator);
    expect((await h.get(path(hidden.profile), 'operator')).status).toBe(404);
    expect((await (await stand(actors.expert)).get(path(hidden.profile), 'expert')).status).toBe(403);
    for (const action of ['operator_notes.read', 'catalog.search']) {
      await pool.query("update policy_rule set effect='deny' where role='operator' and action=$1", [action]);
      expect((await h.get(path(), 'operator')).status).toBe(403);
      await pool.query("update policy_rule set effect='allow' where role='operator' and action=$1", [action]);
    }
    await pool.query("update policy_rule set effect='deny' where role='operator' and action='operator_notes.write'");
    expect((await notes.list(operator, g.profile, {})).canWrite).toBe(false);
    await expect(create()).rejects.toMatchObject({ code: 'forbidden' });
    await pool.query("update policy_rule set effect='allow' where role='operator' and action='operator_notes.write'");
    await pool.query("update user_accounts set state='blocked' where id=$1", [operator.id]);
    expect((await h.get(path(), 'operator')).status).toBe(403);
    await pool.query("update user_accounts set state='active' where id=$1", [operator.id]);
    await pool.query("update organizations set type='observer' where id=$1", [operator.organizationId]);
    expect((await h.get(path(), 'operator')).status).toBe(403);
    await pool.query("update organizations set type='operator' where id=$1", [operator.organizationId]);
    // Exact current DD hide via real existing service; source row/history stay untouched.
    const { DiligenceService } = await import('../src/modules/due-diligence/diligence.service.js');
    const dd = new DiligenceService(
        pool,
        new AuditService(drizzle(pool, { schema, casing: 'snake_case' }) as Database),
      ),
      current = await dd.read({ actor: workflow.expert }, g.profile);
    await dd.override({ actor: workflow.expert }, g.profile, {
      result: 'red',
      comment: null,
      reportFileId: null,
      expectedUpdatedAt: current.record!.updatedAt,
    });
    expect((await h.get(path(), 'operator')).status).toBe(404);
    await expect(
      notes.delete(operator, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, randomUUID()),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(notes.read(actors.expert, g.profile, row.id)).rejects.toMatchObject({ code: 'forbidden' });
    await workflow.green(g);
  });
  it('actual author CAS/two-request delete race and old create receipt survive logical deletion', async () => {
    const key = randomUUID(),
      input = { body: 'Race note' },
      row = await notes.create(operator, g.profile, input, key),
      deletes = await Promise.allSettled([
        notes.delete(operator, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, randomUUID()),
        notes.delete(operator, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, randomUUID()),
      ]);
    expect(deletes.filter((d) => d.status === 'fulfilled')).toHaveLength(1);
    expect(deletes.filter((d) => d.status === 'rejected')).toHaveLength(1);
    expect(await notes.create(operator, g.profile, input, key)).toEqual(row);
    const k = randomUUID(),
      first = await Promise.all([
        notes.create(operator, g.profile, { body: 'Create race' }, k),
        notes.create(operator, g.profile, { body: 'Create race' }, k),
      ]);
    expect(first[0]).toEqual(first[1]);
    const page = operatorNoteHistorySchema.parse(await notes.history(operator, g.profile, row.id, { limit: 1 }));
    expect(page.nextCursor).not.toBeNull();
    expect(
      operatorNoteHistorySchema.parse(
        await notes.history(operator, g.profile, row.id, { limit: 1, beforeId: page.nextCursor }),
      ).items[0]?.after,
    ).toEqual(row);
  });

  it('unpublished FK correction preserves exact history across real author organization and role changes without extending access', async () => {
    // Recreate the original candidate FKs, then apply the exact standalone correction with actual preexisting notes.
    await pool.query(`alter table operator_note drop constraint operator_note_author_fk;
   alter table operator_note add constraint operator_note_author_scope_fk foreign key(author_id,operator_organization_id) references user_accounts(id,organization_id);
   alter table operator_note_operation drop constraint operator_note_operation_actor_fk;
   alter table operator_note_operation add constraint operator_note_operation_actor_scope_fk foreign key(actor_id,operator_organization_id) references user_accounts(id,organization_id)`);
    const key = randomUUID(),
      body = 'Historical author organization snapshot',
      row = await notes.create(operator, g.profile, { body }, key),
      beforeHistory = await notes.history(colleague, g.profile, row.id, {}),
      captured = await pool.query(
        `select (select to_jsonb(n) from operator_note n where n.id=$1)n,
    (select jsonb_agg(to_jsonb(o) order by o.id) from operator_note_operation o where o.note_id=$1)ops`,
        [row.id],
      );
    await expect(
      pool.query('update user_accounts set organization_id=$1 where id=$2', [foreign.organizationId, operator.id]),
    ).rejects.toMatchObject({ code: '23503' });
    await pool.query(
      readFileSync(new URL('../../../operator-notes.org-history-fk.delta.sql', import.meta.url), 'utf8'),
    );
    const moved = { ...operator, organizationId: foreign.organizationId };
    try {
      await pool.query('update user_accounts set organization_id=$1 where id=$2', [moved.organizationId, moved.id]);
      const h = await stand(moved);
      expect((await h.get(path() + '/' + row.id, 'operator')).status).toBe(404);
      await expect(notes.read(moved, g.profile, row.id)).rejects.toMatchObject({ code: 'not_found' });
      await expect(notes.history(moved, g.profile, row.id, {})).rejects.toMatchObject({ code: 'not_found' });
      await expect(
        notes.delete(moved, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, randomUUID()),
      ).rejects.toMatchObject({ code: 'not_found' });
      await expect(notes.create(moved, g.profile, { body }, key)).rejects.toMatchObject({ code: 'conflict' });
      await expect(notes.read(operator, g.profile, row.id)).rejects.toMatchObject({ code: 'forbidden' });
      // A malicious complete raw seal cannot delete the A-owned note using the same current UID under organization B.
      await expect(
        withQueueTransaction(appPool, async (tx) => {
          const s = {
              profileId: g.profile,
              manufacturerOrganizationId: g.org,
              operatorOrganizationId: operator.organizationId,
              canWrite: true,
            },
            before = (await lockedOperatorNote(tx, s, row.id))!,
            after = await normalizeOperatorNote(tx, { ...before, deleted_at: await operatorNoteClock(tx, before) }),
            beforeView = await operatorNoteView(tx, before),
            afterView = await operatorNoteView(tx, after);
          await replaceOperatorNote(tx, {
            actorId: moved.id,
            ip: null,
            before,
            after,
            beforeView,
            afterView,
            key: randomUUID(),
            fingerprint: 'c'.repeat(64),
          });
        }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      expect(await notes.read(colleague, g.profile, row.id)).toEqual(row);
      expect(await notes.history(colleague, g.profile, row.id, {})).toEqual(beforeHistory);
      await expect(notes.read(actors.expert, g.profile, row.id)).rejects.toMatchObject({ code: 'forbidden' });
      await expect(notes.history(actors.director, g.profile, row.id, {})).rejects.toMatchObject({ code: 'forbidden' });
      const newBody = 'Current B organization note',
        newRow = await notes.create(moved, g.profile, { body: newBody }, randomUUID());
      expect(newRow.operatorOrganizationId).toBe(moved.organizationId);
      expect(newRow.authorId).toBe(row.authorId);
      await expect(notes.read(colleague, g.profile, newRow.id)).rejects.toMatchObject({ code: 'not_found' });
      expect(await notes.read(foreign, g.profile, newRow.id)).toEqual(newRow);
      await pool.query("update user_accounts set role='observer' where id=$1", [moved.id]);
      await expect(notes.read({ ...moved, role: 'observer' }, g.profile, row.id)).rejects.toMatchObject({
        code: 'forbidden',
      });
      await expect(notes.history(actors.expert, g.profile, row.id, {})).rejects.toMatchObject({ code: 'forbidden' });
      expect(
        (
          await pool.query(
            `select (select to_jsonb(n) from operator_note n where n.id=$1)n,
    (select jsonb_agg(to_jsonb(o) order by o.id) from operator_note_operation o where o.note_id=$1)ops`,
            [row.id],
          )
        ).rows,
      ).toEqual(captured.rows);
    } finally {
      await pool.query("update user_accounts set organization_id=$1,role='operator' where id=$2", [
        operator.organizationId,
        operator.id,
      ]);
    }
  });
  it('valid astral bodies follow the actual Unicode code-point DTO/native boundary', async () => {
    const row = await create('😀'.repeat(10000));
    expect(row.body.length).toBe(20000);
    expect(await notes.read(operator, g.profile, row.id)).toEqual(row);
    const h = await stand(operator);
    expect((await send(h, 'POST', path(), 'operator', { body: '😀'.repeat(10001) }, randomUUID())).status).toBe(400);
  });
  it('native exact body/author/tenant/clock seals reject fully correlated forbidden writes; raw DML and journals immutable', async () => {
    const row = await create(),
      beforeCounts = await counts(),
      s = {
        profileId: g.profile,
        manufacturerOrganizationId: g.org,
        operatorOrganizationId: operator.organizationId,
        canWrite: true,
      };
    await expect(
      appPool.query('update operator_note set body=$1 where id=$2', ['Rewrite', row.id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(appPool.query('delete from operator_note where id=$1', [row.id])).rejects.toMatchObject({
      code: '42501',
    });
    await expect(
      appPool.query('update operator_note_operation set response_hash=$1', ['rewrite']),
    ).rejects.toMatchObject({ code: '42501' });
    const patches: Partial<OperatorNoteNative>[] = [
      { body: 'Rewrite' },
      { author_id: colleague.id },
      { operator_organization_id: foreign.organizationId },
      { manufacturer_organization_id: hidden.org },
      { body: '\t\n\u00a0\ufeff' },
      { body: '😀'.repeat(10001) },
      { deleted_at: '2099-01-01T00:00:00.000001Z' },
    ];
    for (const patch of patches)
      await expect(
        withQueueTransaction(appPool, async (tx) => {
          const before = (await lockedOperatorNote(tx, s, row.id))!,
            after = await normalizeOperatorNote(tx, {
              ...before,
              deleted_at: await operatorNoteClock(tx, before),
              ...patch,
            }),
            beforeView = await operatorNoteView(tx, before),
            afterView = (
              await tx.execute<{ view: OperatorNoteRead }>(
                sql`select operator_note_view(${JSON.stringify(after)}::jsonb) as view`,
              )
            ).rows[0]!.view;
          await replaceOperatorNote(tx, {
            actorId: operator.id,
            ip: null,
            before,
            after,
            beforeView,
            afterView,
            key: randomUUID(),
            fingerprint: 'a'.repeat(64),
          });
        }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
    expect(await counts()).toEqual(beforeCounts);
  });
  it('actual COMMIT refuses a valid seal without final row; each audit/seal/row fault rolls back together', async () => {
    const row = await create(),
      beforeCounts = await counts();
    await expect(
      withQueueTransaction(appPool, async (tx) => {
        const s = {
            profileId: g.profile,
            manufacturerOrganizationId: g.org,
            operatorOrganizationId: operator.organizationId,
            canWrite: true,
          },
          before = (await lockedOperatorNote(tx, s, row.id))!,
          after = await normalizeOperatorNote(tx, { ...before, deleted_at: await operatorNoteClock(tx, before) }),
          beforeView = await operatorNoteView(tx, before),
          afterView = await operatorNoteView(tx, after),
          op = randomUUID(),
          fingerprint = 'b'.repeat(64),
          diff = {
            operationId: op,
            actor: { type: 'user', id: operator.id },
            before,
            after,
            beforeView,
            afterView,
            requestFingerprint: fingerprint,
          };
        const audit = (
          await tx.execute<{
            id: string;
          }>(sql`insert into audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,diff)
    values(${afterView.updatedAt}::timestamptz,${operator.id},${operator.organizationId},'operator_note.deleted','operator_note',${row.id},'ok',${JSON.stringify(diff)}::jsonb) returning id`)
        ).rows[0]!.id;
        await tx.execute(sql`insert into operator_note_operation(id,note_id,profile_id,manufacturer_organization_id,operator_organization_id,actor_id,action,idempotency_key,
    request_fingerprint,audit_entry_id,before_record,after_record,response_receipt,before_hash,after_hash,response_hash,recorded_at)
    values(${op},${row.id},${g.profile},${g.org},${operator.organizationId},${operator.id},'operator_note.deleted',${randomUUID()},${fingerprint},${audit},
     ${JSON.stringify(before)}::jsonb,${JSON.stringify(after)}::jsonb,${JSON.stringify(afterView)}::jsonb,'derive','derive','derive',${afterView.updatedAt}::timestamptz)`);
        // Fully valid audit/seal inserted; omit final DML so only actual COMMIT exposes the missing mutation.
      }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    for (const phase of ['audit', 'seal', 'row']) {
      const hook = vi
        .spyOn(notes as unknown as { mutationHook: (phase: string, tx: Database) => Promise<void> }, 'mutationHook')
        .mockImplementation(async (point) => {
          if (point === phase) throw new Error('fixture rollback');
        });
      await expect(
        notes.delete(operator, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, randomUUID()),
      ).rejects.toThrow('fixture rollback');
      hook.mockRestore();
    }
    expect(await counts()).toEqual(beforeCounts);
  });
  it('lost COMMIT and ROLLBACK acknowledgements preserve exact original receipt and safe retry', async () => {
    const lose = (statement: string, failure: Error) =>
      ({
        connect: async () => {
          const client = await appPool.connect(),
            query = client.query,
            release = client.release;
          let seen = false;
          client.query = ((...args: unknown[]) => {
            const pending = Reflect.apply(query, client, args),
              first = args[0],
              text = typeof first === 'string' ? first : (first as { text?: string })?.text;
            if (!seen && text?.trim().toLowerCase() === statement) {
              seen = true;
              return Promise.resolve(pending).then(() => {
                throw failure;
              });
            }
            return pending;
          }) as typeof client.query;
          client.release = (...args) => {
            client.query = query;
            client.release = release;
            Reflect.apply(release, client, args);
          };
          return client;
        },
      }) as pg.Pool;
    const failure = new Error('Lost COMMIT fixture'),
      uncertain = new OperatorNotesService(
        lose('commit', failure),
        new AuditService(drizzle(appPool, { schema, casing: 'snake_case' }) as Database),
      ),
      key = randomUUID(),
      input = { body: 'Uncertain committed note' },
      error = await uncertain.create(operator, g.profile, input, key).then(
        () => null,
        (e) => e,
      );
    expect(error.cause).toBe(failure);
    expect(transactionWasRolledBack(error)).toBe(false);
    const receipt = (
      await pool.query(
        'select response_receipt from operator_note_operation where actor_id=$1 and idempotency_key=$2',
        [operator.id, key],
      )
    ).rows[0].response_receipt;
    expect(await notes.create(operator, g.profile, input, key)).toEqual(receipt);
    const rollbackFailure = new Error('Lost ROLLBACK fixture'),
      rollback = new OperatorNotesService(
        lose('rollback', rollbackFailure),
        new AuditService(drizzle(appPool, { schema, casing: 'snake_case' }) as Database),
      ),
      nextKey = randomUUID(),
      beforeCounts = await counts(),
      hook = vi
        .spyOn(rollback as unknown as { mutationHook: (p: string, tx: Database) => Promise<void> }, 'mutationHook')
        .mockImplementation(async (p) => {
          if (p === 'row') throw new Error('Write failure fixture');
        });
    const rolled = await rollback.create(operator, g.profile, { body: 'Rollback fixture' }, nextKey).then(
      () => null,
      (e) => e,
    );
    hook.mockRestore();
    expect(rolled.cause).toBe(rollbackFailure);
    expect(transactionWasRolledBack(rolled)).toBe(false);
    expect(await counts()).toEqual(beforeCounts);
    expect((await notes.create(operator, g.profile, { body: 'Rollback fixture' }, nextKey)).body).toBe(
      'Rollback fixture',
    );
  });
  it('keeps sealed notes unchanged when the author loses access or a catalogue revision update is rejected', async () => {
    const row = await create(),
      s = {
        profileId: g.profile,
        manufacturerOrganizationId: g.org,
        operatorOrganizationId: operator.organizationId,
        canWrite: true,
      };
    const attempt = () =>
      withQueueTransaction(appPool, async (tx) => {
        const before = (await lockedOperatorNote(tx, s, row.id))!,
          after = await normalizeOperatorNote(tx, { ...before, deleted_at: await operatorNoteClock(tx, before) }),
          beforeView = await operatorNoteView(tx, before),
          afterView = await operatorNoteView(tx, after);
        await replaceOperatorNote(tx, {
          actorId: operator.id,
          ip: null,
          before,
          after,
          beforeView,
          afterView,
          key: randomUUID(),
          fingerprint: 'd'.repeat(64),
        });
      });
    const before = await counts();
    await pool.query("update user_accounts set state='blocked' where id=$1", [operator.id]);
    try {
      await expect(attempt()).rejects.toMatchObject({ cause: { code: '23514' } });
    } finally {
      await pool.query("update user_accounts set state='active' where id=$1", [operator.id]);
    }

    await pool.query("update policy_rule set effect='deny' where role='operator' and action='operator_notes.write'");
    try {
      await expect(attempt()).rejects.toMatchObject({ cause: { code: '23514' } });
    } finally {
      await pool.query("update policy_rule set effect='allow' where role='operator' and action='operator_notes.write'");
    }

    const publication = async () => (await pool.query(
      'select card, catalog_projection_current(profile_id) as current from catalog_visible where profile_id=$1',
      [g.profile],
    )).rows[0];
    const original = await publication();
    expect(original).toMatchObject({ current: true });
    await expect(pool.query(
      "update catalog_visible set card=jsonb_set(card,'{verifiedRevisionIds,products}',to_jsonb($2::text)) where profile_id=$1",
      [g.profile, randomUUID()],
    )).rejects.toMatchObject({ code: '23514', message: 'catalog v2 requires exact seven current verified sections' });
    expect(await publication()).toEqual(original);
    expect(await counts()).toEqual(before);
    await expect(notes.read(actors.director, g.profile, row.id)).rejects.toMatchObject({ code: 'forbidden' });
    expect(await notes.read(operator, g.profile, row.id)).toEqual(row);
  });
  it('pending working revisions cannot replace the current visible verified company scope or note body', async () => {
    const fresh = await seedSubmissionProfile(pool);
    await workflow.verify(fresh);
    await workflow.green(fresh);
    const row = await notes.create(operator, fresh.profile, { body: 'Bound to verified company' }, randomUUID());
    const { seedProfileGraph } = await import('./support/profile-graph.js');
    await seedProfileGraph(pool, { profile: fresh.profile, org: fresh.org }, true);
    expect(await notes.read(operator, fresh.profile, row.id)).toEqual(row);
    await expect(
      notes.list({ ...operator, organizationId: foreign.organizationId }, fresh.profile, {}),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
  it('actual company-page HTTP omits operator notes for both operator and observer and note writes cause no publication/email side effect', async () => {
    const before = (
        await pool.query(
          `select (select count(*)::int from notification)letters,(select count(*)::int from site_survey_notice_outbox)outbox,
   (select count(*)::int from site_survey_record)surveys,(select card from catalog_visible where profile_id=$1)card`,
          [g.profile],
        )
      ).rows[0],
      row = await create('Private sentinel must never enter company projection');
    for (const actor of [operator, actors.observer]) {
      const response = await (await stand(actor)).get('/api/v1/catalog/companies/' + g.profile, actor.role);
      expect(response.status).toBe(200);
      const payload = (await response.json()) as Record<string, unknown>;
      expect(JSON.stringify(payload)).not.toContain(row.body);
      expect(Object.keys(payload).some((k) => /note/i.test(k))).toBe(false);
      if (actor.role === 'observer') expect(Object.hasOwn(payload, 'focalPoint')).toBe(false);
    }
    await notes.delete(operator, g.profile, row.id, { expectedUpdatedAt: row.updatedAt }, randomUUID());
    const after = (
      await pool.query(
        `select (select count(*)::int from notification)letters,(select count(*)::int from site_survey_notice_outbox)outbox,
   (select count(*)::int from site_survey_record)surveys,(select card from catalog_visible where profile_id=$1)card`,
        [g.profile],
      )
    ).rows[0];
    expect(after).toEqual(before);
  });
});
