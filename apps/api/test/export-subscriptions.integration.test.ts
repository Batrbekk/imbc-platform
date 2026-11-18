// OPR-15–18, NOT-26: actual journal and runtime role, synthetic accounts and storage metadata only.
import 'reflect-metadata';
import { exportSubscriptionSchema } from '@imbc/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { describe, expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyMigrations } from '../src/database/migrator.js';
import * as schema from '../src/database/schema/index.js';
import { QUEUES } from '../src/jobs/queues.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { ExportSubscriptionsController } from '../src/modules/catalog/export-subscriptions.controller.js';
import { ExportSubscriptionsService } from '../src/modules/catalog/export-subscriptions.service.js';
import { reconcileLegacyFileStorage } from '../src/modules/files/file-storage-reconciliation.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import { AccountInactivityJob } from '../src/worker/account-inactivity.job.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './support/absent-file-cutover-fixture.js';
import { openTestPool, resetDatabase } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { writeNativeArtifact } from './support/native-artifacts.js';

const dir = fileURLToPath(new URL('../drizzle', import.meta.url));
const previous = '0051_technical_requirements';
const current = '0052_export_subscription_foundation';
const route = '/api/v1/catalog/subscriptions';
const scopeOf = (user: AuthUser) => ({ expectedAccountId: user.id, expectedOrganizationId: user.organizationId });
const checksum = createHash('sha256').update('synthetic export').digest('hex');

