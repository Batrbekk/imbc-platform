// Two signed-in participants, one explicitly synthetic conversation. All requests go through the rendered UI.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { base, browser, signIn, signOut } from './browser.mjs';

const api = '/api/v1/inquiries';
const subject = 'QA-OP05-' + randomUUID();
const question = subject + ' operator question';
const answer = subject + ' SME reply';
let stage = 'opt-in';
const sessions = [];
const proof = { created: false, liveInbox: false, liveAnswer: false, retained: false, signedOut: 0 };
function response(page, path, method) {
  return page.waitForResponse(
    (r) => new URL(r.url()).origin === base && new URL(r.url()).pathname === path && r.request().method() === method,
  );
}
async function visit(s, path) {
  const [r] = await Promise.all([response(s.page, api, 'GET'), s.page.goto(base + path)]);
  assert.equal(r.status(), 200);
  const result = await r.json();
  assert(Array.isArray(result.items));
  await s.page
    .locator('[data-inbox-role="' + s.role + '"] [data-fa="request-kpi"][data-fv="all"] strong')
    .getByText(/\d/)
    .first()
    .waitFor();
}
function watchDocuments(page) {
  let documents = 0;
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) documents++;
  });
  return () => documents;
}
try {
  assert.equal(process.env.PORTAL_WRITE_CASE, 'synthetic-inquiry');
  stage = 'operator-login';
  const operator = await signIn('operator', 'ru');
  sessions.push(operator);
  stage = 'expert-login';
  const expert = await signIn('expert', 'en');
  sessions.push(expert);
  const o = operator.page,
    e = expert.page;
  stage = 'native-inboxes';
  await visit(expert, '/imbc/requests');
  await visit(operator, '/operator/requests');
  const expertDocuments = watchDocuments(e),
    operatorDocuments = watchDocuments(o);
  stage = 'create-thread';
  await o.locator('[data-fa="request-new"][data-fv="imbc"]').click();
  await o.locator('#final-request-subject').fill(subject);
  await o.locator('#final-request-message').fill(question);
  const [created] = await Promise.all([response(o, api, 'POST'), o.locator('#final-request-submit').click()]);
  assert(created.ok());
  const { thread } = await created.json();
  assert.match(thread.id, /^[0-9a-f-]{36}$/);
  assert.equal(thread.subject, subject);
  proof.created = true;
  stage = 'operator-receiving';
  const row = 'tr[data-fa="request-detail"][data-fv="' + thread.id + '"]';
  const original = o.getByText(question, { exact: true });
  if (new URL(o.url()).searchParams.get('inquiry') !== thread.id) await o.locator(row).click();
  await original.waitFor();
  stage = 'expert-sees-without-reload';
  await e.locator(row).click({ timeout: 75000 });
  await e.getByText(question, { exact: true }).waitFor();
  assert.equal(expertDocuments(), 0);
  proof.liveInbox = true;
  stage = 'expert-replies';
  await e.locator('textarea[name="reply"]').fill(answer);
  const [replied] = await Promise.all([
    response(e, api + '/' + thread.id + '/messages', 'POST'),
    e.locator('#expert-reply-submit').click(),
  ]);
  assert(replied.ok());
  stage = 'operator-sees-without-reload';
  await o.getByText(answer, { exact: true }).waitFor({ timeout: 75000 });
  assert.equal(operatorDocuments(), 0);
  proof.liveAnswer = true;
  stage = 'reload-restores-both-messages';
  await o.reload();
  await o.getByText(question, { exact: true }).waitFor();
  await o.getByText(answer, { exact: true }).waitFor();
  proof.retained = true;
  stage = 'sign-out';
} catch (error) {
  process.stderr.write(
    'Native inbox check failed at ' +
      stage +
      ': ' +
      (error?.code === 'ERR_ASSERTION' ? 'assertion' : error?.name || 'error') +
      '\n',
  );
  process.exitCode = 1;
} finally {
  for (const session of sessions.reverse()) {
    try {
      // Dialogs make the shell inert. Dismiss the read-only conversation before opening its account menu.
      const close = session.page.locator('[role="dialog"] [data-fa="close-panel"]').last();
      if (await close.isVisible()) await close.click();
      await signOut(session);
      proof.signedOut++;
    } catch (error) {
      process.stderr.write('Sign-out ' + session.role + ': ' + (error?.name || 'error') + '\n');
      process.exitCode = 1;
    }
  }
  await browser.close();
  process.stdout.write(JSON.stringify(proof) + '\n');
}
