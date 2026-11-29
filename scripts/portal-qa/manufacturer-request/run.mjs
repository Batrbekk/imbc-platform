// Entry point for the disposable, opt-in local two-cabinet test. Use rehearse.py.
import assert from 'node:assert/strict';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { closeSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareProfile } from './profile.mjs';
import { attest, readSQL, rehearseStageNotices, rehearseStageSubject } from './scope.mjs';

const runId = randomUUID();
const company = 'Portal QA SYNTHETIC Manufacturer ' + runId;
const email = 'qa-manufacturer-' + runId + '@cabinet-qa.local';
const password = 'Qa!2-' + randomBytes(25).toString('base64url');
const ask = 'SYNTHETIC private inquiry ' + runId;
const reply = 'SYNTHETIC private manufacturer reply ' + runId;
const operatorEmail = 'operator@operator.local', otherEmail = 'manufacturer@demo.local';
const isStaging = process.env.PORTAL_QA_SCOPE === 'isolated-staging';
const accounts = '/api/v1/admin/accounts';
const qaMailbox = 'qa-imbc-mailbox@cabinet-qa.local';
const receipt = { passed: 0, registration: 0, otp: 0, uploads: 0, sections: 0, reviewed: 0 };
const locale = 'en';
let phase = 'scope', browser, base, apiFailure, stage, administrator, owner;
let registrationStarted = false, ownedUser, stageReceiptFd;
const mark = (value) => { phase = value; };
const exactlyOne = (items) => { assert.equal(items.length, 1); return items[0]; };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function syntheticBin() {
  for (;;) {
    // Impossible registration-month prefix. Only the checksum is intended to be valid.
    const body = '9999999' + String(randomInt(10000)).padStart(4, '0');
    const mod = (offset) => [...body].reduce((sum, value, i) => sum + Number(value) * ((i + offset) % 11 + 1), 0) % 11;
    const digit = mod(0) === 10 ? mod(2) : mod(0);
    if (digit !== 10) return body + digit;
  }
}
async function waitFor(check, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const found = await check();
    if (found) return found;
    await delay(300);
  }
  throw new Error('Expected application state before deadline');
}
async function api(session, path, { method = 'GET', status = 200, ...data } = {}) {
  assert(path.startsWith('/api/'));
  if (!['GET','HEAD'].includes(method.toUpperCase())) await (await import('../browser.mjs')).assertQaWrite();
  const response = await (await import('../browser.mjs')).scopedApiRequest(session.page,base + path, {
    method, headers: { origin: base, 'cache-control': 'no-cache' },
    timeout: 12000, maxRedirects: 0, ...data,
  });
  if (response.status() !== status) {
    const body = await response.json().catch(() => null);
    apiFailure = { status: response.status() };
    if (/^[a-z_]{1,45}$/.test(body?.code ?? '')) apiFailure.code = body.code;
    if (Array.isArray(body?.errors)) apiFailure.fields = body.errors
      .map((problem) => problem.path).filter((path) => typeof path === 'string' && /^[a-zA-Z0-9_.]{1,80}$/.test(path));
    throw new Error('Unexpected response status');
  }
  return response.json();
}
const gone = (before, messages) => messages.filter((message) => !before.has(message.ID));
const ids = (messages) => new Set(messages.map((message) => message.ID));
async function fullMessage(message) {
  return (await import('../browser.mjs')).getMailMessage(message.ID);
}
function hasMailLink(message, route) {
  return (String(message.Text).match(/http:\/\/[^\s<>"']+/g) ?? []).some((value) => {
    try {
      const url = new URL(value);
      return url.origin === base && url.pathname === route && !url.username && !url.password;
    } catch { return false; }
  });
}
async function browserContext() {
  const context = await browser.newContext({ locale, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
  await context.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: base }]);
  await context.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.fallback() : route.abort());
  const page = await context.newPage();
  if (!isStaging) page.setDefaultTimeout(14000); // staging inherits the context's bounded browser budget
  return { context, page };
}
const waitResponse = (page, path, method = 'GET') => page.waitForResponse((response) => {
  const url = new URL(response.url());
  return url.origin === base && url.pathname === path && response.request().method() === method;
});
async function openInbox(session, url, endpoint) {
  const [response] = await Promise.all([waitResponse(session.page, endpoint), session.page.goto(base + url)]);
  assert.equal(response.status(), 200);
  await session.page.waitForURL(base + url);
  return response.json();
}

