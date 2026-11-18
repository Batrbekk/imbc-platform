import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { ndaAdminScopeHeaders, type PublishNdaVersionInput } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { CurrentNdaService } from '../src/modules/registration/current-nda.service.js';
import { withManufacturerNdaAccess } from '../src/modules/registration/manufacturer-nda-access.js';
import { NdaDirectorController, NdaPublicationController } from '../src/modules/registration/nda-publication.controller.js';
import { NdaPublicationService } from '../src/modules/registration/nda-publication.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { startHttp } from './support/http.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';

describe.skipIf(!process.env.TEST_DATABASE_URL)('ADM-10 and FC-01–03 on the restricted PostgreSQL role', () => {
  vi.setConfig({ hookTimeout: 120000, testTimeout: 30000 });
  const role = `nda_publish_${randomUUID().replaceAll('-', '')}`;
  const originalBody = 'Synthetic NDA version 42 only.';
  const nextBody = '  Synthetic NDA text (preserve exact spaces and lines).\nSecond synthetic line.';
  const ip = '192.0.2.17';
  let owner: pg.Pool, appPool: pg.Pool, db: Database, service: NdaPublicationService, nda: CurrentNdaService;
  let admin: AuthUser, otherAdmin: AuthUser, expert: AuthUser, director: AuthUser;
  let manufacturer: Awaited<ReturnType<typeof seedSubmissionProfile>>;
  let draft: Awaited<ReturnType<typeof seedSubmissionProfile>>;
  let originalFacts: unknown[];
  let proofPrefix: unknown[];
  let v42: string;
  let createdRole = false;

  async function actor(kind: 'administrator' | 'expert' | 'director', organizationId: string): Promise<AuthUser> {
    const email = `${randomUUID()}@nda-publish.local`;
    const [account] = (await owner.query<{ id: string }>(
      'insert into user_accounts(organization_id,role,state,email) values($1,$2,\'active\',$3) returning id',
      [organizationId, kind, email],
    )).rows;
    return { id: account!.id, organizationId, role: kind, organizationType: 'imbc', email, fullName: null, locale: 'ru' };
  }
  async function evidence(versionId: string) {
    return (await owner.query(`
      select to_jsonb(a) as account_fact,to_jsonb(n) as profile_fact from account_nda_acceptance a
      join nda_acceptance n on n.account_nda_acceptance_id=a.id
      where a.user_account_id=$1 and a.nda_version_id=$2 order by a.id,n.id
    `, [manufacturer.actor.id, versionId])).rows;
  }
  const readVersion = (actor: AuthUser) =>
    withManufacturerNdaAccess(db, actor, async (_tx, scope) => scope.ndaVersionNumber);
  const draftPublication = (previousVersionNumber: number | null, body = nextBody): PublishNdaVersionInput =>
    ({ operationKey: randomUUID(), previousVersionNumber, body });

  beforeAll(async () => {
    owner = openTestPool();
    await resetDatabase(owner);
    await migrateThrough(owner, '0044_forecast_foundation');
    proofPrefix = (await owner.query('select hash,created_at from drizzle.__drizzle_migrations order by id')).rows;
    expect(proofPrefix).toHaveLength(45);
    v42 = (await owner.query<{ id: string }>(
      'insert into nda_version(version_number,body,is_current) values(42,$1,true) returning id', [originalBody],
    )).rows[0]!.id;
    const org = (await owner.query<{ id: string }>("select id from organizations where type='imbc'")).rows[0]!.id;
    [admin, otherAdmin, expert, director] = await Promise.all(
      [actor('administrator', org), actor('administrator', org), actor('expert', org), actor('director', org)],
    );
    await owner.query(`create role ${pg.escapeIdentifier(role)} nologin`);
    createdRole = true;
    await applyAppRoleGrants(owner, role);
    appPool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 8 });
    db = drizzle(appPool, { schema, casing: 'snake_case' });
    expect((await appPool.query('select current_user as name')).rows[0]!.name).toBe(role);
    nda = new CurrentNdaService(appPool, new AuditService(db));
    service = new NdaPublicationService(appPool, new AuditService(db));

    manufacturer = await seedSubmissionProfile(owner);
    draft = await seedSubmissionProfile(owner);
    const verified = await createVerifiedFixtureWorkflow(owner);
    try {
      await verified.verify(manufacturer);
    } finally {
      await verified.close();
    }
    await nda.accept(manufacturer.actor, { versionNumber: 42, accepted: true }, ip);
    await nda.accept(draft.actor, { versionNumber: 42, accepted: true }, ip);
    originalFacts = await evidence(v42);
    expect(originalFacts).toHaveLength(1);

    await migrateThrough(owner, '0045_nda_publication');
    await migrateThrough(owner, '0045_nda_publication'); // repeat a real journal migration without replacing old facts
    const journal = (await owner.query('select hash,created_at from drizzle.__drizzle_migrations order by id')).rows;
    const sql45 = readFileSync(new URL('../drizzle/0045_nda_publication.sql', import.meta.url));
    expect(journal).toHaveLength(46);
    expect(journal.slice(0, -1)).toEqual(proofPrefix);
    expect(journal.at(-1)?.hash).toBe(createHash('sha256').update(sql45).digest('hex'));
    await applyAppRoleGrants(owner, role);
  });

  afterAll(async () => {
    await appPool?.end();
    if (owner) {
      if (createdRole) await owner.query(`drop owned by ${pg.escapeIdentifier(role)}; drop role ${pg.escapeIdentifier(role)}`);
      await owner.end();
    }
  });

  it('preserves the preexisting 0044 version and original account/profile evidence on upgrade', async () => {
    expect(await evidence(v42)).toEqual(originalFacts);
    expect(await nda.read(manufacturer.actor)).toMatchObject({ accepted: true, profileLinked: true, nda: { version: 42 } });
    expect(await service.detail(admin, 42, null)).toMatchObject({ body: originalBody, isCurrent: true, publishedBy: null });
    await expect(readVersion(manufacturer.actor)).resolves.toBe(42);
    await expect(readVersion(draft.actor)).rejects.toMatchObject({ code: 'profile_verification_required' });
    await expect(readVersion({ ...manufacturer.actor, organizationId: draft.org })).rejects.toMatchObject({ code: 'forbidden' });
    await expect(readVersion(expert)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('rejects a browser scope from another authenticated admin on HTTP reads and writes', async () => {
    const http = await startHttp({
      controllers: [NdaPublicationController],
      providers: [{ provide: NdaPublicationService, useValue: service }],
      actors: { administrator: admin },
      actorsBySession: { swapped: otherAdmin },
    });
    try {
      const path = `${http.base}/api/v1/admin/nda/versions`;
      const expectation = {
        [ndaAdminScopeHeaders.account]: admin.id,
        [ndaAdminScopeHeaders.organization]: admin.organizationId,
      };
      const mine = await fetch(`${path}/42`, { headers: { ...expectation, cookie: 'imbc-session=administrator' } });
      expect(mine.status).toBe(200);
      expect(await mine.json()).toMatchObject({ body: originalBody });
      const partial = await fetch(path, { headers: { [ndaAdminScopeHeaders.account]: admin.id, cookie: 'imbc-session=administrator' } });
      expect(partial.status).toBe(400);
      const swapped = { ...expectation, cookie: 'imbc-session=swapped' };
      for (const target of [path, `${path}/42`]) {
        const denied = await fetch(target, { headers: swapped });
        expect(denied.status).toBe(409);
        expect(await denied.json()).toMatchObject({ code: 'nda_admin_changed' });
      }
      const deniedWrite = await fetch(path, {
        method: 'POST',
        headers: { ...swapped, origin: 'https://imbc.example.kz', 'content-type': 'application/json' },
        body: JSON.stringify(draftPublication(42)),
      });
      expect(deniedWrite.status).toBe(409);
      expect(await deniedWrite.json()).toMatchObject({ code: 'nda_admin_changed' });
      expect((await service.list(admin, undefined, null)).items).toMatchObject([{ versionNumber: 42, isCurrent: true }]);
      expect((await service.list(admin, undefined, null)).items).toHaveLength(1);
    } finally {
      await http.close();
    }
  });

  it('mounts NDA history for the director with read-only, role-scoped HTTP', async () => {
    const http = await startHttp({
      controllers: [NdaPublicationController, NdaDirectorController],
      providers: [{ provide: NdaPublicationService, useValue: service }],
      actors: { administrator: admin, expert, director },
    });
    const path = '/api/v1/imbc/nda/versions';
    try {
      const list = await http.get(path, 'director');
      expect(list.status).toBe(200);
      expect(list.headers.get('cache-control')).toBe('private, no-store');
      expect(await list.json()).toMatchObject({ items: [{ versionNumber: 42, isCurrent: true }] });
      const detail = await http.get(`${path}/42`, 'director');
      expect(detail.status).toBe(200);
      expect(await detail.json()).toMatchObject({ versionNumber: 42, body: originalBody });
      const swapped = await fetch(`${http.base}${path}/42`, { headers: {
        cookie: 'imbc-session=director',
        [ndaAdminScopeHeaders.account]: otherAdmin.id,
        [ndaAdminScopeHeaders.organization]: director.organizationId,
      } });
      expect(swapped.status).toBe(409);
      expect((await http.get(`${path}/42`, 'expert')).status).toBe(403);
      expect((await owner.query(`
        select action, object_type, object_id, outcome from audit_entries
        where user_id=$1 and action='forecast.read' and object_type='route'
      `, [expert.id])).rows).toEqual([{
        action: 'forecast.read', object_type: 'route', object_id: path, outcome: 'denied',
      }]);
      expect((await http.get(`${path}/42`)).status).toBe(401);
      expect((await http.send('POST', path, 'director', draftPublication(42))).status).toBe(404);
      expect((await http.send('POST', '/api/v1/admin/nda/versions', 'director', draftPublication(42))).status).toBe(403);
      expect((await service.list(admin, undefined, null)).items).toHaveLength(1);
    } finally {
      await http.close();
    }
  });

  it('allows only an active IMBC admin and prevents editing or deleting published legal history', async () => {
    await expect(service.publish(expert, draftPublication(42), null)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(service.list(manufacturer.actor, undefined, null)).rejects.toMatchObject({ code: 'forbidden' });
    await owner.query("update user_accounts set state='blocked' where id=$1", [otherAdmin.id]);
    try {
      await expect(service.publish(otherAdmin, draftPublication(42), null)).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      await owner.query("update user_accounts set state='active' where id=$1", [otherAdmin.id]);
    }
    await expect(appPool.query('update nda_version set is_current=false where id=$1', [v42]))
      .rejects.toMatchObject({ code: '42501' });
    await expect(owner.query('update nda_version set body=$1 where id=$2', ['Changed synthetic text', v42]))
      .rejects.toMatchObject({ code: '23514' });
    const unreferenced = (await owner.query<{ id: string }>(
      "insert into nda_version(version_number,body) values(40,'Unreferenced synthetic archived version') returning id",
    )).rows[0]!;
    await expect(owner.query('delete from nda_version where id=$1', [unreferenced.id]))
      .rejects.toMatchObject({ code: '23514' });
    await expect(owner.query('truncate table nda_publication_operation')).rejects.toMatchObject({ code: '23514' });
    expect((await service.list(admin, undefined, null)).items.filter((v) => v.isCurrent)).toHaveLength(1);
  });

  it('uses the same snapshot for content, then closes fresh Forecast and STR reads until the new account tick', async () => {
    const request = draftPublication(42);
    let admitted!: () => void, go!: () => void;
    const ready = new Promise<void>((resolve) => { admitted = resolve; });
    const release = new Promise<void>((resolve) => { go = resolve; });
    const history = withManufacturerNdaAccess(db, manufacturer.actor, async (tx, scope) => {
      admitted();
      await release;
      const [same] = (await tx.execute<{ version: number }>(
        sql`select version_number as version from nda_version where is_current`,
      )).rows;
      return { gate: scope.ndaVersionNumber, content: same!.version };
    });
    // Reject immediately if the first snapshot cannot reach the callback.
    await Promise.race([ready, history.then(() => { throw new Error('Read did not hold its snapshot'); })]);
    let receipt: Awaited<ReturnType<typeof service.publish>>;
    try {
      receipt = await service.publish(admin, request, ip);
      expect(receipt).toMatchObject({ versionNumber: 43, previousVersionNumber: 42, publishedBy: admin.id });
      const read = vi.fn(async () => 'must not reach protected payload');
      for (const slice of ['forecast', 'technical requirements']) {
        await expect(withManufacturerNdaAccess(db, manufacturer.actor, read), slice).rejects.toMatchObject({
          code: 'nda_acceptance_required', extra: { versionNumber: 43 },
        });
      }
      expect(read).not.toHaveBeenCalled();
    } finally {
      go();
    }
    await expect(history).resolves.toEqual({ gate: 42, content: 42 });
    expect(await service.publish(admin, request, ip)).toEqual(receipt!);
    await expect(service.publish(admin, { ...request, body: 'Different synthetic text' }, ip))
      .rejects.toMatchObject({ code: 'operation_key_conflict' });
    await expect(nda.accept(manufacturer.actor, { versionNumber: 42, accepted: true }, ip))
      .rejects.toMatchObject({ code: 'nda_version_changed' });
    expect(await service.detail(admin, 43, null)).toMatchObject({ body: nextBody, isCurrent: true });
    expect(await service.detail(admin, 42, null)).toMatchObject({ body: originalBody, isCurrent: false });
    const expected = { expectedAccountId: manufacturer.actor.id, expectedOrganizationId: manufacturer.org };
    const differentAccountExpectation = { ...expected, expectedAccountId: draft.actor.id };
    await expect(nda.read(manufacturer.actor, null, differentAccountExpectation))
      .rejects.toMatchObject({ code: 'nda_account_changed' });
    await expect(nda.accept(manufacturer.actor, { ...expected, expectedOrganizationId: draft.org, versionNumber: 43, accepted: true }, ip))
      .rejects.toMatchObject({ code: 'nda_account_changed' });
    expect(await nda.read(manufacturer.actor, null, expected)).toMatchObject({ accepted: false, nda: { version: 43 } });
    const accepted = await nda.accept(manufacturer.actor, { ...expected, versionNumber: 43, accepted: true }, ip);
    expect(accepted).toMatchObject({ accepted: true, profileLinked: true, nda: { version: 43 } });
    expect(await nda.accept(manufacturer.actor, { versionNumber: 43, accepted: true }, '192.0.2.18')).toEqual(accepted);
    await expect(readVersion(manufacturer.actor)).resolves.toBe(43);
    await owner.query("update user_accounts set state='blocked' where id=$1", [manufacturer.actor.id]);
    try {
      await expect(readVersion(manufacturer.actor)).rejects.toMatchObject({ code: 'forbidden' });
    } finally {
      await owner.query("update user_accounts set state='active' where id=$1", [manufacturer.actor.id]);
    }
    expect(await evidence(v42)).toEqual(originalFacts);
    expect((await owner.query(`
      select diff from audit_entries where object_id=$1 and action='nda.published'
    `, [receipt!.id])).rows).toEqual([{ diff: { version: 43, previousVersion: 42 } }]);
  });

  it('serializes two administrators on the same predecessor and never reactivates a version on a replay', async () => {
    const previous = (await service.list(admin, undefined, null)).items.find((v) => v.isCurrent)!.versionNumber;
    const first = draftPublication(previous, 'Synthetic concurrent text 1.');
    const second = draftPublication(previous, 'Synthetic concurrent text 2.');
    const outcomes = await Promise.allSettled([service.publish(admin, first, null), service.publish(otherAdmin, second, null)]);
    const win = outcomes.findIndex((r) => r.status === 'fulfilled');
    expect(win).not.toBe(-1);
    const won = outcomes[win] as PromiseFulfilledResult<Awaited<ReturnType<typeof service.publish>>>;
    expect((outcomes[1 - win] as PromiseRejectedResult).reason).toMatchObject({ code: 'nda_version_changed' });
    const latest = await service.publish(admin, draftPublication(won.value.versionNumber, 'Synthetic latest text.'), null);
    const retry = await service.publish(win === 0 ? admin : otherAdmin, win === 0 ? first : second, null);
    expect(retry).toEqual(won.value);
    const items = (await service.list(admin, undefined, null)).items;
    expect(items.filter((v) => v.isCurrent).map((v) => v.id)).toEqual([latest.id]);
    expect((await service.list(admin, latest.versionNumber, null)).items.every(
      (item) => item.versionNumber < latest.versionNumber,
    )).toBe(true);
  });

  const retryNative = (connection: pg.Pool | pg.PoolClient, input: PublishNdaVersionInput) =>
    connection.query('select id from public.publish_nda_version($1,$2,$3,$4)',
      [admin.id, input.operationKey, input.previousVersionNumber, input.body]);

  async function policyRelease(connection: pg.PoolClient, effect: 'allow' | 'deny') {
    await connection.query('begin');
    try {
      // Same writer lock as applyReleasePolicyRules; no runtime policy-write permissions.
      await connection.query('lock table public.policy_rule in share row exclusive mode');
      const changed = await connection.query(`update public.policy_rule set effect=$1
        where role='administrator' and data_class='f_forecast' and action='forecast.manage' and condition='none'`, [effect]);
      expect(changed.rowCount).toBe(1);
      await connection.query('commit');
    } catch (error) {
      await connection.query('rollback');
      throw error;
    }
  }
  async function waitForDatabaseLock(observe: () => Promise<boolean>) {
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      if (await observe()) return;
      await delay(10);
    }
    throw new Error('Expected blocked transition was not observed in PostgreSQL');
  }
  async function publicationFacts() {
    return (await owner.query(`select
      (select jsonb_agg(to_jsonb(v) order by v.version_number) from nda_version v) versions,
      (select jsonb_agg(to_jsonb(o) order by o.operation_key) from nda_publication_operation o) receipts,
      (select jsonb_agg(to_jsonb(e) order by e.id) from audit_entries e where e.action='nda.published') audit
    `)).rows[0]!;
  }

  it('denies a queued publication when an ordinary policy release removes the administrator right before it runs', async () => {
    const current = (await nda.read(manufacturer.actor)).nda.version;
    const request = draftPublication(current, 'Synthetic text awaiting the publication turn.');
    const before = await publicationFacts();
    const holder = await owner.connect();
    const release = await owner.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await holder.query('begin');
      const blocker = (await holder.query<{ pid: number }>('select pg_backend_pid() pid')).rows[0]!.pid;
      await holder.query('select pg_advisory_xact_lock(19761118,45)');
      pending = service.publish(admin, request, null).then((receipt) => receipt, (error: unknown) => error);
      // The API's preflight has passed before the native writer waits its normal turn.
      await waitForDatabaseLock(async () => (await owner.query<{ waiting: boolean }>(`select exists(
        select 1 from pg_locks l where l.locktype='advisory' and l.classid=19761118 and l.objid=45
          and l.objsubid=2 and not l.granted and $1=any(pg_blocking_pids(l.pid))) as waiting`, [blocker])).rows[0]!.waiting);
      await policyRelease(release, 'deny');
      await holder.query('commit');
      expect(await pending).toMatchObject({ code: 'forbidden' });
      await expect(retryNative(appPool, request)).rejects.toMatchObject({ code: '42501' });
      expect(await publicationFacts()).toEqual(before);
      expect((await nda.read(manufacturer.actor)).nda.version).toBe(current);
      expect(await evidence(v42)).toEqual(originalFacts);
    } finally {
      await holder.query('rollback');
      await pending;
      try { await policyRelease(release, 'allow'); }
      finally { holder.release(); release.release(); }
    }
  });

  it('holds the approved policy through the publication audit and commit, then requires current authority even for a replay', async () => {
    const current = (await nda.read(manufacturer.actor)).nda.version;
    const request = draftPublication(current, 'Synthetic text for the committed policy boundary.');
    const release = await owner.connect();
    const heldAudit = new AuditService(db);
    const append = heldAudit.record.bind(heldAudit);
    let entered!: () => void, finish!: () => void;
    const inAudit = new Promise<void>((resolve) => { entered = resolve; });
    const canCommit = new Promise<void>((resolve) => { finish = resolve; });
    vi.spyOn(heldAudit, 'record').mockImplementation(async (entry, tx) => {
      const result = await append(entry, tx);
      if (entry.action === 'nda.published') { entered(); await canCommit; }
      return result;
    });
    const writer = new NdaPublicationService(appPool, heldAudit)
      .publish(admin, request, ip).then((receipt) => ({ receipt }), (error: unknown) => ({ error }));
    let published: Awaited<ReturnType<typeof service.publish>> | undefined;
    let policy: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
    try {
      await Promise.race([inAudit, writer.then(() => { throw new Error('Publication ended before its audit barrier'); })]);
      const pid = (await release.query<{ pid: number }>('select pg_backend_pid() pid')).rows[0]!.pid;
      policy = policyRelease(release, 'deny').then(() => ({ ok: true }), (error: unknown) => ({ ok: false, error }));
      await waitForDatabaseLock(async () => (await owner.query<{ waiting: boolean }>(`select exists(
        select 1 from pg_locks where pid=$1 and not granted and relation='public.policy_rule'::regclass
          and mode='ShareRowExclusiveLock') as waiting`, [pid])).rows[0]!.waiting);
      expect((await owner.query('select version_number from nda_version where is_current')).rows[0]?.version_number)
        .toBe(current); // Outside readers still see the prior committed version.
      finish();
      const result = await writer;
      expect(result).toMatchObject({ receipt: { versionNumber: current + 1, previousVersionNumber: current } });
      if ('receipt' in result) published = result.receipt;
      expect(await policy).toEqual({ ok: true });
      const committed = await publicationFacts();
      await expect(service.publish(admin, request, ip)).rejects.toMatchObject({ code: 'forbidden' });
      await expect(retryNative(appPool, request)).rejects.toMatchObject({ code: '42501' });
      expect(await publicationFacts()).toEqual(committed);
    } finally {
      finish();
      await writer;
      await policy;
      try { await policyRelease(release, 'allow'); }
      finally { release.release(); }
    }
    expect(await service.publish(admin, request, ip)).toEqual(published);
    expect(await evidence(v42)).toEqual(originalFacts);
  });

  it('requires transaction reads that can observe current policy in the native writer', async () => {
    const current = (await nda.read(manufacturer.actor)).nda.version;
    const before = await publicationFacts();
    const writer = await appPool.connect();
    try {
      await writer.query('begin isolation level repeatable read');
      await expect(retryNative(writer, draftPublication(current))).rejects.toMatchObject({ code: '25001' });
    } finally {
      await writer.query('rollback');
      writer.release();
    }
    expect(await publicationFacts()).toEqual(before);
  });

});
