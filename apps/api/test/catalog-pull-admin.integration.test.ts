import 'reflect-metadata';
import {z} from 'zod';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PULL_ADMIN_SESSION_HEADER, pullAdminIssuedSchema, pullAdminListSchema, pullAdminRevokedSchema } from '@imbc/contracts';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { configureHttp } from '../src/common/http.js';
import { loadDatabasePolicy, POLICY } from '../src/common/policy.js';
import { ProblemDetailsFilter } from '../src/common/problem.js';
import { ENV, type Env } from '../src/config/env.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import { adminSessionScope } from '../src/modules/auth/admin-session-scope.js';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import { SessionGuard } from '../src/modules/auth/guards.js';
import { SessionService } from '../src/modules/auth/session.service.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { CatalogPullAdminController, CatalogPullController } from '../src/modules/catalog/catalog-delivery.controller.js';
import { CatalogPullService } from '../src/modules/catalog/catalog-pull.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { nativeContext } from './support/native-cohort.js';

// Only the verified disposable native cohort may run this fixture. No provider, queue or mail service.
describe.skipIf(!process.env.TEST_DATABASE_URL)('ADM-07 restricted PostgreSQL and actual HTTP denial audit', () => {
  vi.setConfig({ hookTimeout: 90000, testTimeout: 30000 });
  let owner: pg.Pool, runtime: pg.Pool, app: NestExpressApplication, base: string;
  let organizationId: string, credentialId: string, actorId: string, actorOrganizationId: string;
  const originalKey='000000000000.'+randomBytes(32).toString('hex');
  let browser: { token: string; id: string };
  const role = 'pull_audit_' + randomUUID().replaceAll('-', ''), password = randomUUID();
  const env = { SESSION_COOKIE_NAME: 'imbc-session', PUBLIC_URL: 'https://pull-audit.local' } as Env;

  beforeAll(async () => {
    owner = openTestPool();
    await resetDatabase(owner);
    await migrateThrough(owner,'0081_admin_manufacturer_registry');
    await owner.query(`create role ${pg.escapeIdentifier(role)} login password '${password}'`);
    await applyAppRoleGrants(owner, role);
    const url = new URL(nativeContext().connectionString);
    url.username = role; url.password = password;
    runtime = new pg.Pool({ connectionString: url.href, max: 3 });
    expect((await runtime.query('select current_user as name')).rows[0].name).toBe(role);
    await expect(runtime.query("update policy_rule set effect='deny' where action='pull_api.manage'"))
      .rejects.toMatchObject({ code: '42501' });
    const db = drizzle(runtime, { schema, casing: 'snake_case' }) as Database;
    const audit = new AuditService(db);
    // Keep the real session transaction and locks. A marker written before authorization must roll back.
    class ProbedSessions extends SessionService {
      override withCurrentSession<T>(token: string | undefined, original: AuthContext,
        use: (current: AuthContext, tx: Database, live: () => boolean) => Promise<T>): Promise<T | null> {
        return super.withCurrentSession(token, original, async (current, tx, live) => {
          await audit.record({ userId: original.user.id, organizationId: original.user.organizationId,
            action: 'pull_api.test_transaction_probe', objectType: 'route' }, tx);
          return use(current, tx, live);
        });
      }
    }
    const sessions = new ProbedSessions(db, env);
    actorOrganizationId = (await owner.query("select id from organizations where type='imbc'")).rows[0].id;
    const account = (await owner.query(`insert into user_accounts(organization_id,role,state,email,idp_subject)
      values($1,'administrator','active',$2,$3) returning id,auth_version`,
    [actorOrganizationId, randomUUID() + '@pull-audit.local', randomUUID()])).rows[0];
    actorId = account.id;
    organizationId = (await owner.query("insert into organizations(type,name) values('operator',$1) returning id",
      ['Pull audit fixture ' + randomUUID()])).rows[0].id;
    // Persist a synthetic legacy credential before migration; the plaintext never enters diagnostics.
    credentialId = (await owner.query(`insert into api_access(organization_id,key_prefix,key_hash,issued_by)
      values($1,'000000000000',$2,$3) returning id`, [organizationId, createHash('sha256').update(originalKey).digest('hex'), actorId])).rows[0].id;
    await migrateThrough(owner);await applyAppRoleGrants(owner,role);
    browser = await sessions.create({ userId: actorId, authVersion: account.auth_version, idToken: null,
      idpSessionId: randomUUID(), idpAuthTime: new Date(), ip: null, userAgent: 'synthetic-pull-audit' });
    await db.update(schema.sessions).set({ mfaPassed: true }).where(eq(schema.sessions.id, browser.id));
    await sessions.acceptResponsibility(actorId, null);
    const pull = new CatalogPullService(db, audit, new CatalogService(db,{} as never,audit), {} as never, env);
    @Module({ controllers: [CatalogPullAdminController,CatalogPullController], providers: [
      { provide: ENV, useValue: env }, { provide: POLICY, useValue: await loadDatabasePolicy(db) },
      { provide: SessionService, useValue: sessions }, { provide: AuditService, useValue: audit },
      { provide: CatalogPullService, useValue: pull },
      { provide: APP_GUARD, useClass: SessionGuard }, { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    ] })
    class PullAuditStand {}
    app = await NestFactory.create<NestExpressApplication>(PullAuditStand, { logger: false, abortOnError: false });
    configureHttp(app);
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(async () => { await app?.close(); await runtime?.end(); await owner?.end(); });
  const request = (method: 'GET' | 'POST' | 'DELETE', targetCredential = credentialId) => fetch(`${base}/api/v1/admin/pull-api/${organizationId}` +
    (method === 'DELETE' ? '/' + targetCredential : ''), {
    method, headers: { cookie: `${env.SESSION_COOKIE_NAME}=${browser.token}`, origin: env.PUBLIC_URL,
      'content-type': 'application/json', [PULL_ADMIN_SESSION_HEADER]: adminSessionScope(browser.id) },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });

  const pullStatus=async(k:string)=>{const r=await fetch(base+'/api/v1/pull/catalog',{headers:{authorization:'Bearer '+k}});await r.arrayBuffer();return r.status;};
  it('preserves the original synthetic pre-0082 key, ID, hash and access after migration',async()=>{
    const result=await owner.query('select slot,key_hash from api_access where id=$1 and organization_id=$2 and revoked_at is null and slot_released_at is null',[credentialId,organizationId]);
    expect(result.rows[0].slot).toBe(1);expect(result.rows[0].key_hash===createHash('sha256').update(originalKey).digest('hex')).toBe(true);
    expect(await pullStatus(originalKey)).toBe(200);
  });
  it('a stale allowing guard reaches DB policy denial; GET/POST/DELETE each roll back and persist exactly one sanitized audit', async () => {
    const initial = await request('GET');
    expect(initial.status).toBe(200);
    expect(pullAdminListSchema.parse(await initial.json()).credentials.map(row => row.id)).toEqual([credentialId]);
    const rows = async () => (await owner.query('select * from api_access where organization_id=$1 order by id', [organizationId])).rows;
    const probes = async () => (await owner.query("select count(*)::int n from audit_entries where action='pull_api.test_transaction_probe' and user_id=$1", [actorId])).rows[0].n;
    const before = await rows(), beforeProbes = await probes();
    await owner.query("update policy_rule set effect='deny' where role='administrator' and action='pull_api.manage'");
    try {
      for (const [index, method] of (['GET', 'POST', 'DELETE'] as const).entries()) {
        const response = await request(method);
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'forbidden' });
        expect(await rows()).toEqual(before);
        expect(await probes()).toBe(beforeProbes);
        const entries = (await owner.query(`select organization_id,object_type,object_id,outcome,diff,ip
          from audit_entries where user_id=$1 and action='pull_api.manage' order by at,id`, [actorId])).rows;
        expect(entries).toHaveLength(index + 1);
        expect(entries.at(-1)).toEqual({ organization_id: actorOrganizationId, object_type: 'route',
          object_id: method === 'DELETE' ? '/v1/admin/pull-api/:organizationId/:id' : '/v1/admin/pull-api/:organizationId',
          outcome: 'denied', diff: null, ip: '127.0.0.1' });
      }
    } finally {
      await owner.query("update policy_rule set effect='allow' where role='administrator' and action='pull_api.manage'");
    }
  });

  it('reserves at most two independent live keys under concurrent HTTP issuance; a third fails without revoking another integration', async () => {
    const fresh=(await owner.query("insert into organizations(type,name) values('operator','Synthetic independent clients') returning id")).rows[0].id;
    const legacy=organizationId;organizationId=fresh;
    try{
      const results=await Promise.all([request('POST'),request('POST'),request('POST')]);
      expect(results.map(r=>r.status).sort()).toEqual([201,201,409]);
      const issued=[];for(const r of results)if(r.status===201){const item=pullAdminIssuedSchema.safeParse(await r.json());if(!item.success)throw new Error('Invalid synthetic issue receipt');issued.push(item.data);}
      const first=issued[0]!,second=issued[1]!;
      const matches=async(receipt:typeof first)=>{const row=(await owner.query('select key_hash from api_access where organization_id=$1 and id=$2 and revoked_at is null and (expires_at is null or expires_at>now())',[fresh,receipt.id])).rows[0];return Boolean(row&&row.key_hash===createHash('sha256').update(receipt.key).digest('hex'));};
      expect(await matches(first)&&await matches(second)).toBe(true);expect(await pullStatus(first.key)).toBe(200);expect(await pullStatus(second.key)).toBe(200);expect((await request('DELETE',first.id)).status).toBe(200);
      expect(await matches(first)).toBe(false);expect(await matches(second)).toBe(true);expect(await pullStatus(first.key)).toBe(401);expect(await pullStatus(second.key)).toBe(200);expect(await pullStatus(originalKey)).toBe(200);
      const nextOffered=await Promise.all([request('POST'),request('POST')]);expect(nextOffered.map(r=>r.status).sort()).toEqual([201,409]);
      const limitResults=await Promise.all(results.filter(r=>r.status===409).map(r=>r.json()));expect(z.object({code:z.string()}).parse(limitResults[0]).code).toBe('pull_api_two_key_limit');
      await owner.query("update api_access set expires_at=now()-interval '1 second' where id=$1",[second.id]);
      const replacement=await request('POST');expect(replacement.status).toBe(201);expect(await matches(second)).toBe(false);expect(await pullStatus(second.key)).toBe(401);
      const closed=(await owner.query('select revoked_at,slot_released_at from api_access where id=$1',[second.id])).rows[0];expect(closed.revoked_at).toBeNull();expect(closed.slot_released_at).toBeTruthy();
      const found=await owner.query('select count(*)::int n from api_access where organization_id=$1 and revoked_at is null and (expires_at is null or expires_at>now())',[fresh]);expect(found.rows[0].n).toBe(2);
    }finally{organizationId=legacy;}
  });
  it('issues, confirms and revokes through the real session guard without exposing the synthetic secret to test diagnostics', async () => {
    const response = await request('POST');
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    // Never pass this result, a Zod error, or its key to an assertion or an artifact writer.
    const issued = pullAdminIssuedSchema.safeParse(await response.json());
    expect(issued.success).toBe(true);
    if (!issued.success) throw new Error('Synthetic issuance contract rejected');
    const receipt = issued.data;
    expect(receipt.organizationId === organizationId && receipt.sessionScope === adminSessionScope(browser.id)).toBe(true);
    try {
      const stored = (await owner.query('select key_hash,revoked_at from api_access where id=$1 and organization_id=$2',
        [receipt.id, organizationId])).rows[0];
      expect(Boolean(stored && stored.revoked_at === null &&
        stored.key_hash === createHash('sha256').update(receipt.key).digest('hex'))).toBe(true);
      const listedResponse = await request('GET');
      expect(listedResponse.status).toBe(200);
      const listed = pullAdminListSchema.safeParse(await listedResponse.json());
      expect(listed.success).toBe(true);
      if (!listed.success) throw new Error('Synthetic metadata contract rejected');
      const active = listed.data.credentials.filter(row => row.revokedAt === null);
      expect(active.length === 2 && active.some(r=>r.id===credentialId) && active.some(r=>r.id===receipt.id && r.keyPrefix===receipt.keyPrefix)).toBe(true);
      expect(JSON.stringify(listed.data).includes(receipt.key)).toBe(false);
      const issuedAudit = (await owner.query("select count(*)::int n from audit_entries where action='pull_api.issued' and object_id=$1", [receipt.id])).rows[0].n;
      expect(issuedAudit).toBe(1);
    } finally {
      const revokedResponse = await request('DELETE', receipt.id);
      expect(revokedResponse.status).toBe(200);
      const revoked = pullAdminRevokedSchema.safeParse(await revokedResponse.json());
      expect(revoked.success).toBe(true);
      expect(revoked.success && revoked.data.id === receipt.id).toBe(true);
    }
    const retry = await request('DELETE', receipt.id);
    expect(retry.status).toBe(200);
    expect((await owner.query('select revoked_at is not null as revoked from api_access where id=$1', [receipt.id])).rows[0].revoked).toBe(true);
    expect((await owner.query("select count(*)::int n from audit_entries where action='pull_api.revoked' and object_id=$1", [receipt.id])).rows[0].n).toBe(1);
  });
});
