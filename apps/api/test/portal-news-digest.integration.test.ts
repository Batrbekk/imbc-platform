import 'reflect-metadata';
import { NewsDigestJob } from '../src/worker/news-digest.job.js';
import { MailService } from '../src/mail/mail.service.js';
import type { Env } from '../src/config/env.js';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROLES, portalNewsDigest } from '@imbc/contracts';
import { AuditService } from '../src/common/audit.service.js';
import { loadDatabasePolicy, POLICY } from '../src/common/policy.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { PortalNewsController } from '../src/modules/portal-news/portal-news.module.js';
import { PortalNewsService } from '../src/modules/portal-news/portal-news.service.js';
import { migrateThrough, openTestPool, resetDatabase } from './support/database.js';
import { type HttpStand, startHttp } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';

/**
 * OP-07 «Дайджест новостей» (preliminary, owner's decision 30.11.2026, delta v1.4): the reader's choice is kept by the
 * server per account; the digest is the previous calendar week or month on the news page. No email, no worker.
 */
describe.skipIf(!process.env.TEST_DATABASE_URL)('OP-07 news digest and optional email', () => {
  let pool: pg.Pool, app: pg.Pool | undefined, http: HttpStand, granted = false;
  const roleName = 'digest_' + randomUUID().replaceAll('-', '');
  const actors: Partial<Record<AuthUser['role'], AuthUser>> = {};
  const call = (role: string, method = 'GET', body?: unknown) =>
    fetch(http.base + '/api/v1/news/digest', {
      method,
      headers: { cookie: 'imbc-session=' + role, origin: 'https://imbc.example.kz', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  beforeAll(async () => {
    pool = openTestPool('news-digest');
    await resetDatabase(pool);
    await migrateThrough(pool);
    for (const role of ROLES) {
      const type = ORGANIZATION_TYPE[role];
      const org = (await pool.query(
        type === 'imbc' ? "select id from organizations where type='imbc'" : 'insert into organizations(type,name) values($1,$2) returning id',
        type === 'imbc' ? [] : [type, randomUUID()],
      )).rows[0].id;
      const email = randomUUID() + '@digest.local';
      const id = (await pool.query("insert into user_accounts(organization_id,role,email,state) values($1,$2,$3,'active') returning id", [org, role, email])).rows[0].id;
      actors[role] = { id, role, email, organizationId: org, organizationType: type, fullName: null, locale: 'en' };
    }
    await pool.query('create role ' + roleName);
    granted = true;
    await applyAppRoleGrants(pool, roleName);
    app = new pg.Pool({ ...pool.options, options: '-c role=' + roleName });
    const db = drizzle(app, { schema }) as Database;
    http = await startHttp({
      controllers: [PortalNewsController],
      actors,
      providers: [
        { provide: POLICY, useValue: await loadDatabasePolicy(db) },
        { provide: PortalNewsService, useValue: new PortalNewsService(app, new AuditService(db)) },
      ],
    });
  }, 120000);
  afterAll(async () => {
    await http?.close();
    await app?.end();
    try {
      if (granted) await pool.query('drop owned by ' + roleName + ';drop role ' + roleName);
    } finally {
      await pool?.end();
    }
  });

  it('news readers get the design default (on, weekly) with the previous Monday–Sunday in Asia/Almaty; others are refused', async () => {
    const today = (await pool.query("select (clock_timestamp() at time zone 'Asia/Almaty')::date::text d,extract(isodow from (clock_timestamp() at time zone 'Asia/Almaty')::date)::int dow")).rows[0];
    for (const role of ['operator', 'observer', 'director'] as const) {
      const r = await call(role);
      expect(r.status, role).toBe(200);
      const d = portalNewsDigest.parse(await r.json());
      expect(d).toMatchObject({ emailEnabled: false, enabled: true, frequency: 'weekly', version: 0 });
      const from = new Date(d.period!.from + 'T00:00:00Z'), to = new Date(d.period!.to + 'T00:00:00Z'), now = new Date(today.d + 'T00:00:00Z');
      expect(from.getUTCDay()).toBe(1);
      expect((to.getTime() - from.getTime()) / 864e5).toBe(6);
      // The week ends on the Sunday before the current week.
      expect((now.getTime() - to.getTime()) / 864e5).toBe(today.dow);
    }
    for (const role of ['manufacturer', 'expert', 'administrator'] as const) expect((await call(role)).status, role).toBe(403);
    expect((await call('manufacturer', 'PUT', { enabled: true, frequency: 'monthly', expectedVersion: 0 })).status).toBe(403);
  });

  it('saves the choice per account against its version, journals the change and computes the previous month', async () => {
    const audit = async () => (await pool.query("select count(*)::int n from audit_entries where action='news.digest_changed'")).rows[0].n as number;
    const before = await audit();
    const saved = portalNewsDigest.parse(await (await call('operator', 'PUT', { enabled: true, frequency: 'monthly', expectedVersion: 0 })).json());
    expect(saved).toMatchObject({ enabled: true, frequency: 'monthly', version: 1 });
    const month = (await pool.query(`select (date_trunc('month',(clock_timestamp() at time zone 'Asia/Almaty')::date)-interval '1 month')::date::text f,
      (date_trunc('month',(clock_timestamp() at time zone 'Asia/Almaty')::date)::date-1)::text t`)).rows[0];
    expect(saved.period).toEqual({ from: month.f, to: month.t });
    expect(await audit()).toBe(before + 1);
    // A stale version is a conflict; the same choice again is not a second change.
    expect((await call('operator', 'PUT', { enabled: false, frequency: 'weekly', expectedVersion: 0 })).status).toBe(409);
    expect(portalNewsDigest.parse(await (await call('operator', 'PUT', { enabled: true, frequency: 'monthly', expectedVersion: 1 })).json()).version).toBe(1);
    expect(await audit()).toBe(before + 1);
    const off = portalNewsDigest.parse(await (await call('operator', 'PUT', { enabled: false, frequency: 'monthly', expectedVersion: 1 })).json());
    expect(off).toMatchObject({ enabled: false, version: 2, period: null });
    const now = portalNewsDigest.parse(await (await call('operator', 'PUT', { enabled: true, frequency: 'immediate', expectedVersion: 2 })).json());
    expect(now).toMatchObject({ enabled: true, frequency: 'immediate', period: null });
    // Another reader keeps its own default.
    expect(await (await call('observer')).json()).toMatchObject({ frequency: 'weekly', version: 0 });
    expect((await call('operator', 'PUT', { enabled: true, frequency: 'daily', expectedVersion: 3 })).status).toBe(400);
    // No email is queued for the digest: nothing is written to the mail outbox.
    expect((await pool.query("select count(*)::int n from notification where related_object_type like '%digest%'")).rows[0].n).toBe(0);
  });

  it('sends current published news only once to the opted-in reader, and stops after unsubscribe', async () => {
    const actor=actors.operator!;
    const pref=portalNewsDigest.parse(await (await call('operator')).json());
    const put=(emailEnabled:boolean,expectedVersion:number)=>call('operator','PUT',{enabled:true,emailEnabled,frequency:'weekly',expectedVersion});
    expect((await call('observer','PUT',{enabled:true,emailEnabled:true,frequency:'weekly',expectedVersion:0})).status).toBe(403);
    const db=drizzle(app!,{schema}) as Database;
    const captured:{to:string;html:string;text:string}[]=[];
    const env={PUBLIC_URL:'https://imbc.local',MAIL_FROM:'news@imbc.local'} as Env;
    const mail=new MailService({sendMail:async(m:typeof captured[number])=>{captured.push(m)}} as never, env, db);
    const job=new NewsDigestJob(db,env,mail);
    await job.run();expect(captured).toHaveLength(0);
    const enabled=portalNewsDigest.parse(await (await put(true,pref.version)).json());expect(enabled.emailEnabled).toBe(true);
    await job.run();expect(captured).toHaveLength(0); // no retroactive digest on signup
    await pool.query("update portal_news_digest set email_since=now()-interval '21 days' where user_id=$1",[actor.id]);
    for(const [state,title] of [['published','Public <headline>'],['hidden','Private draft']]) {
      const i18n=JSON.stringify({kk:title,ru:title,en:title});
      await pool.query(`insert into portal_news_item(category,title_i18n,body_i18n,state,published_at)
        values('company',$1::jsonb,$1::jsonb,$2,(date_trunc('week',now() at time zone 'Asia/Almaty')-interval '2 days') at time zone 'Asia/Almaty')`,[i18n,state]);
    }
    await job.run();await job.run();
    expect(captured).toHaveLength(1);expect(captured[0]!.to).toBe(actor.email);expect(captured[0]!.html).toContain('Public &lt;headline&gt;');
    expect(captured[0]!.text).not.toContain('Private draft');
    expect(portalNewsDigest.parse(await (await put(false,enabled.version)).json()).emailEnabled).toBe(false);
    await pool.query('update portal_news_digest set email_through=null where user_id=$1',[actor.id]);
    await job.run();expect(captured).toHaveLength(1);
  });
});