describe.skipIf(!process.env.TEST_DATABASE_URL)('subscriptions on the scoped production runtime role', () => {
  it('upgrades without reset, protects personal management/downloads and records exactly one due outcome', async () => {
    const owner = openTestPool();
    const role = 'subscription_' + randomUUID().replaceAll('-', '');
    const roleSql = pg.escapeIdentifier(role);
    let app: pg.Pool | undefined;
    let boss: PgBoss | undefined;
    let http: HttpStand | undefined;
    let createdRole = false;
    try {
      await resetDatabase(owner);
      const apply = (untilTag: string) => applyMigrations(owner, dir, undefined, { untilTag });
      await apply('0032_file_cutover_prepare');
      const drain = absentLegacyFixtureProcesses(owner);
      await retireLegacyFileQueues(owner, 'pgboss_auth_test', drain);
      await reconcileLegacyFileStorage(owner, new MissingLegacyFixtureStorage(), {
        filesBucket: 'subscription-fixture-files', legacyBucket: 'subscription-fixture-legacy', drain,
      });
      await apply(previous);

      const org = (await owner.query<{ id: string }>(
        "insert into organizations(type,name) values('operator','Synthetic export operator') returning id",
      )).rows[0]!.id;
      async function user(part: string): Promise<AuthUser> {
        const email = `${part}@subscription-fixture.local`;
        const { rows } = await owner.query<{ id: string }>(
          "insert into user_accounts(organization_id,role,state,email) values($1,'operator','active',$2) returning id",
          [org, email],
        );
        return { id: rows[0]!.id, organizationId: org, organizationType: 'operator', role: 'operator', email, fullName: null, locale: 'en' };
      }
      const actor = await user('owner');
      const colleague = await user('colleague');
      const legacy = (await owner.query<{ id: string }>(
        "insert into export_subscriptions(owner_id,name,filters,format,period) values($1,'Legacy schedule','{}','csv','monthly') returning id",
        [actor.id],
      )).rows[0]!.id;
      const installed = () => owner.query<{ hash: string }>('select hash from drizzle.__drizzle_migrations order by id');
      const prefix = (await installed()).rows;
      await apply(current);
      expect((await installed()).rows).toEqual([...prefix, {
        hash: createHash('sha256').update(await readFile(`${dir}/${current}.sql`)).digest('hex'),
      }]);
      expect((await owner.query('select create_key,next_due_at from export_subscriptions where id=$1', [legacy])).rows[0])
        .toEqual({ create_key: null, next_due_at: null });

      const password = randomUUID();
      await owner.query(`create role ${roleSql} login password ${pg.escapeLiteral(password)}`);
      createdRole = true;
      await applyAppRoleGrants(owner, role);
      const url = new URL(process.env.TEST_DATABASE_URL!);
      url.username = role;
      url.password = password;
      app = new pg.Pool({ connectionString: url.href, max: 4 });
      const db = drizzle(app, { schema, casing: 'snake_case' });
      const subscription = new ExportSubscriptionsService(db, new AuditService(db));
      http = await startHttp({
        controllers: [ExportSubscriptionsController], actors: { operator: actor },
        actorsBySession: { 'operator-next': colleague },
        providers: [{ provide: ExportSubscriptionsService, useValue: subscription }],
      });

      expect((await http.get(route)).status).toBe(401);
      const scope = scopeOf(actor);
      const otherScope = scopeOf(colleague);
      const qs = new URLSearchParams(scope).toString();
      expect((await http.get(route, 'operator')).status).toBe(400);
      expect(await (await http.get(`${route}?${qs}`, 'operator')).json()).toEqual({ items: [], next: null });
      const body = {
        ...scope, operationId: randomUUID(), name: 'Factory search', format: 'csv', period: 'monthly',
        filters: { q: '  Synthetic Widget ', region: ['02', '01', '01'], group: ['A'], headcountMin: 0, page: 4 },
      };
      expect((await http.send('POST', route, 'operator', { ...body, recipient: colleague.email })).status).toBe(400);
      expect((await http.send('POST', route, 'operator', { ...body, filters: { scope: 'all' } })).status).toBe(400);
      const [created, retried] = await Promise.all([
        http.send('POST', route, 'operator', body), http.send('POST', route, 'operator', body),
      ]);
      expect(created.status).toBe(201);
      expect(retried.status).toBe(201);
      const item = exportSubscriptionSchema.parse(await created.json());
      expect(await retried.json()).toEqual(item);
      expect(item).toMatchObject({
        state: 'active', pauseReason: null,
        filters: { q: 'Synthetic Widget', region: ['01', '02'], group: ['A'], headcountMin: 0, sort: 'name' },
      });
      expect(item.filters).not.toHaveProperty('page');
      const browserSwitched = async (method: string, path: string, input?: unknown) => fetch(`${http!.base}${path}`, {
        method,
        headers: { cookie: 'imbc-session=operator-next', origin: 'https://imbc.example.kz', 'content-type': 'application/json' },
        body: input === undefined ? undefined : JSON.stringify(input),
      });
      for (const refusal of [
        await browserSwitched('POST', route, body),
        await browserSwitched('GET', `${route}?${qs}`),
        await browserSwitched('PATCH', `${route}/${item.id}`, { ...scope, state: 'paused' }),
        await browserSwitched('DELETE', `${route}/${item.id}?${qs}`),
        await browserSwitched('GET', `${route}/${item.id}/runs?${qs}`),
      ]) {
        expect(refusal.status).toBe(409);
        expect(await refusal.json()).toMatchObject({ code: 'subscription_context_changed' });
      }
      expect((await owner.query("select count(*)::int n from export_subscriptions where owner_id=$1", [colleague.id])).rows[0]).toEqual({ n: 0 });
      expect((await http.send('POST', route, 'operator', { ...body, format: 'xlsx' })).status).toBe(409);
      expect(await subscription.list(colleague, otherScope, null)).toEqual({ items: [], next: null });
      await expect(subscription.change(colleague, item.id, { ...otherScope, state: 'paused' }, null)).rejects.toMatchObject({ status: 404 });
      await expect(subscription.runs(colleague, item.id, otherScope, null)).rejects.toMatchObject({ status: 404 });
      expect((await subscription.change(actor, item.id, { ...scope, state: 'paused' }, null)).nextRunAt).toBeNull();
      expect(await subscription.change(actor, item.id, { ...scope, state: 'active' }, null))
        .toMatchObject({ state: 'active', pauseReason: null, nextRunAt: item.nextRunAt });
      await expect(app.query('select id from subscription_run')).rejects.toMatchObject({ code: '42501' });
      await expect(app.query('select owner_id,filters from export_files')).rejects.toMatchObject({ code: '42501' });

      const seasonal = await owner.query(`select
        export_subscription_next_slot('2027-01-31 12:00+05','monthly','2027-02-01 00:00+05') as feb,
        export_subscription_next_slot('2027-01-31 12:00+05','monthly','2027-02-28 12:00+05') as mar`);
      expect(new Date(seasonal.rows[0]!.feb).toISOString()).toBe('2027-02-28T07:00:00.000Z');
      expect(new Date(seasonal.rows[0]!.mar).toISOString()).toBe('2027-03-31T07:00:00.000Z');
      const slot = (await owner.query<{ slot: string }>(
        "update export_subscriptions set next_due_at=clock_timestamp()-interval '1 hour' where id=$1 returning next_due_at::text slot",
        [item.id],
      )).rows[0]!.slot;
      const failure = () => app!.query<{ r: { id: string; recorded: boolean } }>(
        "select export_subscription_record_failure($1,$2,$3,$4,'storage_unavailable') r",
        [actor.id, org, item.id, slot],
      );
      const runs = await Promise.all([failure(), failure()]);
      const receipts = runs.map(r => r.rows[0]!.r);
      expect(receipts[0]!.id).toBe(receipts[1]!.id);
      expect(receipts.map(r => r.recorded).sort()).toEqual([false, true]);
      expect((await subscription.runs(actor, item.id, scope, null)).items)
        .toEqual([expect.objectContaining({ outcome: 'failure', error: 'storage_unavailable', file: null, rowCount: null })]);

      // Storage metadata belongs to the owned synthetic DB; no claim of an actual file delivery.
      async function receipt(old: boolean) {
        const key = randomUUID();
        const object = (await owner.query<{ id: string }>(
          "insert into file_object(organization_id,purpose,data_class) values($1,'export','d_operator') returning id", [org],
        )).rows[0]!.id;
        const version = (await owner.query<{ id: string }>(
          `insert into file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,
            detected_media_type,checksum,storage_verified_at,storage_key) values($1,1,'export.csv',1,'text/csv',
            'text/csv',$2,clock_timestamp(),$3) returning id`, [object, checksum, key],
        )).rows[0]!.id;
        return (await owner.query<{ id: string }>(`
          with times as (select clock_timestamp()-case when $5 then interval '2161 hours' else interval '2 hours' end as placed_at),
          file as (insert into export_files(owner_id,subscription_id,format,filters,result,row_count,
            created_at,expires_at,file_object_id,file_version_id)
            select $1,$2,'csv','{}','success',10,placed_at,placed_at+interval '2160 hours',$3,$4 from times returning id,created_at)
          insert into subscription_run(export_subscription_id,scheduled_for,ran_at,result,row_count,export_file_id)
          select $2,created_at,created_at,'success',10,id from file returning export_file_id as id
        `, [actor.id, item.id, object, version, old])).rows[0]!.id;
      }
      const valid = await receipt(false);
      const expired = await receipt(true);
      const guard = await app.query('select file_has_references(file_object_id) referenced from export_files where id=$1', [valid]);
      expect(guard.rows).toEqual([{ referenced: true }]);
      const deliver = (account: string, id: string) => app!.query(
        'select storage_key,checksum,byte_size,media_type from export_subscription_delivery($1,$2,$3)',
        [account, org, id],
      );
      expect((await deliver(actor.id, valid)).rows[0]).toMatchObject({ checksum, media_type: 'text/csv' });
      await expect(deliver(actor.id, expired)).rejects.toMatchObject({ code: 'PES02' });
      await expect(deliver(colleague.id, valid)).rejects.toMatchObject({ code: 'PES02' });
      const first = await subscription.runs(actor, item.id, { ...scope, size: '1' }, null);
      expect(first.items).toHaveLength(1);
      expect(first.next).not.toBeNull();
      const second = await subscription.runs(actor, item.id, { ...scope, size: '1', after: first.next }, null);
      expect(second.items).toEqual([expect.objectContaining({ outcome: 'success', file: { id: valid, expiresAt: expect.any(String) } })]);
      expect(second.next).toBeNull();
      await owner.query(`update file_version set storage_verified_at=null where id=(
        select file_version_id from export_files where id=$1)`, [valid]);
      await expect(deliver(actor.id, valid)).rejects.toMatchObject({ code: 'PES02' });
      expect((await subscription.runs(actor, item.id, scope, null)).items[1]).toMatchObject({ outcome: 'success', rowCount: 10, file: null });
      await owner.query(`update file_version set storage_verified_at=clock_timestamp() where id=(
        select file_version_id from export_files where id=$1)`, [valid]);

      boss = new PgBoss({ connectionString: process.env.TEST_DATABASE_URL!, schema: 'pgboss_auth_test' });
      await boss.start();
      await boss.createQueue(QUEUES.inactivityReset);
      await owner.query("update user_accounts set last_sign_in_at=clock_timestamp()-interval '4 months' where id=$1", [actor.id]);
      const lifecycle = new AccountInactivityJob(owner, boss, new AuditService(db));
      expect(await lifecycle.run()).toEqual({ deactivated: 1 });
      expect(await lifecycle.run()).toEqual({ deactivated: 0 });
      await expect(deliver(actor.id, valid)).rejects.toMatchObject({ code: '42501' });
      const paused = await owner.query('select paused,paused_reason,next_due_at from export_subscriptions where id=$1', [item.id]);
      expect(paused.rows[0]).toEqual({ paused: true, paused_reason: 'inactive_account', next_due_at: null });
      expect((await owner.query('select 1 from pgboss_auth_test.job where name=$1', [QUEUES.inactivityReset])).rowCount).toBe(1);
      await owner.query("update user_accounts set state='active' where id=$1", [actor.id]);
      expect((await subscription.list(actor, scope, null)).items[0]?.pauseReason).toBe('inactive_account');
      await subscription.delete(actor, item.id, scope, null);
      await subscription.delete(actor, item.id, scope, null);
      expect((await subscription.list(actor, scope, null)).items).toEqual([]);
      const archive = await http.get(`${route}?${qs}&archived=true`, 'operator');
      expect(archive.status).toBe(200);
      expect(await archive.json()).toEqual({ items: [expect.objectContaining({
        id: item.id, name: 'Factory search', state: 'deleted', pauseReason: null,
      })], next: null });
      expect(await subscription.list(colleague, { ...otherScope, archived: 'true' }, null)).toEqual({ items: [], next: null });
      expect((await subscription.runs(actor, item.id, scope, null)).items).toHaveLength(2);
      expect((await owner.query("select 1 from notification where rule_code in ('NOT-09','NOT-17')")).rowCount).toBe(0);
      writeNativeArtifact('export-subscription-boundary.json', JSON.stringify({
        previousJournalCount: prefix.length, persistedJoined: true, historicUnboundScheduleDisabled: true,
        deduplicatedCreates: true, concurrentFailureReceipts: 1, protectedRuntimeTables: true, exactHours: 2160,
        activeAndExpiredFixtures: 2, sameOrganizationOtherOwnerDenied: true, accountLifecyclePause: true,
        sameOrgCookieSwitchRefusedOperations: 5, archivedHistoryDiscoverable: true, unavailableFileLinkHidden: true,
        resetQueueJobs: 1, subscriptionNotificationsFromManagementOrFailure: 0,
        scopedBoundary: 'No generated file, delivery transport, NOT-09 success or NOT-17 warning job in this slice',
      }, null, 2) + '\n');
    } finally {
      await http?.close();
      await boss?.stop({ graceful: true });
      await app?.end();
      if (createdRole) await owner.query(`drop owned by ${roleSql}; drop role ${roleSql}`);
      await owner.end();
    }
  }, 120_000);
});