async function blockRegisteredAccount() {
  const { organizations } = await api(administrator, accounts);
  const named = organizations.filter((org) => org.name === company);
  if (!named.length) {
    assert(!organizations.some((org) => org.accounts.some((account) => account.email === email)));
    assert(!receipt.registration);
    return;
  }
  const org = exactlyOne(named);
  assert.equal(org.type, 'manufacturer');
  const target = exactlyOne(org.accounts);
  assert.equal(target.email, email);
  assert.equal(target.role, 'manufacturer');
  assert(id.test(target.id));
  if (ownedUser) {
    assert.equal(target.id, ownedUser.id);
    assert.equal(org.id, ownedUser.organizationId);
  }
  const { account } = await api(administrator, accounts + '/' + target.id + '/block', { method: 'POST', data: {} });
  assert.equal(account.id, target.id);
  assert.equal(account.state, 'blocked');
  receipt.blocked = 1;
  if (owner) {
    assert.equal((await (await import('../browser.mjs')).scopedApiRequest(owner.page,base + '/api/auth/me',{maxRedirects:0})).status(), 401);
    receipt.blockedSession = 401;
  }
}

try {
  process.umask(0o077);
  assert(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG);
  const localCopy = process.env.PORTAL_QA_TEST_IMBC_COPY;
  assert(isStaging ? localCopy === undefined : [undefined, '0', '1'].includes(localCopy));
  if (isStaging) {
    assert(process.env.PORTAL_RECEIPT, 'Staging requires a private receipt');
    const { attestStage } = await import('./stage-scope.mjs');
    stage = await attestStage();
    // Reserve a fresh 0600 receipt before any fixture writes, and keep the descriptor
    // open so finalizing cannot be redirected to another file.
    stageReceiptFd = openSync(process.env.PORTAL_RECEIPT, 'wx', 0o600);
    writeSync(stageReceiptFd, JSON.stringify({ started: 1, syntheticFixtureId: runId }) + '\n', 0, 'utf8');
  }
  const project = isStaging ? null : attest();
  const bin = syntheticBin();
  const identity = { email, company, bin, runId };
  if (stage) assert(await stage.checkAbsent(identity));
  else assert.equal(readSQL(project, "select (select count(*) from organizations where bin='" + bin +
    "' or name='" + company + "')+(select count(*) from user_accounts where email='" + email + "');"), '0');
  const runner = await import('../browser.mjs');
  ({ browser, base } = runner);
  if (stage) {
    stage.signal.addEventListener('abort', () => void browser.close().catch(() => {}), { once: true });
    stage.signal.throwIfAborted();
  }
  const translations = runner.dictionary(locale);
  const copy = translations.operatorRequests;
  const getMail = runner.getMail;
  assert.equal((await getMail(email)).length, 0);
  if (stage) {
    mark('stage-admin-sign-in');
    administrator = await runner.signIn('administrator', locale, { existingOnly: true });
    assert.equal((await api(administrator, '/api/auth/me')).user.email, 'admin@imbc.local');
  }

  mark('register');
  const registration = await browserContext();
  const r = registration.page;
  await r.goto(base + '/register');
  const form = r.locator('#auth-register-form');
  for (const [name, value] of Object.entries({ companyName: company, bin, email, heardAboutUs: 'SYNTHETIC QA local test' }))
    await form.locator('input[name=' + name + ']').fill(value);
  for (const name of ['acceptPlatformTerms', 'acceptPersonalData', 'acceptNda'])
    await form.locator('input[name=' + name + ']').check();
  registrationStarted = true;
  const [submitted] = await Promise.all([
    waitResponse(r, '/api/v1/registrations', 'POST'), form.locator('button[type=submit]').click(),
  ]);
  assert.equal(submitted.status(), 202);
  receipt.registration = 202;
  await registration.context.close();

  mark('set-password');
  const welcome = await waitFor(async () => {
    const messages = await getMail(email);
    assert(messages.length <= 1);
    return messages[0];
  }, stage ? 120000 : 45000);
  const { Text, From, To } = await fullMessage(welcome);
  assert.equal(From.Address, 'no-reply@imbc.local');
  assert.equal(exactlyOne(To).Address, email);
  const actionUrl = exactlyOne((Text.match(/http:\/\/[^\s<>"']+/g) ?? []).map((value) => new URL(value))
    .filter((url) => url.origin === base && url.pathname === '/kc/realms/imbc/login-actions/action-token' &&
      url.searchParams.has('key') && !url.username && !url.password));
  mark('activation-subject');
  const segments = exactlyOne(actionUrl.searchParams.getAll('key')).split('.');
  assert.equal(segments.length, 3);
  assert(segments.every((segment) => /^[A-Za-z0-9_-]+$/.test(segment)));
  const action = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8'));
  assert(id.test(action.sub));
  if (stage) assert(await stage.checkActionSubject({ ...identity, subject: action.sub }));
  else {
    rehearseStageSubject(project, identity, action.sub, 'invited');
    receipt.localSubjectPositive = 1;
    receipt.localWrongSubjectRefused = 1;
  }
  assert.equal(action.iss, base + '/kc/realms/imbc');
  assert.equal(action.typ, 'execute-actions');
  if (action.email !== undefined) assert.equal(action.email, email);
  assert(Number.isSafeInteger(action.exp) && action.exp > Date.now() / 1000);
  receipt.actionSubject = 1;
  // Claims above constrain the link to our exact synthetic account; Keycloak still verifies
  // its signature and one-time validity when the browser opens it.
  mark('set-password-form');
  const activation = await browserContext();
  await activation.page.goto(actionUrl.href);
  const change = activation.page.locator('#kc-passwd-update-form');
  const next = activation.page.locator('a.auth-submit[href*="login-actions/"]');
  await change.or(next).first().waitFor();
  if (!(await change.isVisible())) await next.first().click();
  await change.locator('input[name=password-new]').fill(password);
  await change.locator('input[name=password-confirm]').fill(password);
  const [changed] = await Promise.all([
    waitResponse(activation.page, '/kc/realms/imbc/login-actions/required-action', 'POST'),
    change.locator('button[type=submit]').click(),
  ]);
  assert([200, 302, 303].includes(changed.status()));
  receipt.password = 1;
  await activation.context.close();

  mark('sign-in');
  const options = { existingOnly: Boolean(stage) };
  const signed = await Promise.allSettled([
    // The new account needs normal onboarding on both local and staging. Restrict
    // OTP retries without imposing the already-onboarded rule used by shared accounts.
    runner.signIn('manufacturer', locale, { noOtpResend: true, qaManufacturer: { email, password } }),
    runner.signIn('expert', locale, options), administrator ?? runner.signIn('administrator', locale, options),
    runner.signIn('operator', locale, options), runner.signIn('manufacturer', locale, options),
  ]);
  if (signed[0].status === 'fulfilled') owner = signed[0].value;
  const failures = signed.flatMap((result, index) => result.status === 'rejected' ? [index + 1] : []);
  if (failures.length) receipt.loginFailures = failures;
  assert.equal(failures.length, 0);
  const [, expert, adminSession, operator, other] = signed.map((res) => res.value);
  administrator = adminSession;
  assert.equal(new Set([owner, expert, administrator, operator, other].map((session) => session.context)).size, 5);
  const [my, staff, admin, sender, foreign] = await Promise.all(
    [owner, expert, administrator, operator, other].map((session) => api(session, '/api/auth/me')),
  );
  assert.equal(my.user.email, email);
  ownedUser = my.user;
  assert.equal(owner.signInProof.otpDispatches, 1);
  assert(owner.signInProof.responsibilityAccepted);
  assert.equal(my.gates.mfa, true);
  assert.equal(my.gates.responsibility, true);
  assert.notEqual(my.gates.initialNdaRequired, true);
  receipt.manufacturerSingleOtp = 1;
  receipt.manufacturerResponsibility = 1;
  receipt.manufacturerInitialNda = Number(owner.signInProof.initialNdaAccepted);
  assert.notEqual(foreign.user.organizationId, my.user.organizationId);
  assert.equal(foreign.user.email, otherEmail);
  assert.equal(sender.user.email, operatorEmail);
  assert.equal(staff.user.email, 'expert@imbc.local');
  assert.equal(admin.user.email, 'admin@imbc.local');
  receipt.otp = 5;

  mark('own-draft');
  const info = await api(owner, '/api/v1/profiles/own');
  assert.equal(info.organizationName, company);
  assert.equal(info.bin, bin);
  assert.equal(info.status, 'draft');
  assert(id.test(info.profileId));
  assert.equal(my.manufacturerProfilePublished, false);
  if (!stage) {
    mark('used-activation-refusal');
    rehearseStageSubject(project, identity, action.sub, 'activated');
    receipt.localUsedSubjectRefused = 1;
  }
  const matrix=process.env.PORTAL_MFR_MATRIX_REVISION;
  if(matrix){
    assert(!isStaging&&/^[a-f0-9]{40}$/.test(matrix));
    const {runLocalCases}=await import('../producer-cases/local.mjs');
    await runLocalCases({runner,api,owner,expert,administrator,operator,other,info,identity,mark,receipt,project});
  }else{
  const recipients = await prepareProfile({ api, owner, expert, administrator, info, identity, receipt, mark,
    commodityCode: stage?.commodityCode });

  mark('operator-catalog');
  const card = await api(operator, '/api/v1/catalog/companies/' + info.profileId + '?locale=en');
  assert.equal(card.profileId, info.profileId);
  assert.equal(card.bin, bin);
  assert.equal(card.view, 'public');
  // With the real registry disabled, the catalogue falls back to the BIN. The request
  // uses the existing registration organisation name, not an invented registry record.
  assert.equal(card.legalName, null);
  assert.equal(card.nameRu, bin);
  receipt.operatorCard = 200;
  const operatorApi = '/api/v1/operator/manufacturer-requests';
  const ownerApi = '/api/v1/manufacturer/operator-requests';
  const sendPath = '/api/v1/profiles/' + info.profileId + '/operator-requests';
  const opPath = '/operator/requests/manufacturer?archive=1&profile=' + info.profileId;
  const producerPath = '/manufacturer/requests?archive=1';
  const list = await openInbox(operator, opPath, operatorApi);
  assert(list.capabilities.canSend);
  if (!stage) assert.equal(list.total, 0);
  assert.equal((await openInbox(owner, producerPath, ownerApi)).total, 0);
  const outsiderBefore = await openInbox(other, producerPath, ownerApi);
  if (!stage) assert.equal(outsiderBefore.total, 0);
  assert(!outsiderBefore.items.some((record) => record.freeText === ask || record.reply === reply));
  const staffRead = '/api/v1/imbc/operator-requests';
  const beforeMail = await Promise.all(recipients.map(async (mailbox) => ids(await getMail(mailbox))));
  const beforeOperator = ids(await getMail(operatorEmail));
  const oldOther = ids(await getMail(otherEmail));
  mark('notification-mailbox');
  const imbcMailbox = (stage ? stage.imbcMailbox : localCopy === '1') ? qaMailbox : null;
  if (!stage && imbcMailbox) {
    // Change the normal setting only on this disposable local test project.
    const configured = await api(administrator, '/api/v1/admin/imbc-mailbox', {
      method: 'PUT', data: { email: imbcMailbox },
    });
    assert.equal(configured.imbcMailbox, imbcMailbox);
  }
  const beforeImbc = imbcMailbox === null ? null : ids(await getMail(imbcMailbox));
  // The on-host attestation and the normal admin API must agree before an operator can send.
  assert.equal((await api(administrator, accounts)).imbcMailbox, imbcMailbox);

  mark('operator-send');
  const o = operator.page, m = owner.page;
  await button(o, copy.create).click();
  const sending = o.getByRole('dialog', { name: copy.create, exact: true });
  await sending.locator('textarea').fill(ask);
  const [created] = await Promise.all([
    waitResponse(o, sendPath, 'POST'), button(sending, copy.send).click(),
  ]);
  assert.equal(created.status(), 201);
  const sent = await created.json();
  assert(id.test(sent.id));
  assert.equal(sent.profileId, info.profileId);
  assert.equal(sent.organizationName, company);
  assert.equal(sent.senderUserId, sender.user.id);
  assert.equal(sent.freeText, ask);
  assert.equal(sent.status, 'open');
  await sending.waitFor({ state: 'hidden' });
  receipt.sent = 201;

  mark('manufacturer-inbox');
  const ownRecord = await api(owner, ownerApi + '/' + sent.id);
  assert.equal(ownRecord.record.id, sent.id);
  assert.equal(ownRecord.record.freeText, ask);
  assert(ownRecord.capabilities.canReply);
  for (const forbidden of ['senderUserId', 'senderName', 'operatorOrganizationId', 'operatorOrganizationName'])
    assert(!(forbidden in ownRecord.record));
  const auditor = await api(expert, staffRead + '/' + sent.id);
  assert.equal(auditor.record.senderUserId, sender.user.id);
  // Real passive polling: the two manufacturer tabs were opened before the operator wrote.
  const row = m.getByRole('listitem').filter({ has: m.getByText(ask, { exact: true }) });
  await row.waitFor(isStaging ? {} : { timeout: 50000 });
  await button(row, copy.details).click();
  const reading = m.getByRole('dialog', { name: copy.details, exact: true });
  await reading.getByText(ask, { exact: true }).waitFor();
  for (const value of [sender.user.email, auditor.record.operatorOrganizationName, auditor.record.senderName].filter(Boolean))
    assert(!(await reading.innerText()).includes(value));
  receipt.manufacturerRead = 1;

  mark('isolation-open');
  const deniedOpen = await api(other, ownerApi + '/' + sent.id, { status: 404 });
  assert(!JSON.stringify(deniedOpen).includes(ask));
  assert(!(await other.page.locator('main').innerText()).includes(ask));
  receipt.otherOpen = 404;

  mark('manufacturer-reply');
  const original = o.getByRole('listitem').filter({ has: o.getByText(ask, { exact: true }) });
  await button(original, copy.details).click();
  const watching = o.getByRole('dialog', { name: copy.details, exact: true });
  await watching.getByText(ask, { exact: true }).waitFor();
  await reading.locator('textarea').fill(reply);
  const [answered] = await Promise.all([
    waitResponse(m, ownerApi + '/' + sent.id + '/reply', 'POST'), button(reading, copy.sendReply).click(),
  ]);
  assert.equal(answered.status(), 200);
  const written = await answered.json();
  assert.equal(written.id, sent.id);
  assert.equal(written.reply, reply);
  assert.equal(written.status, 'closed');
  receipt.answer = 200;
  await watching.getByText(reply, { exact: true }).waitFor(isStaging ? {} : { timeout: 50000 });
  receipt.liveReply = 1;
  assert.equal((await api(operator, operatorApi + '/' + sent.id)).record.status, 'closed');
  await button(watching, copy.close).click();
  const closed = await openInbox(operator, '/operator/requests/manufacturer?archive=1&status=closed', operatorApi);
  assert.equal(exactlyOne(closed.items.filter((item) => item.id === sent.id)).reply, reply);
  await o.getByText(reply, { exact: true }).waitFor();
  receipt.reloaded = 1;

  mark('isolation-closed');
  const deniedClosed = await api(other, ownerApi + '/' + sent.id, { status: 404 });
  assert(!JSON.stringify(deniedClosed).includes(ask) && !JSON.stringify(deniedClosed).includes(reply));
  const outsiderAfter = await openInbox(other, producerPath, ownerApi);
  if (!stage) assert.equal(outsiderAfter.total, 0);
  assert(!outsiderAfter.items.some((record) => record.id === sent.id || record.freeText === ask || record.reply === reply));
  const foreignScreen = await other.page.locator('main').innerText();
  assert(!foreignScreen.includes(ask) && !foreignScreen.includes(reply));
  receipt.otherClosed = 404;

  mark('smtp');
  const mailTimeout = stage ? 120000 : 45000;
  const ownNotice = (mailbox, prior, route) => waitFor(async () => {
    for (const msg of gone(prior, await getMail(mailbox))) {
      const value = await fullMessage(msg);
      if (hasMailLink(value, route) && String(value.Text).includes(company)) return value;
    }
  }, mailTimeout);
  const [mails, replyMail, imbcMail] = await Promise.all([
    Promise.all(recipients.map((mailbox, index) => ownNotice(mailbox, beforeMail[index], '/manufacturer/requests'))),
    ownNotice(operatorEmail, beforeOperator, '/operator/requests/manufacturer'),
    beforeImbc === null ? null : ownNotice(imbcMailbox, beforeImbc, '/imbc/requests/operator'),
  ]);
  for (const body of mails) {
    const value = [body.Text, body.HTML].join(' ');
    assert(value.includes(company));
    assert(value.includes(ask));
    for (const privateIdentity of [sender.user.email, auditor.record.operatorOrganizationName, auditor.record.senderName].filter(Boolean))
      assert(!value.includes(privateIdentity));
  }
  assert(String(replyMail.Text).includes(company));
  assert(String(replyMail.Text).includes(reply));
  if (imbcMail) {
    assert(String(imbcMail.Text).includes(company));
    assert(String(imbcMail.Text).includes(ask));
  }
  for (const msg of gone(oldOther, await getMail(otherEmail))) {
    const value = await fullMessage(msg);
    assert(!String(value.Text).includes(ask) && !String(value.Text).includes(reply) && !String(value.Text).includes(company));
  }
  mark('notification-facts');
  const facts = stage ? await stage.requestNoticeCounts({
    requestId: sent.id, manufacturerEmail: email, operatorEmail, outsiderEmail: otherEmail,
  }) : rehearseStageNotices(project, identity, sent.id, imbcMailbox !== null);
  assert.deepEqual(facts, {
    manufacturerMessages: 3, operatorMessages: 1, otherManufacturerMessages: 0,
    imbcMailboxMessages: Number(imbcMailbox !== null),
  });
  Object.assign(receipt, facts);

  }
  mark('block-qa-account');
  await blockRegisteredAccount();
  mark('sign-out');
  const logout = [expert, administrator, operator, other];
  const signouts = await Promise.allSettled(logout.map(async (session) => {
    if (matrix) await session.page.goto(base + '/'); // A read-only drawer or the returned inbox can cover the shell menu.
    await runner.signOut(session);
  }));
  assert(signouts.every((s)=>s.status==='fulfilled'), 'owned participant logout failed');
  receipt.logouts = logout.length;
  receipt.passed = 1;
} catch (error) {
  receipt.failed = phase;
  const source = (error?.stack ?? '').match(/\/(?:manufacturer-request)\/([a-z]+\.mjs):(\d+):\d+/);
  const ownCheck=!isStaging&&(error?.stack??'').match(/\/producer-cases\/([a-z-]+\.mjs):(\d+):\d+/);
  if(ownCheck) {receipt.check=ownCheck[1]+':'+ownCheck[2];receipt.failureType=error?.name==='TimeoutError'?'timeout':'assertion_or_browser';}
  else if(source) receipt.check=source[1]+':'+source[2];
  if (!isStaging && error?.safeFactCheck) receipt.factCheck = error.safeFactCheck;
  if (!isStaging && error?.safeChoice) receipt.choice=error.safeChoice;
  if (apiFailure) receipt.apiFailure = apiFailure;
  process.exitCode = 1;
} finally {
  if (stage && registrationStarted && administrator && !receipt.blocked) {
    try { await blockRegisteredAccount(); } catch { receipt.cleanupFailed = 1; receipt.passed = 0; process.exitCode = 1; }
  }
  await browser?.close().catch(() => { receipt.scopeCloseFailed = 1; receipt.passed = 0; process.exitCode = 1; });
  if (stage?.close) {
    try { await stage.close(); } catch { receipt.scopeCloseFailed = 1; receipt.passed = 0; process.exitCode = 1; }
  }
}
if (process.env.PORTAL_RECEIPT && (!isStaging || stageReceiptFd !== undefined)) {
  try {
    if (isStaging) {
      try {
        writeSync(stageReceiptFd, JSON.stringify({ ...receipt, syntheticFixtureId: runId, revision: stage?.revision }, null, 2) + '\n',
          0, 'utf8');
      } finally { closeSync(stageReceiptFd); }
    } else {
      writeFileSync(process.env.PORTAL_RECEIPT, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    }
  } catch {
    receipt.fileWriteFailed = 1;
    receipt.passed = 0;
    process.exitCode = 1;
  }
}
console.log(JSON.stringify(receipt));
