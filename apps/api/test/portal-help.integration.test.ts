import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { ROLES, catalogDownloadContext, helpFeed, helpEditorList } from '@imbc/contracts';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { HttpStand, startHttp } from './support/http.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { PortalHelpService } from '../src/modules/portal-help/portal-help.service.js';
import { HelpController, HelpEditorController } from '../src/modules/portal-help/portal-help.module.js';
import { AuditService } from '../src/common/audit.service.js';
import { loadDatabasePolicy, POLICY } from '../src/common/policy.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'HELP role-scoped editorial / publications on native PostgreSQL',
  () => {
    let pool: pg.Pool, app: pg.Pool, http: HttpStand;
    const roleName = 'help_' + randomUUID().replaceAll('-', '');
    let granted = false;
    const actors: Partial<Record<AuthUser['role'], AuthUser>> = {};
    const article = {
      title: { ru: 'Вопрос', kk: 'Сұрақ', en: 'Question' },
      content: { ru: 'Ответ', kk: 'Жауап', en: 'Answer' },
      category: 'profile',
      state: 'published',
      roles: ['operator'],
    };
    function req(
      role: string,
      path: string,
      method = 'GET',
      body?: unknown,
      key = randomUUID(),
      headers: Record<string, string> = {},
    ) {
      return fetch(http.base + '/api/v1/' + path, {
        method,
        headers: {
          cookie: 'imbc-session=' + role,
          origin: 'https://imbc.example.kz',
          'content-type': 'application/json',
          'idempotency-key': key,
          ...(actors[role as AuthUser['role']]
            ? { 'x-imbc-help-context': catalogDownloadContext(actors[role as AuthUser['role']]!) }
            : {}),
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    beforeAll(async () => {
      pool = openTestPool('help-qa');
      await resetDatabase(pool);
      await migrateThrough(pool);
      for (const role of ROLES) {
        const type = ORGANIZATION_TYPE[role];
        const org = (
          await pool.query(
            type === 'imbc'
              ? "select id from organizations where type='imbc'"
              : 'insert into organizations(type,name)values($1,$2)returning id',
            type === 'imbc' ? [] : [type, randomUUID()],
          )
        ).rows[0].id;
        const email = randomUUID() + '@help.local',
          userId = (
            await pool.query(
              "insert into user_accounts(organization_id,role,email,state)values($1,$2,$3,'active')returning id",
              [org, role, email],
            )
          ).rows[0].id;
        actors[role] = {
          id: userId,
          role,
          email,
          organizationId: org,
          organizationType: type,
          fullName: null,
          locale: 'en',
        };
      }
      await pool.query('create role ' + roleName);
      granted = true;
      await applyAppRoleGrants(pool, roleName);
      app = new pg.Pool({ ...pool.options, options: '-c role=' + roleName, application_name: 'help-runtime' });
      const db = drizzle(app, { schema }) as Database;
      http = await startHttp({
        controllers: [HelpController, HelpEditorController],
        actors,
        providers: [
          { provide: POLICY, useValue: await loadDatabasePolicy(db) },
          { provide: PortalHelpService, useValue: new PortalHelpService(app, new AuditService(db)) },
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

    it('uses the assigned audience for every role and locale; drafts, removed audiences and support settings stay separate', async () => {
      for (const r of ROLES) {
        const response = await req(r, 'help?language=en');
        expect(response.status).toBe(200);
        const f = helpFeed.parse(await response.json());
        expect(f.items.length).toBeGreaterThan(0);
        expect(f.supportEmail).toBeNull();
        expect((await req(r, 'admin/help')).status).toBe(r === 'administrator' ? 200 : 403);
      }
      expect(
        (await req('administrator', 'admin/help', 'GET', undefined, randomUUID(), { 'x-imbc-help-context': 'stale' }))
          .status,
      ).toBe(409);
      const id = randomUUID(),
        path = 'admin/help/articles/' + id,
        write = (version: number, fields: unknown) =>
          req('administrator', path, 'PUT', { expectedVersion: version, article: fields });
      const get = async (role: string, l = 'en') =>
        helpFeed.parse(await (await req(role, 'help?language=' + l)).json()).items.find((a) => a.id === id);
      const check = await write(0, article);
      expect(check.status).toBe(200);
      for (const l of ['ru', 'kk', 'en'] as const) expect((await get('operator', l))?.content).toBe(article.content[l]);
      for (const r of ROLES.filter((r) => r !== 'operator')) expect(await get(r)).toBeUndefined();
      expect(
        (await req('administrator', path, 'PUT', { expectedVersion: 1, article: { ...article, roles: [] } })).status,
      ).toBe(400);
      expect((await write(1, { ...article, title: { ...article.title, kk: '' } })).status).toBe(400);
      // Two editors on the same baseline: exactly one writes and logs a new version.
      const won = await Promise.all([
        write(1, { ...article, roles: ['director'] }),
        write(1, { ...article, roles: ['director'] }),
      ]);
      expect(won.map((x) => x.status).sort()).toEqual([200, 409]);
      expect(await get('operator')).toBeUndefined();
      expect((await get('director'))?.title).toBe('Question');
      const db = await app.connect();
      try {
        await db.query('BEGIN');
        await db.query('DELETE FROM help_article_roles WHERE article_id=$1', [id]);
        await expect(db.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
      } finally {
        await db.query('ROLLBACK');
        db.release();
      }
      // A-33: a draft keeps an audience and one complete language; an empty article is refused and creates nothing.
      expect(
        (await write(2, { ...article, state: 'draft', roles: [], title: { ...article.title, ru: '' } })).status,
      ).toBe(400);
      const blank = { ru: '', kk: '', en: '' };
      for (const state of ['draft', 'hidden'] as const)
        expect((await write(2, { ...article, state, title: blank, content: blank })).status, state).toBe(400);
      const ghost = randomUUID();
      expect(
        (await req('administrator', 'admin/help/articles/' + ghost, 'PUT', {
          expectedVersion: 0, article: { ...article, state: 'draft', roles: [], title: blank, content: blank },
        })).status,
      ).toBe(400);
      expect((await pool.query('select count(*)::int n from help_articles where id=$1', [ghost])).rows[0].n).toBe(0);
      expect(
        (await write(2, { ...article, state: 'draft', roles: ['director'], title: { ...article.title, ru: '' } })).status,
      ).toBe(200);
      expect(await get('director')).toBeUndefined();
      let l = helpEditorList.parse(await (await req('administrator', 'admin/help')).json());
      expect(l.items.find((a) => a.id === id)?.version).toBe(3);
      expect((await req('administrator', path, 'DELETE', { expectedVersion: 3 })).status).toBe(200);
      l = helpEditorList.parse(await (await req('administrator', 'admin/help')).json());
      expect(l.items.some((a) => a.id === id)).toBe(false);
      expect((await write(0, article)).status).toBe(409);
      expect((await req('operator', path, 'PUT', { expectedVersion: 0, article })).status).toBe(403);
      expect(
        (
          await pool.query('select count(*)::int n from audit_entries where object_id=$1 and action like $2', [
            id,
            'help.%',
          ])
        ).rows[0].n,
      ).toBe(4);
      const contact = 'helpdesk@test.local';
      expect(
        (await req('administrator', 'admin/help/support', 'PUT', { expectedVersion: 0, email: contact })).status,
      ).toBe(200);
      expect(
        (await req('administrator', 'admin/help/support', 'PUT', { expectedVersion: 0, email: null })).status,
      ).toBe(409);
      expect(helpFeed.parse(await (await req('manufacturer', 'help')).json()).supportEmail).toBe(contact);
    });
  },
);
