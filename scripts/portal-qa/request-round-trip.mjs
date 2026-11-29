// An opt-in, auditable write to isolated QA data. Leaves one clearly labelled CLOSED request.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { finalizeRequestRoundTrip } from './cabinet-finalization.mjs';
import { base, browser, signIn, signOut, dictionary } from './browser.mjs';
const tag = 'QA-PORTAL-' + randomUUID(),
  message = 'Synthetic cabinet handoff',
  answer = 'Synthetic expert reply';
const liveWait = process.env.PORTAL_QA_SCOPE === 'isolated-staging' ? {} : { timeout: 45000 };
const proof = {
  created: false,
  expertRead: false,
  answered: false,
  shownClosed: false,
  absentFromOpen: false,
  persisted: false,
};
let operator,
  expert,
  step = 'opt-in';
try {
  assert.equal(
    process.env.PORTAL_WRITE_CASE,
    'synthetic-request',
    'Set PORTAL_WRITE_CASE=synthetic-request for this isolated demo',
  );
  step = 'operator-login';
  operator = await signIn('operator', 'ru');
  step = 'expert-login';
  expert = await signIn('expert', 'en');
  const visit = async (s, path, api, status) => {
    const [r] = await Promise.all([
      s.page.waitForResponse((r) => {
        const u = new URL(r.url());
        return (
          r.request().method() === 'GET' && u.pathname === api && (!status || u.searchParams.get('status') === status)
        );
      }),
      s.page.goto(base + path),
    ]);
    assert.equal(r.status(), 200);
    return r.json();
  };
  const api = '/api/v1/operator/imbc-requests',
    staffApi = '/api/v1/imbc/imbc-requests';
  const o = operator.page,
    e = expert.page,
    ot = dictionary('ru').operatorRequests,
    et = dictionary('en').operatorRequests;
  step = 'watch-inbox';
  await visit(expert, '/imbc/requests?archive=1&status=open', staffApi, 'open');
  step = 'create';
  await visit(operator, '/operator/requests?archive=1', api);
  await o.getByRole('button', { name: ot.create, exact: true }).click();
  const od = o.getByRole('dialog');
  await od.locator('input').fill(tag);
  await od.locator('textarea').fill(message);
  const [sent] = await Promise.all([
    o.waitForResponse((r) => new URL(r.url()).pathname === api && r.request().method() === 'POST'),
    od.getByRole('button', { name: ot.send, exact: true }).click(),
  ]);
  assert(sent.ok());
  const row = await sent.json();
  assert.equal(row.subject, tag);
  assert.equal(row.status, 'open');
  proof.created = true;
  step = 'staff-inbox';
  // The expert has been waiting on this page since before creation: no refresh, navigation or direct API call.
  const card = e.getByRole('listitem').filter({ has: e.getByRole('heading', { name: tag, exact: true }) });
  await card.waitFor(liveWait);
  const ownOpen = o.getByRole('listitem').filter({ has: o.getByRole('heading', { name: tag, exact: true }) });
  await ownOpen.getByRole('button', { name: ot.details, exact: true }).click();
  await od.getByText(message, { exact: true }).waitFor();
  const monitor = { document: 0, passiveDetails: 0 };
  const origin = base;
  o.on('request', (r) => {
    if (r.isNavigationRequest() && r.resourceType() === 'document') monitor.document++;
    if (
      new URL(r.url()).origin === origin &&
      new URL(r.url()).pathname === api + '/' + row.id &&
      r.method() === 'GET' &&
      r.headers()['x-imbc-passive-read'] === '1'
    )
      monitor.passiveDetails++;
  });
  await card.getByRole('button', { name: et.details, exact: true }).click();
  const ed = e.getByRole('dialog');
  await ed.getByText(message, { exact: true }).waitFor();
  proof.expertRead = true;
  step = 'answer';
  await ed.locator('textarea').fill(answer);
  const [answered] = await Promise.all([
    e.waitForResponse(
      (r) => new URL(r.url()).pathname === staffApi + '/' + row.id + '/answer' && r.request().method() === 'POST',
    ),
    ed.getByRole('button', { name: et.sendReply, exact: true }).click(),
  ]);
  assert(answered.ok());
  const closed = await answered.json();
  assert.equal(closed.id, row.id);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.reply, answer);
  proof.answered = true;
  step = 'live-answer';
  await od.getByText(answer, { exact: true }).waitFor(liveWait);
  assert.equal(monitor.document, 0);
  assert(monitor.passiveDetails > 0);
  proof.liveAnswer = true;
  await od.getByRole('button', { name: ot.close, exact: true }).click();
  step = 'operator-filter';
  await visit(operator, '/operator/requests?archive=1&status=closed', api, 'closed');
  const own = o.getByRole('listitem').filter({ has: o.getByRole('heading', { name: tag, exact: true }) });
  await own.getByText(answer, { exact: true }).waitFor();
  proof.shownClosed = true;
  const open = await visit(operator, '/operator/requests?archive=1&status=open', api, 'open');
  assert(!open.items.some((r) => r.id === row.id));
  // The open list always exposes its status filter after data renders, including when empty.
  await o.locator('#main-content [data-slot="select-trigger"]').first().waitFor();
  assert.equal(await o.getByText(tag, { exact: true }).count(), 0);
  proof.absentFromOpen = true;
  step = 'reload';
  await visit(operator, '/operator/requests?archive=1&status=closed', api, 'closed');
  await own.getByRole('button', { name: ot.details, exact: true }).click();
  await od.getByText(answer, { exact: true }).waitFor();
  assert.equal(await od.locator('textarea').count(), 0);
  await od.getByRole('button', { name: ot.close, exact: true }).click();
  proof.persisted = true;
  step = 'logout';
  await signOut(operator);
  operator = null;
  await signOut(expert);
  expert = null;
  proof.passed = true;
} catch (e) {
  proof.passed = false;
  proof.failure = { step, type: e?.code === 'ERR_ASSERTION' ? 'assertion' : e?.name || 'error' };
  process.exitCode = 1;
} finally {
  const contexts = [operator, expert].filter(Boolean).map((session) => () => session.context.close());
  if (!(await finalizeRequestRoundTrip(proof, contexts, () => browser.close(), process.env.PORTAL_RECEIPT)))
    process.exitCode = 1;
  console.log(JSON.stringify(proof));
}
