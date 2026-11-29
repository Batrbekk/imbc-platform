import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { sql } from 'drizzle-orm';
import {lacksPublishedRegion} from '../src/modules/catalog/catalog-overview.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  CATALOG_DOWNLOAD_CONTEXT_HEADER,
  catalogDownloadContext,
  portalInquiryCreateSchema,
  type Role,
} from '@imbc/contracts';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import type { Database } from '../src/database/database.module.js';
import { AuditService } from '../src/common/audit.service.js';
import { POLICY, loadDatabasePolicy } from '../src/common/policy.js';
import { CatalogController } from '../src/modules/catalog/catalog.controller.js';
import { CatalogService } from '../src/modules/catalog/catalog.service.js';
import { SessionService } from '../src/modules/auth/session.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { inquiryStore } from '../src/modules/operator-requests/thread-store.js';
import { inquiryTransaction } from '../src/modules/operator-requests/thread-access.js';
import { randomToken } from '../src/modules/auth/crypto.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'OPR-31 / IMBC-22 / GEN-08: separately scoped observer and director overview',
  () => {
    const accounts = {} as Record<Role, AuthUser>,
      tokens = {} as Record<Role, string>,
      sessions = {} as Record<Role, string>;
    const schemaRole = 'portal_b1_' + randomUUID().replaceAll('-', '');
    let installed = false,
      pool: pg.Pool,
      app: pg.Pool,
      http: HttpStand,
      flow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>,
      published: Awaited<ReturnType<typeof seedSubmissionProfile>>,
      draft: typeof published;
    const get = (role: Role, route: string, context = catalogDownloadContext(accounts[role])) =>
      fetch(http.base + '/api/v1/' + route, {
        headers: { cookie: 'imbc-session=' + tokens[role], [CATALOG_DOWNLOAD_CONTEXT_HEADER]: context },
      });
    const summary = 'dashboard/director-summary';
    beforeAll(async () => {
      pool = openTestPool('portal-b-director');
      await resetDatabase(pool);
      await migrateThrough(pool, '0038_quarterly_lifecycle');
      const oldOrg = (
        await pool.query("insert into organizations(type,name) values('operator','Migration fixture') returning id")
      ).rows[0].id;
      const oldUser = (
        await pool.query(
          "insert into user_accounts(organization_id,role,state,email) values($1,'operator','active',$2) returning id",
          [oldOrg, randomUUID() + '@history.local'],
        )
      ).rows[0].id;
      await pool.query(
        "insert into imbc_requests(sender_id,operator_org_id,subject,message,state) values($1,$2,'Historic case','Sample','closed')",
        [oldUser, oldOrg],
      );
      await migrateThrough(pool);
      published = await seedSubmissionProfile(pool);
      draft = await seedSubmissionProfile(pool);
      // Two regions attached to one published producer; the extra row must not create a new company.
      const siteId = (
        await pool.query(
          'insert into production_site_identity(profile_id,organization_id) values($1,$2) returning id',
          [published.profile, published.org],
        )
      ).rows[0].id;
      const regionId = (
        await pool.query(
          "insert into dictionary_entry(dictionary_id,code) select id,'B1_SECOND' from dictionary where code='region' returning id",
        )
      ).rows[0].id;
      await pool.query(
        "insert into production_site(main_information_id,organization_id,identity_id,address,city,region_id,position_in_list)values($1,$2,$3,'Synthetic','Test',$4,1)",
        [published.rows.main_information!.id, published.org, siteId, regionId],
      );
      flow = await createVerifiedFixtureWorkflow(pool);
      await flow.verify(published);
      await flow.green(published);
      for (const role of ROLES) {
        const orgType = ORGANIZATION_TYPE[role];
        if (role === 'manufacturer') accounts[role] = published.actor;
        else {
          let org = (await pool.query('select id from organizations where type=$1 limit 1', [orgType])).rows[0]?.id;
          if (!org)
            org = (
              await pool.query('insert into organizations(type,name)values($1,$2)returning id', [orgType, randomUUID()])
            ).rows[0].id;
          const email = randomUUID() + '@overview.local',
            id = (
              await pool.query(
                "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3)returning id",
                [org, role, email],
              )
            ).rows[0].id;
          accounts[role] = {
            id,
            email,
            organizationType: orgType,
            organizationId: org,
            role,
            fullName: null,
            locale: 'en',
          };
        }
        const a = accounts[role],
          token = randomToken();
        tokens[role] = token;
        sessions[role] = (
          await pool.query(
            "insert into sessions(token_hash,user_id,auth_version,idp_session_id,idp_auth_time,mfa_passed,expires_at)select $1,id,auth_version,$3,now(),true,now()+interval '1 hour' from user_accounts where id=$2 returning id",
            [createHash('sha256').update(token).digest('hex'), a.id, randomUUID()],
          )
        ).rows[0].id;
        await pool.query(
          "insert into responsibility_acceptances(user_id,text_version)values($1,'1')on conflict do nothing",
          [a.id],
        );
      }
      await pool.query('create role ' + schemaRole + ' nologin');
      installed = true;
      await applyAppRoleGrants(pool, schemaRole);
      app = new pg.Pool({ ...pool.options, options: '-c role=' + schemaRole, application_name: 'portal-b1-runtime' });
      const db = drizzle(app, { schema, casing: 'snake_case' }) as Database,
        audit = new AuditService(db);
      http = await startHttp({
        controllers: [CatalogController],
        sessions: new SessionService(db, {} as never),
        providers: [
          { provide: POLICY, useValue: await loadDatabasePolicy(db) },
          { provide: CatalogService, useValue: new CatalogService(db, {} as never, audit) },
        ],
      });
    }, 120000);
    afterAll(async () => {
      await http?.close();
      await app?.end();
      await flow?.close();
      try {
        if (installed) await pool.query('drop owned by ' + schemaRole + ';drop role ' + schemaRole);
      } finally {
        await pool?.end();
      }
    });
    it('reads the same published AGAR cohort as its drilldown, keeps product status private, and directly counts profiles lacking region facets', async () => {
      await pool.query(
        "insert into agar_program_participant(program_year,profile_id,status) values (2025,$1,'under_assessment'),(2025,$2,'ceased')",
        [published.profile, draft.profile],
      );
      for (const role of ['observer', 'director'] as const) {
        const resp = await get(role, 'dashboard/overview?agarYear=2025');
        expect(resp.status).toBe(200);
        const ov = (await resp.json()) as {
          agar: { total: number; counts: { ceased: number } };
          unknownRegionCount: number;
          byRegion: { count: number }[];
          total: number;
          tier3Manufacturers?: number;
        };
        expect(ov).toMatchObject({ agar: { total: 1, counts: { ceased: 0 } }, total: 1, unknownRegionCount: 0 });
        expect(ov.byRegion.reduce((n, r) => n + r.count, 0)).toBe(2);
        if (role === 'observer') expect(ov).not.toHaveProperty('tier3Manufacturers');
        const list = await get(role, 'catalog/search?register=published&agarYear=2025&agarStatus=under_assessment');
        expect(list.status).toBe(200);
        expect(await list.json()).toMatchObject({ total: 1, items: [{ profileId: published.profile }] });
        const empty = await get(role, 'catalog/search?register=published&agarYear=2025&agarStatus=ceased');
        expect(await empty.json()).toMatchObject({ total: 0, items: [] });
      }
      expect((await get('observer', 'catalog/search?productTier3=false')).status).toBe(403);
      expect((await get('observer', 'dashboard?agarYear=2025')).status).toBe(403);
      expect(await (await get('observer', 'dashboard')).json()).not.toHaveProperty('unknownRegionCount');
    });
    it('produces genuine executive-only business counts; quarantines role, session, browser identity and DB function access', async () => {
      expect((await get('director', summary, 'incorrect')).status).toBe(409);
      for (const r of ROLES.filter((r) => r !== 'director')) expect((await get(r, summary)).status, r).toBe(403);
      const first = await get('director', summary);
      expect(first.status).toBe(200);
      const zero = (await first.json()) as { verification: unknown; inquiries: unknown; surveys: unknown };
      expect(zero).toMatchObject({
        verification: { total: 2, verified: 1, unverified: 1 },
        inquiries: { total: 1, waiting: 0, replied: 0, closedWithoutReply: 1 },
        surveys: { current: 0, previous: 0 },
      });
      const a = accounts.operator,
        e = accounts.expert,
        db = drizzle(app, { schema, casing: 'snake_case' }) as Database,
        audit = new AuditService(db);
      const make = () =>
        inquiryTransaction(app, audit, a, 'inquiry.write', '/v1/inquiries', null, (tx) =>
          inquiryStore.create(
            tx,
            a,
            portalInquiryCreateSchema.parse({
              counterparty: 'imbc',
              subject: 'Internal fixture',
              body: 'Sensitive test',
            }),
            randomUUID(),
          ),
        );
      const t = await make();
      await make();
      await inquiryTransaction(app, audit, e, 'inquiry.write', '/v1/inquiries/:id/messages', null, (tx) =>
        inquiryStore.append(tx, e, t.thread.id, { body: 'Reply', attachmentIds: [] }, randomUUID()),
      );
      await flow.addSurvey(published);
      const result = await (await get('director', summary)).json();
      expect(result).toMatchObject({
        inquiries: { total: 3, waiting: 1, replied: 1, closedWithoutReply: 1 },
        surveys: { current: 1, previous: 0 },
      });
      expect(JSON.stringify(result)).not.toContain('Sensitive');
      // The runtime cannot select the conversation or claim director rights with a chosen UUID or a database-readable digest.
      await expect(app.query('select id from portal_inquiry limit 1')).rejects.toMatchObject({ code: '42501' });
      const direct = (r: Role, proof: string) =>
        app.query('select portal_director_overview($1,$2,$3,$4) v', [
          accounts[r].id,
          accounts[r].organizationId,
          sessions[r],
          proof,
        ]);
      for (const [role, proof] of [
        ['observer', tokens.observer],
        ['director', tokens.observer],
        ['director', createHash('sha256').update(tokens.director).digest('hex')],
      ] as const)
        expect((await direct(role, proof)).rows[0].v).toBeNull();
      await pool.query(
        "update policy_rule set effect='deny' where role='director' and action='dashboard.director_summary'",
      );
      expect((await direct('director', tokens.director)).rows[0].v).toBeNull();
      expect((await get('director', summary)).status).toBe(403);
      await pool.query(
        "update policy_rule set effect='allow' where role='director' and action='dashboard.director_summary'",
      );
      await pool.query('update sessions set mfa_passed=false where id=$1', [sessions.director]);
      expect((await direct('director', tokens.director)).rows[0].v).toBeNull();
    });
    it('counts missing region facets independently of overlapping real region assignments, even for a historical selection lacking a region',async()=>{
      // The new submission form requires a region. Exercise the same SQL predicate on an explicit cohort:
      // one real profile has two public facets, the other has none. No invalid published fixture is manufactured.
      const tx=drizzle(app,{schema,casing:'snake_case'}) as Database;
      const {rows}=await tx.execute<{unknown:number}>(sql`with candidate(profile_id) as(values(${published.profile}::uuid),(${draft.profile}::uuid)) select count(*) filter(where ${lacksPublishedRegion(sql`candidate.profile_id`)})::int as unknown from candidate`);
      expect(rows[0]?.unknown).toBe(1);
    });
  },
);
