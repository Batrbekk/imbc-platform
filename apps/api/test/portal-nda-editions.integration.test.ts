import 'reflect-metadata';
import { randomUUID, createHash } from 'node:crypto';
import { ROLES, portalNdaEdition, portalNdaList, initialNdaStateSchema, type Role } from '@imbc/contracts';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { AuditService } from '../src/common/audit.service.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import * as schema from '../src/database/schema/index.js';
import { CurrentNdaService } from '../src/modules/registration/current-nda.service.js';
import { CurrentNdaController } from '../src/modules/registration/current-nda.controller.js';
import { NdaPublicationService } from '../src/modules/registration/nda-publication.service.js';
import { NdaPublicationController } from '../src/modules/registration/nda-publication.controller.js';
import { PortalNdaController } from '../src/modules/registration/portal-nda.controller.js';
import { SessionService, isInitialNdaPending } from '../src/modules/auth/session.service.js';
import { randomToken } from '../src/modules/auth/crypto.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { startHttp, type HttpStand } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'ADM-10 / FC-03: migration, trilingual NDA publication and actual role-bound acceptance',
  () => {
    const restricted = 'nda_ed_' + randomUUID().replaceAll('-', '');
    type Who = { user: AuthUser; token: string };
    const actors = {} as Record<Role, Who>;
    let owner: pg.Pool,
      runtime: pg.Pool,
      http: HttpStand,
      installed = false,
      sessions: SessionService,
      original: unknown[];
    beforeAll(async () => {
      owner = openTestPool();
      await resetDatabase(owner);
      await migrateThrough(owner, '0087_sme_inspection_sites');
      for (const role of ROLES) {
        const orgType = ORGANIZATION_TYPE[role];
        const org =
          (await owner.query('select id from organizations where type=$1 limit 1', [orgType])).rows[0] ??
          (
            await owner.query('insert into organizations(type,name) values($1,$2) returning id', [
              orgType,
              'Synthetic organization',
            ])
          ).rows[0];
        const email = randomUUID() + '@nda-edition.local',
          token = randomToken();
        const saved = (
          await owner.query(
            "insert into user_accounts(organization_id,role,state,email) values($1,$2,'active',$3) returning id",
            [org.id, role, email],
          )
        ).rows[0];
        await owner.query(
          "insert into sessions(token_hash,user_id,auth_version,idp_session_id,idp_auth_time,mfa_passed,expires_at) select $1,id,auth_version,$3,now(),true,now()+interval '1 hour' from user_accounts where id=$2",
          [createHash('sha256').update(token).digest('hex'), saved.id, randomUUID()],
        );
        await owner.query("insert into responsibility_acceptances(user_id,text_version) values($1,'1')", [saved.id]);
        actors[role] = {
          token,
          user: {
            id: saved.id,
            email,
            organizationId: org.id,
            organizationType: orgType,
            role,
            locale: 'en',
            fullName: null,
          },
        };
      }
      await owner.query("update user_accounts set locale='en' where role='operator'");
      await owner.query(
        "insert into nda_version(version_number,body,is_current) values(42,'Synthetic original legal text',true)",
      );
      await owner.query(
        "insert into account_nda_acceptance(user_account_id,organization_id,nda_version_id,accepted_at,ip_address) select $1,$2,id,now(),'192.0.2.99' from nda_version where version_number=42",
        [actors.manufacturer.user.id, actors.manufacturer.user.organizationId],
      );
      original = (await owner.query('select to_jsonb(e) facts from account_nda_acceptance e')).rows;
      await migrateThrough(owner, '0088_portal_nda_editions');
      await owner.query('create role ' + restricted + ' nologin');
      installed = true;
      await applyAppRoleGrants(owner, restricted);
      runtime = new pg.Pool({ ...owner.options, options: '-c role=' + restricted });
      const db = drizzle(runtime, { schema, casing: 'snake_case' });

      const audit = new AuditService(db),
        nda = new NdaPublicationService(runtime, audit),
        gate = new CurrentNdaService(runtime, audit);
      sessions = new SessionService(db, {} as never);
      http = await startHttp({
        controllers: [PortalNdaController, NdaPublicationController, CurrentNdaController],
        sessions,
        providers: [
          { provide: NdaPublicationService, useValue: nda },
          { provide: CurrentNdaService, useValue: gate },
          { provide: AuditService, useValue: audit },
        ],
      });
      http.audit.record.mockImplementation(audit.record.bind(audit));
    }, 120000);
    afterAll(async () => {
      await http?.close();
      await runtime?.end();
      if (installed) await owner.query('drop owned by ' + restricted + '; drop role ' + restricted);
      await owner?.end();
    });
    function call(a: Who, path: string, method = 'GET', body?: unknown, scope = a) {
      return fetch(http.base + '/api/v1/' + path, {
        method,
        headers: {
          cookie: 'imbc-session=' + a.token,
          origin: 'https://imbc.example.kz',
          'content-type': 'application/json',
          'x-imbc-nda-account': scope.user.id,
          'x-imbc-nda-organization': scope.user.organizationId,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    }
    it('historical evidence is unchanged and only the permitted role can create a draft or publish an exact three-language edition', async () => {
      expect((await owner.query('select to_jsonb(e) facts from account_nda_acceptance e')).rows).toEqual(original);
      for (const role of ROLES) expect(isInitialNdaPending((await sessions.resolve(actors[role].token))!)).toBe(false);
      const a = actors.administrator,
        id = randomUUID(),
        path = 'admin/nda/documents/' + id,
        now = {
          revision: 0,
          label: 'QA1',
          texts: { ru: 'Синтетический договор', kk: '', en: 'Synthetic English terms' },
          notes: '',
          requireReacceptance: true,
          validFrom: null,
          validUntil: null,
        };
      for (const role of ROLES.filter((r) => r !== 'administrator'))
        expect((await call(actors[role], path, 'PUT', now)).status).toBe(403);
      expect((await call(a, path, 'PUT', now, actors.operator)).status).toBe(409);
      expect((await call(a, path, 'PUT', now)).status).toBe(200);
      const publish = { revision: 1, previousVersionNumber: 42, operationKey: randomUUID() };
      expect((await call(a, path + '/publish', 'POST', publish)).status).toBe(422);
      const next = { ...now, revision: 1, texts: { ...now.texts, kk: 'Сынақ келісім' } };
      expect(
        (await Promise.all([call(a, path, 'PUT', next), call(a, path, 'PUT', next)])).map((r) => r.status).sort(),
      ).toEqual([200, 409]);
      expect(
        (
          await call(a, 'admin/nda/versions', 'POST', {
            operationKey: randomUUID(),
            previousVersionNumber: 42,
            body: 'one language only',
          })
        ).status,
      ).toBe(422);
      await expect(
        runtime.query("select * from publish_nda_version($1,$2,42,'one language only')", [a.user.id, randomUUID()]),
      ).rejects.toMatchObject({ code: '42501' });
      const editor = await call(a, path + '/publish', 'POST', { ...publish, revision: 2 });
      expect(editor.status, await editor.clone().text()).toBe(201);
      expect(portalNdaEdition.parse(await editor.json()).state).toBe('active');
      for (const role of ROLES)
        expect(isInitialNdaPending((await sessions.resolve(actors[role].token))!), role).toBe(true);
      expect((await call(a, 'admin/nda/documents')).status).toBe(403);
      for (const role of ROLES) {
        const u = actors[role];
        const r = await call(u, 'nda/initial');
        expect(r.status, role).toBe(200);
        const terms = initialNdaStateSchema.parse(await r.json());
        expect(terms.nda.version).toBe(43);
        if (role === 'operator') expect(terms.nda.body).toBe(now.texts.en);
        const decision = {
          accountId: u.user.id,
          organizationId: u.user.organizationId,
          intent: 'accept',
          accepted: true,
          versionNumber: 42,
        };
        expect((await call(u, 'nda/initial', 'POST', decision)).status).toBe(409);
        expect((await call(u, 'nda/initial', 'POST', { ...decision, versionNumber: 43 })).status, role).toBe(200);
        expect(isInitialNdaPending((await sessions.resolve(u.token))!), role).toBe(false);
      }
      expect(
        (
          await owner.query(
            'select to_jsonb(e) facts from account_nda_acceptance e join nda_version v on v.id=e.nda_version_id where v.version_number=42',
          )
        ).rows,
      ).toEqual(original);
      expect((await call(a, path + '/publish', 'POST', { ...publish, revision: 2 })).status).toBe(201);
      expect((await call(a, path, 'DELETE', { revision: 3 })).status).toBe(409);
      expect((await owner.query('select count(*)::int n from portal_nda_staff_acceptance')).rows[0].n).toBe(5);
      expect(
        (await owner.query("select count(*)::int n from audit_entries where action='nda.published'")).rows[0].n,
      ).toBe(1);
      const list = portalNdaList.parse(await (await call(a, 'admin/nda/documents')).json());
      expect(list.active?.signed).toBe(6);
      expect(list.activeCounts).toEqual({ signed: 6, eligible: 6 });
      expect((await call(a, 'admin/nda/versions/42')).status).toBe(200);
    }, 30000);
    it('two distinct completed drafts cannot both replace the reviewed edition; an unmarked edition never manufactures signatures or locks all roles at sign-in', async () => {
      const a = actors.administrator,
        ids = [randomUUID(), randomUUID()],
        body = {
          revision: 0,
          texts: { ru: 'Синтетическая редакция', kk: 'Сынақ', en: 'Synthetic revision' },
          notes: '',
          requireReacceptance: false,
          validFrom: null,
          validUntil: null,
        };
      for (const [i, id] of ids.entries())
        expect((await call(a, 'admin/nda/documents/' + id, 'PUT', { ...body, label: 'Parallel ' + i })).status).toBe(
          200,
        );
      const results = await Promise.all(
        ids.map((id) =>
          call(a, 'admin/nda/documents/' + id + '/publish', 'POST', {
            revision: 1,
            previousVersionNumber: 43,
            operationKey: randomUUID(),
          }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const workspace = portalNdaList.parse(await (await call(a, 'admin/nda/documents')).json());
      expect(workspace.active).toMatchObject({ versionNumber: 44, requireReacceptance: false, signed: 0 });
      // A-21 (M-09.4): a version without re-acceptance is the Manufacturers' agreement — its denominator is their accounts.
      const manufacturers = (await owner.query("select count(*)::int n from user_accounts where state='active' and role='manufacturer'")).rows[0].n;
      expect(manufacturers).toBeGreaterThan(0);
      expect(manufacturers).toBeLessThan((await owner.query("select count(*)::int n from user_accounts where state='active'")).rows[0].n);
      expect(workspace.activeCounts).toEqual({ signed: 0, eligible: manufacturers });
      expect(workspace.items.find((d) => d.versionNumber === 43)?.state).toBe('archived');
      expect(workspace.items.find((d) => d.versionNumber === 43)?.validUntil).toBeTruthy();
      for (const role of ROLES)
        expect(isInitialNdaPending((await sessions.resolve(actors[role].token))!), role).toBe(false);
      const now = await call(actors.manufacturer, 'nda/current');
      expect(now.status).toBe(200);
      expect((await now.json()) as { accepted: boolean; nda: { version: number } }).toMatchObject({
        accepted: false,
        nda: { version: 44 },
      });
      expect((await owner.query('select count(*)::int n from portal_nda_staff_acceptance')).rows[0].n).toBe(5);
      const draft = workspace.items.find((d) => d.state === 'draft')!;
      expect((await call(a, 'admin/nda/documents/' + draft.id, 'DELETE', { revision: draft.revision })).status).toBe(
        200,
      );
      expect((await call(a, 'admin/nda/documents/' + draft.id)).status).toBe(404);
    }, 30000);
  },
);
