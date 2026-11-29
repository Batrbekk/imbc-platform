// Runs only on the local verification stack by default. An explicit isolated staging scope is separate.
// PORTAL_WRITE_CASE=observer-invitation PORTAL_ENV_FILE=... PORTAL_CHROME=... node scripts/portal-qa/observer-invitation.mjs
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyOwnedObserverActivation } from './owned-activation.mjs';

const receipt = {};
const locale = 'en';
const demoOrg = 'Наблюдатель (демо)';
const demoObserver = 'observer@observer.local';
const stagingAlpha = {
  name: 'Portal QA SYNTHETIC Alpha',
  bin: '999999990101',
  profileId: 'bd88b183-a11c-4ec7-9dd0-000000000102',
  registration: {
    fileId: 'bd88b183-a11c-4ec7-9dd0-000000000110',
    versionId: 'bd88b183-a11c-4ec7-9dd0-000000000120',
    originalName: 'QA-synthetic-alpha-registration.pdf',
    mediaType: 'application/pdf',
    sha256: '28abc820e2ad4f19d1ead379da5eb847957ce9278e93b99b9fc7cf3cf8a0320a',
  },
};
const runId = randomUUID();
const email = 'qa-observer-' + runId + '@auth-qa.local';
const fullName = 'Portal QA SYNTHETIC Observer ' + runId;
const password = 'Qa!2-' + randomBytes(25).toString('base64url');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const accounts = '/api/v1/admin/accounts';
let admin, inviteContext, observer, accountId, orgId, phase = 'scope', browser, attempted = false, adminSignedOut = false;
const api = async (page, path, method = 'GET') => page.evaluate(async ({ path, method }) => {
  const r = await fetch(path, { method, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
  return { status: r.status, data: await r.json().catch(() => null) };
}, { path, method });
const verifiedDocument = async (page, path, fixture, reference) => {
  assert(reference?.fileId === fixture.fileId && reference.versionId === fixture.versionId && reference.versionNumber === 1 &&
    reference.originalName === fixture.originalName && reference.mediaType === fixture.mediaType &&
    reference.canDownload === true && reference.contentAvailable === true);
  const link = page.locator('a[data-fa="profile-document-download"][href="' + path + '"]').first();
  await link.waitFor();
  const head = await page.evaluate(async path => {
    const r = await fetch(path, { method: 'HEAD', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) });
    return { status: r.status, mediaType: r.headers.get('content-type') };
  }, path);
  receipt.observerDocumentStatus = head.status;
  assert.equal(head.status, 200);
  assert.equal(head.mediaType, fixture.mediaType);
  const [d] = await Promise.all([page.waitForEvent('download'), link.click()]);
  try {
    assert(d.url() === new URL(path, page.url()).href && d.suggestedFilename() === fixture.originalName);
    assert.equal(await d.failure(), null);
    const stream = await d.createReadStream();
    assert(stream);
    let byteSize = 0;
    const digest = createHash('sha256');
    for await (const chunk of stream) {
      byteSize += chunk.length;
      assert(byteSize <= 2048, 'Expected the small synthetic registration document');
      digest.update(chunk);
    }
    assert(byteSize > 0 && byteSize === reference.byteSize && digest.digest('hex') === fixture.sha256);
    receipt.observerDocumentVerified = true;
  } finally {
    await d.delete();
  }
};
const checkPort = (service, port, protocol) => {
  const project = 'imbc-portal-verification';
  const name = project + '-' + service + '-1';
  const opts = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 6000 };
  const [row] = JSON.parse(execFileSync('docker', ['inspect', name], opts));
  const labels = row.Config.Labels;
  assert.equal(labels['com.docker.compose.project'], project);
  assert.equal(labels['com.docker.compose.service'], service);
  assert(row.State.Running);
  assert.deepEqual(row.NetworkSettings.Ports[protocol], [{ HostIp: '127.0.0.1', HostPort: String(port) }]);
};
const ownedRow = async () => {
  const rows = await api(admin.page, accounts);
  assert.equal(rows.status, 200);
  const matches = rows.data.organizations.flatMap(org =>
    org.accounts.filter(account => account.email === email).map(account => ({ account, org })));
  assert(matches.length <= 1, 'More than one matching QA account');
  if (!matches.length) return null;
  const [{ account, org }] = matches;
  assert.equal(org.id, orgId);
  assert.equal(org.type, 'observer');
  assert.equal(org.name, demoOrg);
  assert.equal(account.role, 'observer');
  assert.equal(account.fullName, fullName);
  assert(uuid.test(account.id));
  if (accountId) assert.equal(account.id, accountId);
  return account;
};
const waitFor = async (get, timeoutMs = 45000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const seen = await get();
    if (seen) return seen;
    await delay(400);
  }
  throw new Error('Expected verified state before deadline');
};
try {
  process.umask(0o077);
  assert(!process.env.DEBUG && !process.env.PWDEBUG, 'Debug output may contain email link or OTP');
  assert.equal(process.env.PORTAL_WRITE_CASE, 'observer-invitation', 'An explicit synthetic write case is required');
  assert(!process.env.PORTAL_RESUME_RECEIPT, 'Each check requires a new synthetic observer');
  assert(['local', 'isolated-staging'].includes(process.env.PORTAL_QA_SCOPE ?? 'local'));
  const isStaging = process.env.PORTAL_QA_SCOPE === 'isolated-staging';
  const fixtureName = isStaging ? stagingAlpha.name : 'Portal QA synthetic North';
  // Bind the staging assertion to fixture identity even when name mapping changes separately.
  const searchTerm = isStaging ? stagingAlpha.bin : fixtureName;
  const searchPath = '/api/v1/catalog/search?' + new URLSearchParams({ locale: 'en', q: searchTerm, limit: '5' });
  const documentPath = '/api/v1/files/' + stagingAlpha.registration.fileId + '/content?version=1';
  const wantApp = isStaging ? 'http://127.0.0.1:18080' : 'http://localhost:8786';
  const wantMail = isStaging ? 'http://127.0.0.1:18025/dev-mail' : 'http://localhost:8787';
  assert.equal(process.env.PORTAL_BASE ?? wantApp, wantApp);
  assert.equal((process.env.PORTAL_MAIL ?? wantMail).replace(/\/$/, ''), wantMail);
  process.env.PORTAL_BASE = wantApp;
  process.env.PORTAL_MAIL = wantMail;
  const env = lstatSync(process.env.PORTAL_ENV_FILE);
  assert(env.isFile() && !(env.mode & 0o077), 'The private demo env file is required');
  if (!isStaging) {
    const opts = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 6000 };
    const [context] = JSON.parse(execFileSync('docker', ['context', 'inspect'], opts));
    assert((process.env.DOCKER_HOST ?? context.Endpoints.docker.Host).startsWith('unix://'));
    checkPort('nginx', 8786, '80/tcp');
    checkPort('mailpit', 8787, '8025/tcp');
  } else {
    assert.equal(process.env.PORTAL_STAGE_PROJECT, 'imbc-staging-e8f1692');
    const rev = process.env.PORTAL_STAGE_REVISION;
    assert(/^[a-f0-9]{40}$/.test(rev ?? '') && !rev.startsWith('7db4d11'), 'An updated isolated release revision is required');
    const proof = process.env.PORTAL_STAGE_RELEASE_PROOF;
    assert(proof && lstatSync(proof).isFile() && !(lstatSync(proof).mode & 0o077), 'A private staging release receipt is required');
    const release = JSON.parse(readFileSync(proof, 'utf8'));
    assert(release.target === 'imbc-staging-e8f1692' && release.revision === rev && release.status === 'ok'
      && release.serviceClientRead === true && release.publicComposeUnchanged === true && release.k3sUnchanged === true,
    'Receipt must attest the active isolated release, Admin API readiness and unchanged public service');
    receipt.stagingRevision = rev;
  }
  const { base, browser: running, dictionary, getMail, signIn } = await import('./browser.mjs');
  browser = running;
  assert.equal(base, wantApp);
  phase = 'admin sign-in';
  admin = await signIn('administrator', locale, { existingOnly: true });
  const copy = dictionary(locale).adminAccounts;
  const listed = await api(admin.page, accounts);
  assert.equal(listed.status, 200);
  const candidates = listed.data.organizations.filter(org =>
    org.name === demoOrg && org.type === 'observer' && org.accounts.some(a => a.email === demoObserver && a.role === 'observer'));
  assert.equal(candidates.length, 1, 'Exact seeded observer organisation is required');
  assert(uuid.test(candidates[0].id));
  orgId = candidates[0].id;
  assert.equal(await ownedRow(), null);
  assert.equal((await getMail(email)).length, 0);
  receipt.demoOrganization = true;
  // After login, only the exact synthetic invite/block and explicit logout may change state.
  await admin.page.route('**/api/**', route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (url.origin !== base) return route.abort();
    if (['GET', 'HEAD'].includes(method) || (method === 'POST' && url.pathname === '/api/auth/logout'))
      return route.continue();
    if (method === 'POST' && url.pathname === accounts) {
      let body;
      try { body = req.postDataJSON(); } catch { return route.abort(); }
      if (body?.email === email && body?.fullName === fullName && body?.organizationId === orgId && body?.role === 'observer')
        return route.continue();
    }
    if (method === 'POST' && accountId && url.pathname === accounts + '/' + accountId + '/block') return route.continue();
    return route.abort();
  });
  phase = 'admin invitation';
  await admin.page.getByRole('button', { name: copy.inviteUser, exact: true }).first().click();
  const invite = admin.page.getByRole('dialog');
  await invite.getByRole('textbox', { name: copy.email, exact: true }).fill(email);
  await invite.getByRole('textbox', { name: copy.name, exact: true }).fill(fullName);
  await invite.getByRole('combobox', { name: copy.organization, exact: true }).click();
  await admin.page.getByRole('option', { name: demoOrg, exact: true }).click();
  const inviteResponse = admin.page.waitForResponse(r => new URL(r.url()).pathname === accounts && r.request().method() === 'POST');
  attempted = true;
  await invite.getByRole('button', { name: copy.invite, exact: true }).click();
  const sent = await inviteResponse;
  receipt.inviteStatus = sent.status();
  const answer = await sent.json().catch(() => null);
  if (sent.status() !== 201 && typeof answer?.code === 'string' && /^[a-z_]{3,60}$/.test(answer.code))
    receipt.inviteProblem = answer.code;
  assert.equal(sent.status(), 201);
  const invitation = answer.account;
  assert.equal(invitation.email, email);
  assert.equal(invitation.state, 'invited');
  assert.equal(invitation.role, 'observer');
  assert(uuid.test(invitation.id));
  accountId = invitation.id;
  assert.equal((await ownedRow())?.state, 'invited');
  receipt.invited = true;

  phase = 'owned password email';
  const message = await waitFor(async () => {
    const messages = await getMail(email);
    assert(messages.length <= 1);
    return messages[0];
  }, isStaging ? 120000 : 45000);
  const mail = new URL(wantMail);
  mail.pathname = mail.pathname.replace(/\/$/, '') + '/api/v1/message/' + encodeURIComponent(message.ID);
  const delivered = await fetch(mail, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  assert.equal(delivered.status, 200);
  const { Text: text, To: recipients } = await delivered.json();
  assert(recipients?.length === 1 && recipients[0]?.Address === email);
  assert(typeof text === 'string');
  const actions = (text.match(/http:\/\/[^\s<>"']+/g) ?? []).map(value => new URL(value))
    .filter(url => url.origin === base && url.pathname === '/kc/realms/imbc/login-actions/action-token' &&
      url.searchParams.has('key') && !url.username && !url.password);
  assert.equal(actions.length, 1, 'Expected one exact loopback Keycloak action link for the new user');
  receipt.mailpit = true;
  phase = 'exact activation subject';
  verifyOwnedObserverActivation(actions[0], { base, revision: receipt.stagingRevision, accountId, organizationId: orgId, email });
  receipt.actionSubjectVerified = true;
  phase = 'password setup';
  inviteContext = await browser.newContext({ locale, serviceWorkers: 'block' });
  await inviteContext.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const activation = await inviteContext.newPage();
  await activation.goto(actions[0].href);
  const form = activation.locator('#kc-passwd-update-form');
  const next = activation.locator('a.auth-submit[href*="login-actions/"]');
  // The first branded info screen may ask before proceeding to the password action.
  await form.or(next).first().waitFor();
  if (!(await form.isVisible())) await next.first().click();
  await form.locator('input[name=password-new]').fill(password);
  await form.locator('input[name=password-confirm]').fill(password);
  const updated = activation.waitForResponse(r =>
    new URL(r.url()).pathname === '/kc/realms/imbc/login-actions/required-action' && r.request().method() === 'POST');
  await form.locator('button[type=submit]').click();
  assert([200, 302, 303].includes((await updated).status()));
  await inviteContext.close();
  inviteContext = null;
  receipt.passwordSetup = true;

  phase = 'observer OIDC sign-in';
  observer = await signIn('observer', locale, { qaObserver: { email, password } });
  const me = await api(observer.page, '/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.user.id, accountId);
  assert.equal(me.data.user.role, 'observer');
  assert.equal(me.data.gates.mfa, true);
  assert.equal((await ownedRow())?.state, 'active');
  receipt.activeOidcOtp = true;

  phase = 'restricted catalogue';
  if (isStaging) await observer.page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    const selectedCompany = '/api/v1/catalog/companies/' + stagingAlpha.profileId;
    const allowed = url.origin === base && ['GET', 'HEAD'].includes(request.method()) &&
      (!url.pathname.startsWith('/api/v1/catalog/companies/') || url.pathname === selectedCompany) &&
      (!url.pathname.startsWith('/api/v1/files/') || url.pathname + url.search === documentPath);
    return allowed ? route.continue() : route.abort();
  });
  await observer.page.goto(base + '/catalog?' + new URLSearchParams({ q: searchTerm }));
  await observer.page.locator('#main-content h1').first().waitFor();
  const catalogue = await api(observer.page, searchPath);
  receipt.catalogStatus = catalogue.status;
  assert.equal(catalogue.status, 200);
  assert.equal(catalogue.data.view, 'public');
  const exact = catalogue.data.items.filter(row => isStaging
    ? row.bin === stagingAlpha.bin && row.profileId === stagingAlpha.profileId
    : [row.nameRu, row.nameEn].includes(fixtureName));
  assert.equal(exact.length, 1, 'An exact published synthetic catalog row is required');
  const { profileId } = exact[0];
  assert(uuid.test(profileId));
  const company = await api(observer.page, '/api/v1/catalog/companies/' + profileId);
  receipt.companyStatus = company.status;
  assert.equal(company.status, 200);
  assert.equal(company.data.view, 'public');
  assert.equal(company.data.profileId, profileId);
  assert.equal(company.data.bin, exact[0].bin);
  if (isStaging) receipt.exactSyntheticProfileMatched = true;
  assert.equal(Object.hasOwn(company.data, 'focalPoint'), false);
  assert.equal(Object.hasOwn(company.data, 'tier3Products'), false);
  receipt.forbiddenStatuses = [(await api(observer.page, accounts)).status, (await api(observer.page, '/api/v1/lps/operator/projects')).status];
  assert.deepEqual(receipt.forbiddenStatuses, [403, 403]);
  await observer.page.locator('#main-content a[href="/companies/' + profileId + '"]').first().click();
  await observer.page.waitForURL(u => u.origin === base && u.pathname === '/companies/' + profileId);
  const shownName = isStaging && company.data.nameEn === stagingAlpha.bin ? stagingAlpha.bin : fixtureName;
  await observer.page.getByRole('heading', { name: shownName, exact: true }).first().waitFor();
  if (isStaging) {
    phase = 'scoped synthetic registration document';
    const reference = company.data.verifiedSections.documents.documents.find(row => row.file?.fileId === stagingAlpha.registration.fileId)?.file;
    await verifiedDocument(observer.page, documentPath, stagingAlpha.registration, reference);
    const anonymous = await fetch(base + documentPath, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(8000) });
    receipt.anonymousDocumentStatus = anonymous.status;
    assert.equal(anonymous.status, 401);
  }
  await observer.page.goBack();
  await observer.page.waitForURL(u => u.origin === base && u.pathname === '/catalog');
  receipt.catalogRedacted = true;

  phase = 'admin blocks the owned account';
  await admin.page.reload();
  const row = admin.page.locator('[data-account="' + email + '"]');
  await row.getByRole('button', { name: copy.actions.replace('{email}', email), exact: true }).click();
  await admin.page.getByRole('menuitem', { name: copy.block, exact: true }).click();
  const blockResponse = admin.page.waitForResponse(r =>
    new URL(r.url()).pathname === accounts + '/' + accountId + '/block' && r.request().method() === 'POST');
  await admin.page.getByRole('alertdialog').getByRole('button', { name: copy.block, exact: true }).click();
  const blocked = await blockResponse;
  receipt.blockStatus = blocked.status();
  assert.equal(blocked.status(), 200);
  assert.equal((await blocked.json()).account.state, 'blocked');
  assert.equal((await ownedRow())?.state, 'blocked');
  receipt.blocked = true;
  receipt.retainedQaAccountBlocked = true;

  phase = 'same observer session denied';
  assert.equal(new URL(observer.page.url()).pathname, '/catalog');
  const checks = [api(observer.page, '/api/auth/me'), api(observer.page, searchPath)];
  if (isStaging) checks.push(api(observer.page, documentPath, 'HEAD'));
  const revoked = await Promise.all(checks);
  receipt.revokedStatuses = revoked.slice(0, 2).map(result => result.status);
  assert.deepEqual(receipt.revokedStatuses, [401, 401]);
  if (isStaging) {
    receipt.revokedDocumentStatus = revoked[2].status;
    assert.equal(receipt.revokedDocumentStatus, 401);
  }
  await observer.page.reload();
  await observer.page.waitForURL(u => u.origin === base && u.pathname === '/login');
  receipt.loginRedirect = true;
  receipt.passed = true;
  // This demo login is only a fixture resource; keep its logout separate from the observer outcome.
  try {
    const logout = await api(admin.page, '/api/auth/logout', 'POST');
    receipt.adminLogoutStatus = logout.status;
    adminSignedOut = logout.status === 200 && (await api(admin.page, '/api/auth/me')).status === 401;
  } catch {
    adminSignedOut = false;
  }
  receipt.adminLogoutVerified = adminSignedOut;
} catch (error) {
  receipt.failedPhase = phase;
  const boundary = error?.stack?.match(/\/(observer-invitation|owned-activation|browser)\.mjs:(\d+):\d+/);
  if (boundary) receipt.check = boundary[1] + ':' + boundary[2];
  process.exitCode = 1;
} finally {
  if (attempted && !receipt.retainedQaAccountBlocked && !adminSignedOut) {
    try {
      const account = await ownedRow();
      if (account && account.state !== 'blocked') {
        accountId = account.id;
        const result = await api(admin.page, accounts + '/' + account.id + '/block', 'POST');
        assert.equal(result.status, 200);
      }
      const after = await ownedRow();
      if (after) receipt.retainedQaAccountBlocked = after.state === 'blocked';
      else receipt.fixtureNotCreated = true;
    } catch {
      receipt.cleanupUnverified = true;
      process.exitCode = 1;
    }
  }
  if (receipt.passed) receipt.retainedQaAccountBlocked = true;
  if (receipt.retainedQaAccountBlocked) receipt.syntheticFixtureId = runId;
  await observer?.context.close().catch(() => {});
  await inviteContext?.close().catch(() => {});
  await admin?.context.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (process.env.PORTAL_RECEIPT) writeFileSync(process.env.PORTAL_RECEIPT, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify(receipt));
}
