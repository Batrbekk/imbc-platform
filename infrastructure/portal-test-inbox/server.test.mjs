import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parseConfig, findFreshCode, makeServer, FIXED, loadUpstream } from './server.mjs';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const now = Date.UTC(2026, 10, 29, 12),
  until = new Date(now + 7200_000).toISOString();
const tokens = Object.keys(FIXED).map(() => randomBytes(32).toString('base64url'));
const accounts = Object.entries(FIXED).map(([role, email], i) => ({
  role,
  email,
  tokenSha256: sha(tokens[i]),
  expiresAt: until,
}));
const template = await Promise.all(
  ['ru', 'kk', 'en'].map(
    async (l) =>
      JSON.parse(await readFile(new URL(`../../apps/api/src/mail/messages/${l}.json`, import.meta.url), 'utf8'))
        .templates['NOT-02'].subject,
  ),
);
const sender = 'service@test.local',
  email = FIXED.manufacturer;
const msg = (c = 0, offset = 1000, locale = 0) => ({
  Created: new Date(now - offset).toISOString(),
  From: { Address: sender },
  To: [{ Address: email }],
  Cc: [],
  Bcc: [],
  Attachments: 0,
  Subject: template[locale].replace('{code}', String(c).padStart(6, '0')),
});
const options = { env: 'staging', origin: 'https://example.test', upstream: 'http://mailpit:8025/dev-mail/', sender };
const config = parseConfig({ version: 1, accounts }, 'tester:dummy', options);
const running = [];
after(() =>
  Promise.all(
    running.map(
      (s) =>
        new Promise((r) => {
          s.closeAllConnections();
          s.close(r);
        }),
    ),
  ),
);
async function start(fn, configArg = config) {
  const s = makeServer(configArg, { now: () => now, read: fn });
  running.push(s);
  await new Promise((r, e) => s.once('error', e).listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${s.address().port}`;
}
const header = (i = 0) => ({ Authorization: `Bearer ${tokens[i]}` });
test('one time-limited identity per fixed QA account; no arbitrary inbox, target or environment', async () => {
  const source = await readFile(new URL('../../scripts/portal-qa/browser.mjs', import.meta.url), 'utf8');
  for (const [role, addr] of Object.entries(FIXED)) assert.ok(source.includes(`${role}: ['${addr}',`));
  for (const patch of [
    { env: 'production' },
    { origin: 'http://example.test' },
    { upstream: 'http://user:pass@mailpit:8025/dev-mail/' },
    { upstream: 'http://db:5432/dev-mail/' },
    { upstream: 'http://mailpit:8025/other/' },
    { sender: 'a\r\nx:b' },
  ])
    assert.throws(() => parseConfig({ version: 1, accounts }, 'u:p', { ...options, ...patch }));
  for (const patch of [
    { tokenSha256: accounts[1].tokenSha256 },
    { role: 'expert' },
    { email: 'victim@external.com' },
    { expiresAt: 'invalid' },
    { token: 'raw' },
    { tokenSha256: '0000' },
  ])
    assert.throws(() =>
      parseConfig({ version: 1, accounts: [{ ...accounts[0], ...patch }, ...accounts.slice(1)] }, 'u:p', options),
    );
  assert.doesNotThrow(() =>
    parseConfig({ version: 1, accounts }, 'u:p', {
      ...options,
      upstream: 'http://imbc-public-green-ingress:8025/dev-mail/',
    }),
  );
});
test('exactly one fixed-recipient, exact sender and official three localized login subjects; not other letters, old codes nor mixed recipients', () => {
  for (const l of [0, 1, 2])
    assert.equal(findFreshCode([msg(7, 2000, l), msg(41, 3000, l)], email, sender, now), '000007');
  const bad = [
    { To: [{ Address: email }, { Address: FIXED.expert }] },
    { Cc: [{ Address: FIXED.expert }] },
    { Bcc: [{ Address: FIXED.expert }] },
    { To: [{ Address: FIXED.operator }] },
    { From: { Address: 'wrong@test.local' } },
    { Subject: 'Пароль: 012345' },
    { Subject: 'Re: ' + msg().Subject },
    { Subject: msg().Subject + '\n' },
    { Subject: template[0].replace('{code}', '0123456') },
    { Created: new Date(now - 600000).toISOString() },
    { Created: new Date(now + 1).toISOString() },
    { Created: 'not a date' },
    { Created: '2026-11-29' },
    { Attachments: 1 },
  ];
  for (const patch of bad)
    assert.equal(findFreshCode([{ ...msg(), ...patch }], email, sender, now), null, JSON.stringify(patch));
  assert.equal(findFreshCode([msg(1), msg(2)], email, sender, now), null, 'no guess on identical timestamp');
});
test('public page only: bearer never in HTML, no remote code/cookies; auth and scope precede private requests; errors and rate limits disclose no message', async () => {
  let reads = [];
  const base = await start(async (assigned) => {
    reads.push(assigned);
    return [msg(723456)];
  });
  const page = await fetch(base + '/test-access/');
  assert.equal(page.status, 200);
  const html = await page.text();
  for (const t of ['Русский', 'Қазақша', 'English']) assert.ok(html.includes(t));
  assert.ok(!html.includes(email));
  assert.ok(page.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(page.headers.get('cache-control'), /no-store/);
  assert.equal(page.headers.get('set-cookie'), null);
  for (const [path, opts, status] of [
    ['/test-access/code', {}, 405],
    ['/test-access/code?recipient=foo', { method: 'POST', headers: header() }, 404],
    ['/test-access/code', { method: 'POST' }, 401],
    ['/test-access/code', { method: 'POST', headers: { ...header(), Origin: 'https://foreign.test' } }, 403],
    ['/test-access/code', { method: 'POST', headers: header(), body: '{}' }, 400],
  ])
    assert.equal((await fetch(base + path, opts)).status, status);
  assert.equal(reads.length, 0);
  const a = await fetch(base + '/test-access/code', { method: 'POST', headers: header() });
  assert.deepEqual(await a.json(), { code: '723456' });
  assert.equal(a.headers.get('cache-control'), 'no-store');
  const b = await fetch(base + '/test-access/code', { method: 'POST', headers: header(1) });
  assert.equal(b.status, 204);
  assert.deepEqual(reads, [accounts[0].email, accounts[1].email]);
  let res;
  for (let i = 0; i < 12; i++) res = await fetch(base + '/test-access/code', { method: 'POST', headers: header() });
  assert.equal(res.status, 429);
  assert.ok(res.headers.get('retry-after'));
  const expired = parseConfig(
    { version: 1, accounts: accounts.map((a) => ({ ...a, expiresAt: new Date(now - 1).toISOString() })) },
    'any:dummy',
    options,
  );
  let hits = 0;
  const e = await start(async () => {
    hits++;
    return [];
  }, expired);
  assert.equal((await fetch(e + '/test-access/code', { method: 'POST', headers: header() })).status, 401);
  assert.equal(hits, 0);
});
test('uses only a fixed private Mailpit search endpoint and metadata, never follows redirects, fails closed on exceptions or a malformed envelope', async () => {
  let calls = 0;
  const mock = async (u, opts) => {
    calls++;
    assert.equal(u.origin, 'http://mailpit:8025');
    assert.equal(u.pathname, '/dev-mail/api/v1/search');
    assert.equal(u.searchParams.get('query'), 'to:' + email);
    assert.equal(opts.redirect, 'error');
    assert.ok(opts.headers.Authorization.startsWith('Basic '));
    return Response.json({ messages: [msg(1)] });
  };
  assert.equal((await loadUpstream(config, email, mock)).length, 1);
  assert.equal(calls, 1);
  await assert.rejects(() => loadUpstream(config, 'not@known.local', mock));
  assert.equal(calls, 1);
  await assert.rejects(() => loadUpstream(config, email, async () => Response.json({ notMessages: [] })));
  const b = await start(async () => {
    throw new Error('synthetic-private-detail');
  });
  const r = await fetch(b + '/test-access/code', { method: 'POST', headers: header() });
  assert.equal(r.status, 503);
  assert.ok(!(await r.text()).includes('synthetic-private-detail'));
});
