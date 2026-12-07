import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { adminAdataBulkSyncPreviewSchema, adminCompanySyncSchema, adminIntegrationsSchema, computeBinCheckDigit } from '@imbc/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import { AuditService } from '../src/common/audit.service.js';
import type { Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { QUEUES } from '../src/jobs/queues.js';
import { AdataDispatcher, quarterStart } from '../src/modules/adata/adata-dispatcher.js';
import { allowancePeriodStart, reserveAllowance } from '../src/modules/adata/allowance.js';
import { AccountLifecycleService } from '../src/modules/admin/account-lifecycle.service.js';
import {
  ADMIN_BULK_SYNC_AUDIT_ACTION, ADMIN_BULK_SYNC_ROUTE, ADMIN_SYNC_AUDIT_ACTION, AdminCompanySyncService,
} from '../src/modules/adata/admin-company-sync.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { ProfilesService } from '../src/modules/profiles/profiles.service.js';
import { JobHandlers } from '../src/worker/handlers.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';

/**
 * Решения владельца 30.11.2026 (delta v1.4): синхронизация Adata и e-Ondiris у администратора — ручной запуск по
 * компании и квартальный прогон по всем компаниям (IMBC-07, EXT-02) — и ссылка сброса пароля (AUTH-08).
 * Adata не вызывается: проверяется только постановка попыток и заданий; ответ worker имитирует запись в базе.
 */
describe.skipIf(!process.env.TEST_DATABASE_URL)('administrator integrations and password reset on the runtime role', () => {
  const role = 'admin_integrations_test_app';
  let roleCreated = false;
  let pool: pg.Pool, app: pg.Pool, db: Database, boss: PgBoss, audit: AuditService;
  let admin: AuthUser, expert: AuthUser;
  let serial = 0;
  const env = (over: Partial<Env> = {}) => ({
    SESSION_SECRET: 'a-local-only-admin-preview-test-key', PROCESS_ROLE: 'worker', ADATA_API_TOKEN: 'synthetic-unused', ADATA_MONTHLY_LIMIT: 5,
    ADATA_AUTOMATIC_DISPATCH_ENABLED: false, ADATA_QUARTERLY_SYNC_ENABLED: true, ...over,
  } as Env);
  const dispatcher = (over: Partial<Env> = {}) => new AdataDispatcher(app, boss, env(over), audit);
  const syncService = (over: Partial<Env> = {}) => new AdminCompanySyncService(app, db, boss, env({ PROCESS_ROLE: 'api', ADATA_QUARTERLY_SYNC_ENABLED: false, ...over }), audit);

  beforeAll(async () => {
    pool = openTestPool();
    await resetDatabase(pool);
    await migrateThrough(pool);
    const escaped = pg.escapeIdentifier(role);
    await pool.query(`create role ${escaped} nologin`);
    roleCreated = true;
    await applyAppRoleGrants(pool, role);
    boss = new PgBoss({ connectionString: process.env.TEST_DATABASE_URL, schema: 'pgboss_auth_test', schedule: false });
    await boss.start();
    await boss.createQueue(QUEUES.adataPrefill);
    await boss.createQueue(QUEUES.adminPasswordReset);
    await boss.createQueue(QUEUES.identitySync);
    await pool.query(`grant usage on schema pgboss_auth_test to ${escaped};
      grant select,insert,update,delete on all tables in schema pgboss_auth_test to ${escaped}`);
    app = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c role=${role}`, max: 5 });
    db = drizzle(app, { schema, casing: 'snake_case' });
    audit = new AuditService(db);
    const org = (await pool.query("select id from organizations where type='imbc'")).rows[0].id;
    const make = async (r: 'administrator' | 'expert'): Promise<AuthUser> => {
      const email = `${randomUUID()}@admin-integrations.local`;
      const { rows: [account] } = await pool.query(
        "insert into user_accounts(organization_id,email,role,state) values ($1,$2,$3,'active') returning id",
        [org, email, r],
      );
      return { id: account.id, role: r, email, fullName: null, organizationId: org, organizationType: 'imbc', locale: 'en' };
    };
    [admin, expert] = await Promise.all([make('administrator'), make('expert')]);
  }, 120000);

  afterAll(async () => {
    await app?.end();
    await boss?.stop();
    if (roleCreated) {
      const escaped = pg.escapeIdentifier(role);
      await pool.query(`drop owned by ${escaped};drop role ${escaped}`);
    }
    await pool?.end();
  });

  /** Invented company with a checksum-valid BIN and a Draft profile; nothing is copied from real data. */
  function nextBin(valid = true) {
    let bin = '';
    while (!bin) {
      const prefix = String(20000000000 + 7919 * ++serial);
      const digit = computeBinCheckDigit(prefix);
      if (digit !== null) bin = prefix + (valid ? digit : (digit + 1) % 10);
    }
    return bin;
  }
  async function company(options: { validBin?: boolean; bin?:string } = {}) {
    const bin = options.bin ?? nextBin(options.validBin !== false);
    const poolDb = drizzle(pool, { schema, casing: 'snake_case' });
    const [org] = await poolDb.insert(schema.organizations).values({ bin, name: 'Invented company', type: 'manufacturer' }).returning();
    const [user] = await poolDb.insert(schema.userAccounts).values({
      organizationId: org!.id, email: `${randomUUID()}@admin-integrations.local`, role: 'manufacturer', state: 'active',
    }).returning();
    const profileId = await new ProfilesService(poolDb).ensureDraft(org!.id, user!.id);
    return { profileId, organizationId: org!.id, bin };
  }
  const jobs = async (name: string) => (await pool.query(
    "select data from pgboss_auth_test.job where name=$1 and state='created' order by created_on", [name])).rows.map((r) => r.data);
  const attempts = async (profileId: string) => (await pool.query(`select a.id,a.trigger,a.state,a.request_sent_at
    from external_check_attempt a join external_check c on c.id=a.external_check_id where c.profile_id=$1 order by a.requested_at,a.id`,
  [profileId])).rows;
  /** What the provider worker would record after the request was sent; no Adata call happens here. */
  const answer = async (profileId: string, state = 'received', failure: string | null = null) => pool.query(`
    update external_check_attempt a set state=$2,request_sent_at=coalesce(a.request_sent_at,a.requested_at),
      completed_at=coalesce(a.completed_at,a.requested_at),failure=$3
    from external_check c where c.id=a.external_check_id and c.profile_id=$1 and a.state in ('queued','polling')`,
  [profileId, state, failure]);
  const answerAll = () => pool.query(`update external_check_attempt set state='received',
    request_sent_at=coalesce(request_sent_at,requested_at),completed_at=coalesce(completed_at,requested_at)
    where state in ('queued','polling')`);
  const problem = (code: string, status = 409) => expect.objectContaining({ status, code });
  const failure = async (run: Promise<unknown>) => {
    try { await run; } catch (error) {
      const e = error as { getStatus?: () => number; code?: string };
      return { status: e.getStatus?.(), code: e.code };
    }
    throw new Error('expected a refusal');
  };

  it('quarterly sweep: off by default; queues every company once per quarter within the allowance and carries the rest', async () => {
    const companies = await Promise.all([1, 2, 3, 4, 5].map(() => company()));
    const covered = await company();
    const archived = await company();
    const invalid = await company({ validBin: false });
    await pool.query("update manufacturer_profile set bin_check_digit_valid=false where id=$1", [invalid.profileId]);
    await pool.query("insert into admin_registry_state(profile_id,archived,version,changed_by) values($1,true,1,$2)",
      [archived.profileId, admin.id]);
    const first = new Date('2027-01-02T06:00:00Z'); // 2 January in Almaty: quarter 2027-01-01, allowance 2026-12-04.
    expect(quarterStart(first)).toBe('2027-01-01');
    expect(quarterStart(first, 1)).toBe('2027-04-01');
    // An SME check sent in this quarter already covers the company.
    await pool.query(`insert into external_check(profile_id,organization_id,connector) values($1,$2,'adata')`,
      [covered.profileId, covered.organizationId]);
    await pool.query(`insert into external_check_attempt(external_check_id,trigger,state,bin,requested_at,request_sent_at,completed_at)
      select id,'sme_rerun','unavailable',$2,$3,$3,$3 from external_check where profile_id=$1`,
    [covered.profileId, covered.bin, '2027-01-01T03:00:00Z']);

    // Off by default and on the stand: the flag, the worker role, a token and a positive allowance are all required.
    for (const gate of [{ ADATA_QUARTERLY_SYNC_ENABLED: false }, { PROCESS_ROLE: 'api' }, { ADATA_API_TOKEN: undefined },
      { ADATA_MONTHLY_LIMIT: 0 }] as const)
      expect(await dispatcher(gate).run(first)).toBe(0);
    expect((await pool.query('select count(*)::int n from adata_quarterly_run')).rows[0].n).toBe(0);

    // Allowance 3: three companies now, the other two stay due and are not lost.
    expect(await dispatcher({ ADATA_MONTHLY_LIMIT: 3 }).run(first)).toBe(3);
    expect(await dispatcher({ ADATA_MONTHLY_LIMIT: 3 }).run(first)).toBe(0);
    expect((await pool.query('select quarter_start::text q,dispatched,remaining,completed_at from adata_quarterly_run')).rows)
      .toEqual([{ q: '2027-01-01', dispatched: 3, remaining: 2, completed_at: null }]);
    const queuedNow = (await Promise.all(companies.map(async (c) => (await attempts(c.profileId)).length))).reduce((a, b) => a + b, 0);
    expect(queuedNow).toBe(3);
    expect(await attempts(covered.profileId)).toHaveLength(1);
    expect(await attempts(archived.profileId)).toEqual([]);
    expect(await attempts(invalid.profileId)).toEqual([]);
    expect((await jobs(QUEUES.adataPrefill)).map((d) => Object.keys(d))).toEqual([['attemptId'], ['attemptId'], ['attemptId']]);
    const diffs = (await pool.query(`select diff from audit_entries where action='adata.read_requested'`)).rows.map((r) => r.diff);
    expect(diffs).toEqual(Array(3).fill({ origin: 'quarterly', requeued: false, quarter: '2027-01-01' }));

    // The worker sends the three and spends the period allowance: nothing more until the next allowance period.
    for (const c of companies) await answer(c.profileId);
    await pool.query("insert into adata_allowance(period_start,used) values($1,3)", [allowancePeriodStart(first)]);
    expect(await dispatcher({ ADATA_MONTHLY_LIMIT: 3 }).run(new Date('2027-01-03T06:00:00Z'))).toBe(0);
    expect((await pool.query('select remaining,completed_at from adata_quarterly_run')).rows).toEqual([{ remaining: 2, completed_at: null }]);

    const nextPeriod = new Date('2027-01-05T06:00:00Z'); // Allowance period 2027-01-04, same quarter.
    expect(await dispatcher({ ADATA_MONTHLY_LIMIT: 3 }).run(nextPeriod)).toBe(2);
    // In-flight attempts keep the run open: one may still end without a request.
    expect((await pool.query('select dispatched,remaining,completed_at from adata_quarterly_run')).rows)
      .toEqual([{ dispatched: 5, remaining: 0, completed_at: null }]);
    for (const c of companies) await answer(c.profileId);
    expect(await dispatcher({ ADATA_MONTHLY_LIMIT: 3 }).run(new Date('2027-01-05T07:00:00Z'))).toBe(0);
    const [done] = (await pool.query('select completed_at from adata_quarterly_run')).rows;
    expect(done.completed_at).toBeInstanceOf(Date);
    for (const c of companies) expect((await attempts(c.profileId)).map((a) => a.trigger)).toEqual(['quarterly']);

    // The next quarter starts a new run over every company again (the covered SME check was last quarter).
    const april = new Date('2027-04-01T06:00:00Z');
    expect(await dispatcher({ ADATA_MONTHLY_LIMIT: 10 }).run(april)).toBe(6);
    expect((await pool.query("select remaining from adata_quarterly_run where quarter_start='2027-04-01'")).rows)
      .toEqual([{ remaining: 0 }]);
    for (const c of [...companies, covered]) await answer(c.profileId);
    await boss.deleteAllJobs(QUEUES.adataPrefill);

    // With the sweep on, the rolling three-month renewal of `eligible` does not read a checked company a second time.
    expect(await dispatcher({ ADATA_MONTHLY_LIMIT: 10, ADATA_AUTOMATIC_DISPATCH_ENABLED: true })
      .run(new Date('2027-06-30T06:00:00Z'))).toBe(0);
  });

  it('manual company sync: one job until the result, quota and denial, result and failure visible, audit', async () => {
    const target = await company();
    const scopeHash = 'a'.repeat(64);
    await pool.query(`insert into e_ondiris_sync_scope(bin,accepted_observed_at,accepted_scope_hash,provenance)
      values($1,'2026-11-01T00:00:00Z',$2,'synthetic')`, [target.bin, scopeHash]);
    await pool.query(`insert into e_ondiris_profile_refresh(bin,requested_observed_at,requested_scope_hash,state,
      applied_observed_at,applied_scope_hash) values($1,'2026-11-01T00:00:00Z',$2,'applied','2026-11-01T00:00:00Z',$2)`,
    [target.bin, scopeHash]);
    const service = syncService();
    const before = adminCompanySyncSchema.parse(await service.read(admin, target.profileId));
    expect(before).toMatchObject({ running: false, adata: { state: 'none' }, eOndiris: { state: 'applied' }, lastRequestedAt: null });

    const started = adminCompanySyncSchema.parse(await service.request(admin, target.profileId, '127.0.0.1'));
    expect(started).toMatchObject({ running: true, adata: { state: 'queued', failure: null }, eOndiris: { state: 'pending' } });
    expect(started.lastRequestedAt).not.toBeNull();
    const [attempt] = await attempts(target.profileId);
    expect(attempt).toMatchObject({ trigger: 'admin_sync', state: 'queued', request_sent_at: null });
    expect(await jobs(QUEUES.adataPrefill)).toEqual([{ attemptId: attempt.id }]);

    // A second click while the job runs is refused and queues nothing.
    expect(await failure(service.request(admin, target.profileId, null))).toEqual(problem('sync_in_progress'));
    expect(await jobs(QUEUES.adataPrefill)).toHaveLength(1);
    expect(await attempts(target.profileId)).toHaveLength(1);

    // The provider worker's failure and the applied local copy are what the administrator sees next.
    await answer(target.profileId, 'unavailable', 'no_answer');
    await pool.query("update e_ondiris_profile_refresh set state='applied',last_attempt_at=now() where bin=$1", [target.bin]);
    expect(adminCompanySyncSchema.parse(await service.read(admin, target.profileId))).toMatchObject({
      running: false, adata: { state: 'unavailable', failure: 'no_answer' }, eOndiris: { state: 'applied' },
    });
    expect((await pool.query(`select user_id,organization_id,object_type,diff,ip::text from audit_entries
      where action=$1 and object_id=$2`, [ADMIN_SYNC_AUDIT_ACTION, target.profileId])).rows).toEqual([{
      user_id: admin.id, organization_id: target.organizationId, object_type: 'manufacturer_profile',
      diff: { attemptId: attempt.id, trigger: 'admin_sync', eOndiris: 'requested' }, ip: '127.0.0.1/32',
    }]);

    // The allowance of the current period is taken: refused before any attempt or job.
    await boss.deleteAllJobs(QUEUES.adataPrefill);
    await pool.query(`insert into adata_allowance(period_start,used) values($1,5)
      on conflict(period_start) do update set used=5`, [allowancePeriodStart(new Date())]);
    expect(await failure(service.request(admin, target.profileId, null))).toEqual(problem('adata_quota_exhausted'));
    expect(await failure(syncService({ ADATA_MONTHLY_LIMIT: 0 }).request(admin, target.profileId, null)))
      .toEqual(problem('adata_quota_exhausted'));
    expect(await attempts(target.profileId)).toHaveLength(1);
    await pool.query('update adata_allowance set used=0 where period_start=$1', [allowancePeriodStart(new Date())]);

    // A company without a local e-Ondiris copy still gets its Adata attempt; e-Ondiris reports no source.
    const plain = await company();
    expect(adminCompanySyncSchema.parse(await service.request(admin, plain.profileId, null)))
      .toMatchObject({ running: true, adata: { state: 'queued' }, eOndiris: { state: 'no_source', observedAt: null } });
    // An invalid BIN never reaches Adata.
    const broken = await company({ validBin: false });
    expect(await failure(service.request(admin, broken.profileId, null))).toEqual(problem('bin_invalid'));
    expect(await failure(service.request(admin, randomUUID(), null))).toEqual(problem('not_found', 404));

    // GEN-08: the neighbouring IMBC role has no grant; the refusal is audited after rollback.
    expect(await failure(service.request(expert, target.profileId, null))).toEqual(problem('forbidden', 403));
    expect((await pool.query(`select outcome from audit_entries where user_id=$1 and action='external_sync.run'`, [expert.id])).rows)
      .toEqual([{ outcome: 'denied' }]);
    await expect(service.read(expert, target.profileId)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(service.integrations(expert)).rejects.toMatchObject({ code: 'forbidden' });

    const view = adminIntegrationsSchema.parse(await service.integrations(admin, new Date('2027-05-10T06:00:00Z')));
    expect(view.quarterly).toEqual({
      enabled: false,
      lastRun: expect.objectContaining({ quarterStart: '2027-04-01', remaining: 0 }),
      nextRunAt: '2027-06-30T19:00:00.000Z',
    });
    expect(view.allowance).toMatchObject({ periodStart: '2027-05-04', limit: 5 });
    expect(adminIntegrationsSchema.parse(await syncService({ ADATA_QUARTERLY_SYNC_ENABLED: true }).integrations(admin)).quarterly.enabled)
      .toBe(true);
  });

  // Решение владельца 06.12.2026: «Запустить синхронизацию» Adata по всем компаниям (IMBC-07, EXT-02, GEN-08).
  it('bulk Adata run: preview, 409 on a changed number, quota room, idempotency, numbers-only audit, rights', async () => {
    const now = new Date('2027-07-10T06:00:00Z'), period = allowancePeriodStart(now);
    // Companies of the earlier cases leave the scope and their in-flight attempts end: the counts below are exact.
    await pool.query(`insert into admin_registry_state(profile_id,archived,version,changed_by)
      select id,true,1,$1 from manufacturer_profile on conflict (profile_id) do update set archived=true`, [admin.id]);
    await answerAll();
    await boss.deleteAllJobs(QUEUES.adataPrefill);

    const fresh = await Promise.all([1, 2, 3, 4].map(() => company()));
    // Checked before: it waited less than the never-checked companies, so a partial run leaves it for later.
    const checked = await company();
    await pool.query(`insert into external_check(profile_id,organization_id,connector) values($1,$2,'adata')`,
      [checked.profileId, checked.organizationId]);
    await pool.query(`insert into external_check_attempt(external_check_id,trigger,state,bin,requested_at,request_sent_at,completed_at)
      select id,'quarterly','received',$2,$3,$3,$3 from external_check where profile_id=$1`,
    [checked.profileId, checked.bin, '2027-06-01T03:00:00Z']);
    // Out of scope: an attempt already queued (it also holds one unit of room), archived, invalid BIN, deleted
    // organization, mock check, an SME journal run of the BIN.
    const queued = await company();
    await pool.query(`insert into external_check(profile_id,organization_id,connector) values($1,$2,'adata')`,
      [queued.profileId, queued.organizationId]);
    await pool.query(`insert into external_check_attempt(external_check_id,trigger,state,bin)
      select id,'admin_sync','queued',$2 from external_check where profile_id=$1`, [queued.profileId, queued.bin]);
    const archived = await company();
    await pool.query("insert into admin_registry_state(profile_id,archived,version,changed_by) values($1,true,1,$2)",
      [archived.profileId, admin.id]);
    const invalid = await company({ validBin: false });
    await pool.query('update manufacturer_profile set bin_check_digit_valid=false where id=$1', [invalid.profileId]);
    const deleted = await company();
    await pool.query('insert into admin_organization_deletion(organization_id,deleted_by) values($1,$2)', [deleted.organizationId, admin.id]);
    const mock = await company();
    await pool.query(`insert into external_check(profile_id,organization_id,connector,is_mock) values($1,$2,'adata',true)`,
      [mock.profileId, mock.organizationId]);
    const journalBin = nextBin();
    await pool.query(`insert into sme_diligence_run(actor_id,idempotency_key,input_sha,bin,company_name,basis)
      values($1,gen_random_uuid(),repeat('a',64),$2,'Invented company','Synthetic basis')`, [expert.id, journalBin]);
    const journal = await company({bin:journalBin});
    await pool.query(`insert into adata_allowance(period_start,used) values($1,2)
      on conflict(period_start) do update set used=2`, [period]);

    // Room: limit 8 − 2 spent − 1 queued attempt − 1 standalone journal = 4; five companies can be checked, four will be.
    const service = syncService({ ADATA_MONTHLY_LIMIT: 8 });
    const { confirmation } = await service.bulkPreview(admin,now);
    expect(adminAdataBulkSyncPreviewSchema.parse(await service.bulkPreview(admin, now)))
      .toMatchObject({ eligible: 5, willQueue: 4, remaining: 4, limit: 8, used: 2 });

    // The window's number is stale: 409 with the server's number, nothing queued and no audit event.
    const key = randomUUID();
    const stale = await service.bulkRequest(admin, { confirmation, expectedCount: 5 }, key, null, now).catch((e: unknown) => e);
    expect(stale).toMatchObject({ code: 'adata_bulk_count_changed', extra: { preview: { eligible: 5, willQueue: 4 } } });
    expect(await jobs(QUEUES.adataPrefill)).toEqual([]);

    // A different eligible BIN with exactly the same count and quota must require a new confirmation.
    await pool.query('update admin_registry_state set archived=false where profile_id=$1', [archived.profileId]);
    await pool.query("insert into admin_registry_state(profile_id,archived,version,changed_by) values($1,true,1,$2)", [fresh[0]!.profileId,admin.id]);
    const swapped = await service.bulkPreview(admin,now);
    expect(swapped).toMatchObject({willQueue:4,remaining:4,eligible:5});
    expect(swapped.confirmation).not.toBe(confirmation);
    expect(await failure(service.bulkRequest(admin,{confirmation,expectedCount:4},key,null,now))).toEqual(problem('adata_bulk_count_changed'));
    await pool.query('delete from admin_registry_state where profile_id=$1', [fresh[0]!.profileId]);
    await pool.query('update admin_registry_state set archived=true where profile_id=$1',[archived.profileId]);
    expect(await failure(service.bulkRequest(admin,{confirmation,expectedCount:4},key,null,new Date(+now+600_000)))).toEqual(problem('adata_bulk_count_changed'));
    expect(await failure(service.bulkRequest(admin,{confirmation,expectedCount:4},key,null,new Date(+now-1_000)))).toEqual(problem('adata_bulk_count_changed'));
    expect(await jobs(QUEUES.adataPrefill)).toEqual([]);

    const together = await Promise.all([1,2].map(()=>service.bulkRequest(admin,{confirmation,expectedCount:4},key,'127.0.0.1',now)));
    expect(together.map(r=>r.replayed).sort()).toEqual([false,true]);
    const result = together.find(r=>!r.replayed)!;
    expect(result).toEqual({ queued: 4, remaining: 0, limit: 8, used: 2, replayed: false });
    const staged = [];
    for (const c of fresh) {
      const list = await attempts(c.profileId);
      expect(list).toMatchObject([{ trigger: 'admin_sync', state: 'queued', request_sent_at: null }]);
      staged.push(list[0].id);
    }
    expect((await attempts(checked.profileId)).map((a) => a.trigger)).toEqual(['quarterly']);
    for (const c of [archived, invalid, deleted, mock, journal]) expect(await attempts(c.profileId)).toEqual([]);
    expect(await attempts(queued.profileId)).toHaveLength(1);
    expect((await jobs(QUEUES.adataPrefill)).map((d) => d.attemptId).sort()).toEqual(staged.sort());
    // The latest-attempt pointer is the new attempt, as after the one-company run.
    expect((await pool.query(`select count(*)::int n from external_check c join external_check_attempt a on a.id=c.latest_attempt_id
      where a.trigger='admin_sync' and c.profile_id = any($1::uuid[])`, [fresh.map((c) => c.profileId)])).rows[0].n).toBe(4);
    // The quota is the shared `adata_allowance`: the worker reserves a unit when it sends; queueing spends nothing.
    expect((await pool.query('select used from adata_allowance where period_start=$1', [period])).rows).toEqual([{ used: 2 }]);

    // Same Idempotency-Key: the first answer again, no second set of jobs; with another number it is a conflict.
    expect(await service.bulkRequest(admin, { confirmation, expectedCount: 4 }, key, null, now)).toEqual({ ...result, replayed: true });
    // Replay is a stored result, even after expiry, monthly reset and a different configured quota.
    expect(await syncService({ADATA_MONTHLY_LIMIT:1}).bulkRequest(admin,{expectedCount:4,confirmation},key,null,new Date(+now+35*86400000))).toEqual({...result,replayed:true});
    expect(await failure(service.bulkRequest(admin,{expectedCount:4,confirmation:swapped.confirmation},key,null,now))).toEqual(problem('idempotency_conflict'));
    await expect(service.bulkPreview({...admin,organizationId:expert.id}, now)).rejects.toMatchObject({code:'forbidden'});
    expect(await jobs(QUEUES.adataPrefill)).toHaveLength(4);
    expect(await failure(service.bulkRequest(admin, { confirmation, expectedCount: 1 }, key, null, now))).toEqual(problem('idempotency_conflict'));

    // The room is taken now: nothing more to queue; a new key with the old number is refused.
    expect(await service.bulkPreview(admin, now)).toMatchObject({ eligible: 1, willQueue: 0, remaining: 0, limit: 8, used: 2 });
    expect(await failure(service.bulkRequest(admin, { confirmation, expectedCount: 1 }, randomUUID(), null, now)))
      .toEqual(problem('adata_bulk_count_changed'));
    expect(await syncService({ ADATA_MONTHLY_LIMIT: 0 }).bulkPreview(admin, now))
      .toMatchObject({ eligible: 1, willQueue: 0, remaining: 0, limit: 0, used: 2 });
    expect(await jobs(QUEUES.adataPrefill)).toHaveLength(4);

    // One audit event with numbers only: no BIN, no company.
    const events = (await pool.query(`select user_id,object_type,object_id,diff,ip::text from audit_entries where action=$1`,
      [ADMIN_BULK_SYNC_AUDIT_ACTION])).rows;
    expect(events).toEqual([{
      user_id: admin.id, object_type: 'adata_bulk_sync', object_id: key,
      diff: { queued: 4, remaining: 0, limit: 8, used: 2 }, ip: '127.0.0.1/32',
    }]);
    const text = JSON.stringify(events);
    for (const c of [...fresh, checked]) {
      expect(text).not.toContain(c.bin);
      expect(text).not.toContain(c.profileId);
    }

    // Input: the key and a positive number are required.
    await expect(service.bulkRequest(admin, { confirmation, expectedCount: 1 }, undefined, null, now)).rejects.toBeInstanceOf(ZodError);
    await expect(service.bulkRequest(admin, { confirmation, expectedCount: 0 }, randomUUID(), null, now)).rejects.toBeInstanceOf(ZodError);

    // GEN-08: the neighbouring IMBC role has no grant; the refusal is audited after rollback.
    expect(await failure(service.bulkRequest(expert, { confirmation, expectedCount: 1 }, randomUUID(), null, now))).toEqual(problem('forbidden', 403));
    expect((await pool.query(`select outcome from audit_entries where user_id=$1 and action='external_sync.run' and object_id=$2`,
      [expert.id, ADMIN_BULK_SYNC_ROUTE])).rows).toEqual([{ outcome: 'denied' }]);
    await expect(service.bulkPreview(expert, now)).rejects.toMatchObject({ code: 'forbidden' });
    // The two real reservation paths share priority without charging in advance. Every simulated debit rolls back.
    const oldJournal=(await pool.query('select id from sme_diligence_run where bin=$1',[journal.bin])).rows[0].id;
    const newcomer=(await pool.query(`insert into sme_diligence_run(actor_id,idempotency_key,input_sha,bin,company_name,basis)
      values ($1,gen_random_uuid(),repeat('b',64),$2,'Local test','Local test') returning id`,[expert.id,nextBin()])).rows[0].id;
    const paid = async (intent:{attemptId:string}|{journalId:string},at=period) => {
      const rollback=new Error('rollback test reservation'); let can=false;
      await db.transaction(async tx=>{can=await reserveAllowance(tx,at,8,intent);throw rollback;}).catch(e=>{if(e!==rollback)throw e;});
      return can;
    };
    expect(await paid({journalId:newcomer})).toBe(false);
    expect(await paid({journalId:oldJournal})).toBe(true);
    expect(await paid({attemptId:(await attempts(queued.profileId))[0].id})).toBe(true);
    expect(await paid({attemptId:staged[0]!})).toBe(true);
    expect(await paid({journalId:newcomer},'2027-08-04')).toBe(true); // no hold in the new allowance period
    await pool.query("update external_check_attempt set state='not_configured',completed_at=clock_timestamp() where id=$1",[staged[0]]);
    expect(await paid({journalId:newcomer})).toBe(true); // cancelled without spending
    await pool.query("update external_check_attempt set state='queued',requested_at=clock_timestamp()+interval '1 second',completed_at=null where id=$1",[staged[0]]);
    expect(await paid({journalId:newcomer})).toBe(true); // the old claim does not revive with a recycled attempt
    expect((await pool.query('select used from adata_allowance where period_start=$1',[period])).rows).toEqual([{used:2}]);

    await boss.deleteAllJobs(QUEUES.adataPrefill);
  });

  it('disjoint single and bulk admin requests compete for one remaining unit without spending it', async () => {
    const now = new Date('2028-03-07T12:00:00Z');
    await pool.query(`insert into admin_registry_state(profile_id,archived,version,changed_by)
      select id,true,1,$1 from manufacturer_profile on conflict(profile_id) do update set archived=true`,[admin.id]);
    await answerAll();
    const [first, other] = (await Promise.all([company(),company()])).sort((a,b)=>a.profileId.localeCompare(b.profileId));
    const {rows:[another]} = await pool.query<{id:string}>(`insert into user_accounts(organization_id,email,role,state)
      values($1,$2,'administrator','active') returning id`,[admin.organizationId,randomUUID()+'@admin-integrations.local']);
    const anotherAdmin:AuthUser={...admin,id:another!.id};
    const probe=await syncService({ADATA_MONTHLY_LIMIT:50}).bulkPreview(admin,now);
    const svc=syncService({ADATA_MONTHLY_LIMIT:51-probe.remaining}), preview=await svc.bulkPreview(admin,now);
    expect(preview).toMatchObject({eligible:2,willQueue:1,remaining:1});
    const blocker=await pool.connect();
    const requestKey=randomUUID();
    let bulk:Promise<unknown>|undefined, single:Promise<unknown>|undefined;
    try {
      await blocker.query('begin');
      await blocker.query('select id from manufacturer_profile where id=$1 for no key update',[first!.profileId]);
      bulk=svc.bulkRequest(admin,{expectedCount:1,confirmation:preview.confirmation},requestKey,null,now).catch(e=>e);
      await vi.waitFor(async()=>expect((await pool.query(`select 1 from pg_locks where locktype='advisory'
        and classid=2146711149 and objid=0 and granted`)).rowCount).toBeGreaterThan(0),{timeout:1500,interval:10});
      single=svc.request(anotherAdmin,other!.profileId,null,now).catch(e=>e);
      await vi.waitFor(async()=>expect((await pool.query(`select 1 from pg_locks where locktype='advisory'
        and classid=2146711149 and objid=0 and not granted`)).rowCount).toBeGreaterThan(0),{timeout:1500,interval:10});
    } finally { await blocker.query('rollback'); blocker.release(); }
    expect(await bulk).toMatchObject({queued:1,remaining:0,used:0});
    expect(await single).toMatchObject({code:'adata_quota_exhausted'});
    await expect(svc.bulkRequest(anotherAdmin,{expectedCount:1,confirmation:preview.confirmation},requestKey,null,now))
      .rejects.toMatchObject({code:'idempotency_conflict'});
    expect(await attempts(first!.profileId)).toHaveLength(1);
    expect(await attempts(other!.profileId)).toHaveLength(0);
    expect((await pool.query('select used from adata_allowance where period_start=$1',[allowancePeriodStart(now)])).rows).toEqual([]);
    await boss.deleteAllJobs(QUEUES.adataPrefill);
  });

  it('password reset link: active accounts only, at most once a minute, Keycloak UPDATE_PASSWORD email, no link to the admin', async () => {
    const keycloak = {
      sendPasswordEmail: vi.fn().mockResolvedValue(undefined),
      updateUser: vi.fn(), logoutUser: vi.fn(), deleteUser: vi.fn(),
    };
    const lifecycle = new AccountLifecycleService(app, boss, keycloak as never, audit);
    const handlers = new JobHandlers(db, {} as never, {} as Env, audit, keycloak as never, {} as never, {} as never, app, boss);
    const org = (await pool.query("insert into organizations(type,name) values('operator','Synthetic operator') returning id")).rows[0].id;
    const subject = randomUUID();
    const { rows: [target] } = await pool.query(`insert into user_accounts(organization_id,email,role,state,idp_subject)
      values($1,$2,'operator','active',$3) returning id`, [org, `${randomUUID()}@reset.local`, subject]);

    const result = await lifecycle.sendPasswordReset(admin, target.id, '127.0.0.1');
    expect(result.account).toMatchObject({ id: target.id, state: 'active' });
    expect(JSON.stringify(result)).not.toMatch(/http|token|link/iu);
    const queued = await jobs(QUEUES.adminPasswordReset);
    expect(queued).toEqual([{ accountId: target.id }]);
    expect((await pool.query(`select user_id,diff,is_account_event from audit_entries
      where action='account.password_reset_sent' and object_id=$1`, [target.id])).rows)
      .toEqual([{ user_id: admin.id, diff: { via: 'email' }, is_account_event: true }]);

    // Repeat within a minute: refused, no second job.
    expect(await failure(lifecycle.sendPasswordReset(admin, target.id, null))).toEqual(problem('password_reset_too_soon', 429));
    expect(await jobs(QUEUES.adminPasswordReset)).toHaveLength(1);

    // The worker sends exactly the execute-actions UPDATE_PASSWORD email through Keycloak.
    await handlers.sendAdminPasswordReset(queued[0]);
    expect(keycloak.sendPasswordEmail).toHaveBeenCalledExactlyOnceWith(subject, ['UPDATE_PASSWORD']);
    expect(keycloak.logoutUser).not.toHaveBeenCalled();

    // After a minute the administrator may send it again.
    await pool.query(`update audit_entries set at=at-interval '61 seconds'
      where action='account.password_reset_sent' and object_id=$1`, [target.id]);
    await lifecycle.sendPasswordReset(admin, target.id, null);
    expect(await jobs(QUEUES.adminPasswordReset)).toHaveLength(2);

    // A blocked account gets nothing: the request is refused, and a job queued before the block sends nothing.
    await pool.query("update user_accounts set state='blocked' where id=$1", [target.id]);
    expect(await failure(lifecycle.sendPasswordReset(admin, target.id, null))).toEqual(problem('not_active'));
    keycloak.sendPasswordEmail.mockClear();
    await handlers.sendAdminPasswordReset({ accountId: target.id });
    expect(keycloak.sendPasswordEmail).not.toHaveBeenCalled();
    for (const state of ['invited', 'inactive'] as const) {
      await pool.query('update user_accounts set state=$2 where id=$1', [target.id, state]);
      expect(await failure(lifecycle.sendPasswordReset(admin, target.id, null))).toEqual(problem('not_active'));
    }
    // GEN-08: an expert is not an account manager.
    await pool.query("update user_accounts set state='active' where id=$1", [target.id]);
    expect(await failure(lifecycle.sendPasswordReset(expert, target.id, null))).toEqual(problem('forbidden', 403));
  });
});
