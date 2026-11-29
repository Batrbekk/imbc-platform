// Two signed-in participants, one explicitly synthetic conversation. All requests go through the rendered UI.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { base, browser, signIn, signOut, assertQaWrite } from './browser.mjs';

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
  assert.equal(process.env.PORTAL_QA_SCOPE, 'local');
  await assertQaWrite();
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
  // Watch the recipient's personal list in a second tab; publishing or opening the bell alone is not a read receipt.
  const notices = process.env.PORTAL_PERSONAL_NOTICE_PROOF==='1';
  let other, noticeDocuments, arriving;
  const personal = '/api/v1/notifications';
  if(notices) {
    stage='personal-feed-before-reply';
    other=await o.context().newPage();const [initial]=await Promise.all([response(other,personal,'GET'),other.goto(base+'/notifications')]);
    assert.equal(initial.status(),200);await other.locator('[data-cabinet-result="personal-notices"]').waitFor();
    noticeDocuments=watchDocuments(other);
    arriving=other.waitForResponse(async r=>{if(new URL(r.url()).pathname!==personal||!r.ok())return false;const dto=await r.json().catch(()=>null);return dto?.items?.some(x=>x.event==='reply'&&x.destination.endsWith('inquiry='+thread.id)&&!x.read)===true},{timeout:85000});
    // A failed response is still awaited below; do not emit an unhandled rejection during the sender's action.
    arriving.catch(()=>{});
  }
  stage = 'expert-replies';
  await e.locator('textarea[name="reply"]').fill(answer);
  const [replied] = await Promise.all([
    response(e, api + '/' + thread.id + '/messages', 'POST'),
    e.locator('#expert-reply-submit').click(),
  ]);
  assert(replied.ok());
  if(notices){
    stage='receive-and-open-personal-notice';await other.bringToFront();
    const event=(await (await arriving).json()).items.find(x=>x.event==='reply'&&x.destination.endsWith('inquiry='+thread.id));
    assert.equal(event.read,false);assert.equal(noticeDocuments(),0);
    const card=other.locator('[data-notification-id="'+event.id+'"]');await card.waitFor({timeout:70000});
    const [receipt]=await Promise.all([response(other,personal+'/'+event.id+'/read','POST'),card.getByRole('button').click()]);
    assert.equal(receipt.status(),200);await other.getByText(answer,{exact:true}).waitFor();assert.equal(new URL(other.url()).searchParams.get('inquiry'),thread.id);assert.equal(noticeDocuments(),0);
    await other.close();await o.bringToFront();const bell=o.locator('#notification-bell-btn');
    // The active thread may still be modal: close it before opening the shell.
    const originalPanel=o.locator('[role="dialog"] [data-fa="close-panel"]').last();if(await originalPanel.isVisible())await originalPanel.click();
    await bell.click();const opened=o.locator('#notifications-popover');
    await opened.locator('.notification-row[data-read="true"]').filter({hasText:'Новый ответ'}).first().waitFor({timeout:70000});
    await o.keyboard.press('Escape');if(new URL(o.url()).searchParams.get('inquiry')!==thread.id)await o.locator(row).click();
    proof.personalReplyWithoutReload=true;proof.destinationVerified=true;proof.receiptObservedOnOtherTab=true;
  }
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
