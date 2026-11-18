import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PULL_ADMIN_SESSION_HEADER, pullAdminListSchema } from '@imbc/contracts';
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
import { CatalogPullAdminController } from '../src/modules/catalog/catalog-delivery.controller.js';
import { CatalogPullService } from '../src/modules/catalog/catalog-pull.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { nativeContext } from './support/native-cohort.js';

// Only the verified disposable native cohort may run this fixture. No provider, queue or mail service.
describe.skipIf(!process.env.TEST_DATABASE_URL)('ADM-07 restricted PostgreSQL and actual HTTP denial audit', () => {
  vi.setConfig({ hookTimeout: 90000, testTimeout: 30000 });
  let owner: pg.Pool, runtime: pg.Pool, app: NestExpressApplication, base: string;
  let organizationId: string, credentialId: string, actorId: string, actorOrganizationId: string;
  let browser: { token: string; id: string };
  const role = 'pull_audit_' + randomUUID().replaceAll('-', ''), password = randomUUID();
  const env = { SESSION_COOKIE_NAME: 'imbc-session', PUBLIC_URL: 'https://pull-audit.local' } as Env;

  beforeAll(async () => {
    owner = openTestPool();
    await resetDatabase(owner);
    await migrateThrough(owner);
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
    // An inert synthetic row exercises revoke/rotation preservation without issuing any usable credential.
    credentialId = (await owner.query(`insert into api_access(organization_id,key_prefix,key_hash,issued_by)
      values($1,'000000000000',$2,$3) returning id`, [organizationId, '0'.repeat(64), actorId])).rows[0].id;
    browser = await sessions.create({ userId: actorId, authVersion: account.auth_version, idToken: null,
      idpSessionId: randomUUID(), idpAuthTime: new Date(), ip: null, userAgent: 'synthetic-pull-audit' });
    await db.update(schema.sessions).set({ mfaPassed: true }).where(eq(schema.sessions.id, browser.id));
    await sessions.acceptResponsibility(actorId, null);
    const pull = new CatalogPullService(db, audit, {} as never, {} as never, env);
    @Module({ controllers: [CatalogPullAdminController], providers: [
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
  const request = (method: 'GET' | 'POST' | 'DELETE') => fetch(`${base}/api/v1/admin/pull-api/${organizationId}` +
    (method === 'DELETE' ? '/' + credentialId : ''), {
    method, headers: { cookie: `${env.SESSION_COOKIE_NAME}=${browser.token}`, origin: env.PUBLIC_URL,
      'content-type': 'application/json', [PULL_ADMIN_SESSION_HEADER]: adminSessionScope(browser.id) },
    ...(method === 'POST' ? { body: '{}' } : {}),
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
          outcome: 'denied', diff: null, ip: null });
      }
    } finally {
      await owner.query("update policy_rule set effect='allow' where role='administrator' and action='pull_api.manage'");
    }
  });
});
