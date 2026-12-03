// Runs the B4 read witnesses against the built portal, without Compose, Mailpit or external domains.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { observeProject, checkProjectAudit, csvRows } from './phase-b-witness.mjs';
const dist = process.env.PORTAL_PHASE_B_DIST || path.resolve('apps/web/dist'),
  origin = 'http://127.0.0.1:43752',
  id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  actorId = id(2),
  objectId = id(4),
  marker = 'Fixture project',
  privateMarker = 'Fixture limited note',
  audit = '/api/v1/audit/director/events',
  lps = '/api/v1/lps/observer/projects';
const actorName = 'Fixture, "Director"',
  org = 'Fixture IMBC',
  now = '2026-11-01T00:00:00Z';
const header =
  'event_id occurred_at action category result user_id user_name actor_role organization_id organization_name identity_source object_type object_id'.split(
    ' ',
  );
const events = [1, 2, 3].map((n) => ({
  id: id(20 + n),
  at: now,
  actor: {
    userId: actorId,
    organizationId: id(3),
    name: actorName,
    organizationName: org,
    role: 'director',
    identitySource: 'event',
  },
  action: 'lps.edit',
  category: 'localization',
  result: 'success',
  object: { type: 'lps_entry', id: objectId },
}));
const ref = { id: id(7), code: 'planning', names: { en: 'Planning', ru: 'Планирование', kk: 'Жоспарлау' } };
const project = {
  id: objectId,
  companyName: 'Fixture company',
  scopeDescription: marker,
  status: ref,
  regions: [],
  commodityTypes: [],
  potential: 'high',
  plannedLaunch: '2030',
  manufacturerProfileId: null,
};
const encode = (s) => '"' + s.replaceAll('"', '""') + '"';
test('real React links and downloaded bytes agree with the event list, scope, and public project projection', async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const errors = [],
    state = { retired: false, badFile: false };
  try {
    for (const role of ['observer', 'director']) {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        locale: 'en',
        serviceWorkers: 'block',
        acceptDownloads: true,
      });
      await ctx.addCookies([{ name: 'NEXT_LOCALE', value: 'en', url: origin }]);
      await ctx.route('**/*', async (r) => {
        const u = new URL(r.request().url());
        if (u.origin !== origin || r.request().method() !== 'GET') return r.abort();
        if (u.pathname === '/api/auth/me')
          return r.fulfill({
            json: {
              user: {
                id: role === 'director' ? actorId : id(9),
                email: role + '@fixture.local',
                fullName: role,
                role,
                organizationType: role === 'director' ? 'imbc' : 'observer',
                organizationId: id(3),
                locale: 'en',
              },
              gates: { mfa: true, responsibility: true },
              homePath: '/dashboard',
            },
          });
        if (u.pathname.startsWith('/api/')) {
          if (!r.request().headers()['x-imbc-catalog-context'])
            return r.fulfill({ status: 403, json: { code: 'forbidden' } });
          if (u.pathname.startsWith(audit) && role === 'director') {
            if (u.pathname === audit + '/export') {
              const rows = (state.badFile ? events.slice(1) : events).map((e) => [
                e.id,
                e.at,
                e.action,
                e.category,
                e.result,
                e.actor.userId,
                e.actor.name,
                e.actor.role,
                e.actor.organizationId,
                e.actor.organizationName,
                e.actor.identitySource,
                e.object.type,
                e.object.id,
              ]);
              return r.fulfill({
                contentType: 'text/csv;charset=utf-8',
                body: '\uFEFF' + [header, ...rows].map((r) => r.map(encode).join(',')).join('\r\n') + '\r\n',
              });
            }
            if (u.pathname === audit)
              return r.fulfill({
                json: {
                  items: events,
                  total: 3,
                  limit: 20,
                  offset: 0,
                  summary: { entries: 3, success: 3, denied: 0, failed: 0, users: 1, organizations: 1 },
                  facets: {
                    roles: ['director'],
                    actions: ['lps.edit'],
                    categories: ['localization'],
                    results: ['success'],
                  },
                },
              });
            if (u.pathname === audit + '/' + events[0].id)
              return r.fulfill({
                json: { ...events[0], changes: [{ field: 'potential', before: 'low', after: 'high' }] },
              });
          }
          if (u.pathname.startsWith(lps) && role === 'observer') {
            if (u.pathname === lps)
              return r.fulfill({
                json: { items: state.retired ? [] : [project], total: state.retired ? 0 : 1, limit: 20, offset: 0 },
              });
            if (u.pathname === lps + '/overview')
              return r.fulfill({
                json: {
                  totalEntries: state.retired ? 0 : 1,
                  statuses: [{ reference: ref, count: state.retired ? 0 : 1 }],
                  regions: [],
                  commodityTypes: [],
                  potentialByStatus: state.retired ? [] : [{ statusId: ref.id, potential: 'high', count: 1 }],
                  // Owner decision 03.12.2026: the observer's overview carries the two portfolio totals.
                  portfolio: { investmentUsd: null, newJobs: null },
                },
              });
            if (u.pathname === lps + '/' + objectId && !state.retired) return r.fulfill({ json: project });
          }
          return r.fulfill({ status: 403, json: { code: 'forbidden' } });
        }
        const f = u.pathname.startsWith('/assets/') ? u.pathname.slice(1) : 'index.html';
        if (!/^(assets\/[\w@.+-]+|index\.html)$/.test(f)) return r.abort();
        const ct =
          {
            html: 'text/html',
            js: 'application/javascript',
            css: 'text/css',
            svg: 'image/svg+xml',
            woff: 'font/woff',
            woff2: 'font/woff2',
          }[f.split('.').at(-1)] ?? 'application/octet-stream';
        return r.fulfill({ contentType: ct, body: await fs.readFile(path.join(dist, f)) });
      });
      try {
        const page = await ctx.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', (e) => errors.push(e.message));
        const props = { page, base: origin, marker, privateMarker, id: objectId, actorId };
        if (role === 'observer') {
          await observeProject({
            ...props,
            expected: { company: { name: project.companyName }, scopeDescription: marker },
          });
          state.retired = true;
          await observeProject({ ...props, expected: null });
        } else {
          assert.equal(await checkProjectAudit(props), 3);
          state.badFile = true;
          await assert.rejects(() => checkProjectAudit(props), { name: 'AssertionError' });
        }
      } finally {
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(errors, []);
});
test('CSV reader preserves multiline and quoted names, and rejects an unclosed field', () => {
  const enc = new TextEncoder();
  assert.deepEqual(csvRows(enc.encode('\uFEFF"id","actor"\r\n"1","A, ""Б""\nҚ"\r\n')), [
    ['id', 'actor'],
    ['1', 'A, "Б"\nҚ'],
  ]);
  assert.throws(() => csvRows(enc.encode('id,"broken')));
});
