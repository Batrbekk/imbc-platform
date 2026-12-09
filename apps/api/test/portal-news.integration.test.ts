import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { ROLES, PORTAL_NEWS_FACETS_MEDIA, portalNewsList, portalNewsEditorialEntry } from '@imbc/contracts';
import { openTestPool, resetDatabase, migrateThrough } from './support/database.js';
import { HttpStand, startHttp } from './support/http.js';
import { createVerifiedFixtureWorkflow } from './support/verified-fixture.js';
import { seedSubmissionProfile } from './support/profile-submit.js';
import { ORGANIZATION_TYPE } from './support/organization-type.js';
import { PortalNewsService } from '../src/modules/portal-news/portal-news.service.js';
import { PortalNewsController, PortalNewsEditorialController } from '../src/modules/portal-news/portal-news.module.js';
import { AuditService } from '../src/common/audit.service.js';
import { loadDatabasePolicy, POLICY } from '../src/common/policy.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';
import type { Database } from '../src/database/database.module.js';
import * as schema from '../src/database/schema/index.js';
describe.skipIf(!process.env.TEST_DATABASE_URL)(
  'OP-07 published news / admin editorial HTTP on native PostgreSQL',
  () => {
    let pool: pg.Pool, app: pg.Pool, http: HttpStand, flow: Awaited<ReturnType<typeof createVerifiedFixtureWorkflow>>;
    const roleName = 'news_' + randomUUID().replaceAll('-', '');
    let granted = false;
    const actors: Partial<Record<AuthUser['role'], AuthUser>> = {};
    const payload = {
      title: { kk: 'Жаңа жоба', ru: 'Новый проект', en: 'New project' },
      body: { kk: 'Жоба туралы', ru: 'О проекте', en: 'About a project' },
      category: 'company',
      state: 'hidden',
      profileId: null,
      target: null,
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
          ...headers,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    beforeAll(async () => {
      pool = openTestPool('news-qa');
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
        const email = randomUUID() + '@news.local',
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
      app = new pg.Pool({ ...pool.options, options: '-c role=' + roleName, application_name: 'news-runtime' });
      const db = drizzle(app, { schema }) as Database;
      http = await startHttp({
        controllers: [PortalNewsController, PortalNewsEditorialController],
        actors,
        providers: [
          { provide: POLICY, useValue: await loadDatabasePolicy(db) },
          { provide: PortalNewsService, useValue: new PortalNewsService(app, new AuditService(db)) },
        ],
      });
    }, 120000);
    afterAll(async () => {
      await flow?.close();
      await http?.close();
      await app?.end();
      try {
        if (granted) await pool.query('drop owned by ' + roleName + ';drop role ' + roleName);
      } finally {
        await pool?.end();
      }
    });
    it('only readers may access published projections and only admins can edit; hidden/deleted direct paths close immediately', async () => {
      for (const role of ROLES) {
        expect((await req(role, 'news')).status).toBe(['operator', 'observer', 'director'].includes(role) ? 200 : 403);
        expect((await req(role, 'admin/news')).status).toBe(role === 'administrator' ? 200 : 403);
      }
      expect(
        (
          await req('administrator', 'admin/news', 'POST', payload, randomUUID(), {
            'x-imbc-news-context': 'different-session',
          })
        ).status,
      ).toBe(409);
      expect((await req('administrator', 'admin/news?category=audits')).status).toBe(400);
      await expect(app.query("select portal_news_emit('profile','not-a-publication',NULL)")).rejects.toMatchObject({
        code: '42501',
      });
      await expect(app.query("update portal_news_item set source='auto' where false")).rejects.toMatchObject({
        code: '42501',
      });
      const key = randomUUID(),
        first = await req('administrator', 'admin/news', 'POST', payload, key);
      expect(first.status).toBe(201);
      const draft = portalNewsEditorialEntry.parse(await first.json());
      // B-24: «Source» and «Visibility» facets narrow the register — AND between them, OR inside one; a stray value is 400.
      const ids = async (query: string) =>
        ((await (await req('administrator', 'admin/news?' + query)).json()) as { items: { id: string }[] }).items.map((i) => i.id);
      const other = draft.state === 'published' ? 'hidden' : 'published';
      expect(await ids('source=manual&state=' + draft.state)).toContain(draft.id);
      expect(await ids('source=auto')).not.toContain(draft.id);
      expect(await ids('state=' + other)).not.toContain(draft.id);
      expect(await ids('state=hidden&state=published&source=manual&source=auto')).toContain(draft.id);
      expect((await req('administrator', 'admin/news?source=robot')).status).toBe(400);
      const replay = await req('administrator', 'admin/news', 'POST', payload, key);
      expect(((await replay.json()) as { id: string }).id).toBe(draft.id);
      expect((await req('administrator', 'admin/news', 'POST', { ...payload, state: 'published' }, key)).status).toBe(
        409,
      );
      expect((await req('operator', 'news/' + draft.id)).status).toBe(404);
      expect((await req('administrator', 'admin/news', 'POST', { ...payload, title: { en: 'missing' } })).status).toBe(
        400,
      );
      const published = await req('administrator', 'admin/news/' + draft.id + '/visibility', 'POST', {
        version: draft.version,
        state: 'published',
      });
      expect(published.status).toBe(200);
      for (const language of ['kk', 'ru', 'en'] as const) {
        const r = await req('observer', 'news?language=' + language + '&category=company');
        const v = portalNewsList.parse(await r.json());
        expect(v.items[0]?.title).toBe(payload.title[language]);
      }
      expect(portalNewsList.parse(await (await req('operator', 'news?language=en&q=irrelevant')).json()).total).toBe(0);
      const next = portalNewsList.parse(await (await req('operator', 'news?limit=1&offset=1')).json());
      expect(next.items).toEqual([]);
      expect(next.total).toBe(1);
      expect(
        portalNewsList.parse(await (await req('operator', 'news?from=1900-01-01&to=1900-01-03')).json()).total,
      ).toBe(0);
      expect((await req('operator', 'news?from=2026-02-01&to=2026-01-01')).status).toBe(400);
      expect(
        (
          await req('administrator', 'admin/news/' + draft.id + '/visibility', 'POST', {
            version: draft.version,
            state: 'hidden',
          })
        ).status,
      ).toBe(409);
      const hidden = portalNewsEditorialEntry.parse(
        await (
          await req('administrator', 'admin/news/' + draft.id + '/visibility', 'POST', { version: 2, state: 'hidden' })
        ).json(),
      );
      expect(hidden.state).toBe('hidden');
      expect((await req('director', 'news/' + draft.id)).status).toBe(404);
      expect((await req('administrator', 'admin/news/' + draft.id, 'DELETE', { version: 3 })).status).toBe(200);
      expect(portalNewsList.parse(await (await req('operator', 'news')).json()).total).toBe(0);
    });
    it('announces only a committed register entry and removes the news when the source is withdrawn', async () => {
      const by = actors.expert!.id;
      const reference = async (code: string, value: string) => {
        const dictionary =
          (await pool.query('select id from dictionary where code=$1', [code])).rows[0]?.id ??
          (await pool.query('insert into dictionary(code,name)values($1,$2)returning id', [code, code])).rows[0].id;
        return (
          (await pool.query('select id from dictionary_entry where dictionary_id=$1 and code=$2', [dictionary, value]))
            .rows[0]?.id ??
          (
            await pool.query('insert into dictionary_entry(dictionary_id,code)values($1,$2)returning id', [
              dictionary,
              value,
            ])
          ).rows[0].id
        );
      };
      const company = (
        await pool.query('insert into lps_company(name,created_by,updated_by)values($1,$2,$2)returning id', [
          'Fixture LPS',
          by,
        ])
      ).rows[0].id;
      const source = await reference('programme', 'LPS'),
        status = await reference('lps_status', 'planning');
      const sql =
        'insert into lps_entry(lps_company_id,source_type_id,scope_description,status_id,created_by,updated_by,comment) values($1,$2,$3,$4,$5,$5,$6)returning id';
      const values = [company, source, 'published register item', status, by, 'confidential-review-comment'];
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query(sql, values);
        await client.query('rollback');
      } finally {
        client.release();
      }
      const projects = async () =>
        portalNewsList
          .parse(await (await req('director', 'news?category=company&language=en')).json())
          .items.filter((n) => n.trigger === 'project');
      expect(await projects()).toHaveLength(0);
      const entry = (await pool.query(sql, values)).rows[0].id;
      const rows = await projects();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.company).toBeNull();
      expect(await (await req('operator','news/'+rows[0]!.id+'?projectLink=1')).json()).toHaveProperty('projectId',entry);
      expect(await (await req('operator','news/'+rows[0]!.id)).json()).not.toHaveProperty('projectId');
      expect(await (await req('director','news/'+rows[0]!.id+'?projectLink=1')).json()).not.toHaveProperty('projectId');
      // Сверка с прототипом 07.12.2026: «Тип события» — типы ленты; фильтр по типу отбирает только этот тип.
      // The 9abe3772 tab parses a strict seven-property object. Exercise its HTTP request and its exact validator.
      const oldList = portalNewsList.pick({ items:true, total:true, offset:true, limit:true, nextCursor:true, companies:true, categories:true }).strict();
      for (const accept of ['*/*', 'application/json']) {
        const legacy = await req('director', 'news?category=company&language=en', 'GET', undefined, undefined, { accept });
        expect(legacy.status).toBe(200);
        expect(legacy.headers.get('vary')?.toLowerCase()).toContain('accept');
        expect(oldList.parse(await legacy.json()).items.some(n => n.id === rows[0]!.id)).toBe(true);
      }
      const modern = await req('director', 'news?trigger=project&language=en','GET',undefined,undefined,{ accept: PORTAL_NEWS_FACETS_MEDIA + ', application/json;q=0.9' });
      expect(modern.status).toBe(200);
      expect(modern.headers.get('content-type')).toContain(PORTAL_NEWS_FACETS_MEDIA);
      const byTrigger = portalNewsList.parse(await modern.json());
      expect(byTrigger.triggers).toContain('project');
      expect(byTrigger.items.map((n) => n.trigger)).toEqual(byTrigger.items.map(() => 'project'));
      expect(byTrigger.items.some((n) => n.id === rows[0]!.id)).toBe(true);
      // P2-10: the automatic heading names the company and the object, so several project events differ in the feed.
      expect(rows[0]!.title).toBe('New localization project: Fixture LPS — published register item');
      const ruItem = portalNewsList
        .parse(await (await req('observer', 'news?category=company&language=ru')).json())
        .items.find((n) => n.id === rows[0]!.id);
      expect(ruItem?.title).toBe('Новый проект по локализации: Fixture LPS — published register item');
      // P2-02 (0124): the stored kk texts use «Жергіліктендіру»; an item kept with the 0068 heading is still automatic.
      const stored = (await pool.query("select title_i18n->>'kk' title,body_i18n->>'kk' body from portal_news_item where id=$1", [rows[0]!.id])).rows[0];
      expect(stored).toEqual({ title: 'Жергіліктендіру жобасы жарияланды', body: 'Жергіліктендіру тізіліміне жоба қосылды.' });
      const kkTitle = async () => portalNewsList.parse(await (await req('observer', 'news?category=company&language=kk')).json())
        .items.find((n) => n.id === rows[0]!.id)?.title;
      expect(await kkTitle()).toBe('Жаңа жергіліктендіру жобасы: Fixture LPS — published register item');
      await pool.query("update portal_news_item set title_i18n=title_i18n||'{\"kk\":\"Оқшаулау жобасы жарияланды\"}'::jsonb where id=$1", [rows[0]!.id]);
      expect(await kkTitle()).toBe('Жаңа жергіліктендіру жобасы: Fixture LPS — published register item');
      await pool.query("update portal_news_item set title_i18n=title_i18n||'{\"kk\":\"Жергіліктендіру жобасы жарияланды\"}'::jsonb where id=$1", [rows[0]!.id]);
      expect(JSON.stringify(rows)).not.toContain('confidential-review-comment');
      // An edited heading is the editor's: it is shown as stored.
      await pool.query("update portal_news_item set title_i18n=title_i18n||'{\"en\":\"Edited heading\"}'::jsonb where id=$1", [rows[0]!.id]);
      expect((await projects())[0]!.title).toBe('Edited heading');
      await pool.query('update lps_entry set deleted_at=now(),deleted_by=$2 where id=$1', [entry, by]);
      expect(await projects()).toHaveLength(0);
      expect((await req('director', 'news/' + rows[0]!.id)).status).toBe(404);
    });
    it('does not publish draft verification, emits exactly one public event after catalogue publication and no second one on refresh', async () => {
      const g = await seedSubmissionProfile(pool);
      flow = await createVerifiedFixtureWorkflow(pool);
      await flow.verify(g);
      expect(portalNewsList.parse(await (await req('operator', 'news')).json()).total).toBe(0);
      await flow.green(g);
      const listed = portalNewsList.parse(await (await req('operator', 'news?language=en')).json());
      const n = listed.items.find((v) => v.trigger === 'profile' && v.company?.id === g.profile);
      expect(n).toBeDefined();
      expect(JSON.stringify(n)).not.toContain(actors.expert!.email);
      await pool.query('update catalog_visible set verified_at=verified_at where profile_id=$1', [g.profile]);
      expect(portalNewsList.parse(await (await req('operator', 'news')).json()).total).toBe(1);
      await flow.addSurvey(g);
      const survey = portalNewsList.parse(
        await (await req('observer', 'news?language=en&category=audits&company=' + g.profile)).json(),
      );
      expect(survey.items.map((x) => x.trigger)).toEqual(['site']);
      expect(JSON.stringify(survey)).not.toContain('signed.pdf');
      const page1 = portalNewsList.parse(await (await req('operator', 'news?limit=1')).json());
      expect(page1.nextCursor).not.toBeNull();
      const page2 = portalNewsList.parse(
        await (await req('operator', 'news?limit=1&cursor=' + encodeURIComponent(page1.nextCursor!))).json(),
      );
      expect(page2.items[0]!.id).not.toBe(page1.items[0]!.id);
      expect(page2.nextCursor).toBeNull();
      expect((await req('operator', 'news?cursor=not-a-cursor')).status).toBe(400);
      const manual = { ...payload, state: 'published', profileId: g.profile, target: 'products' };
      expect((await req('administrator', 'admin/news', 'POST', manual)).status).toBe(201);
      await pool.query('delete from catalog_visible where profile_id=$1', [g.profile]);
      expect((await req('operator', 'news/' + n!.id)).status).toBe(404);
      expect(portalNewsList.parse(await (await req('observer', 'news')).json()).total).toBe(0);
    }, 90000);
  },
);
