import { createHash } from 'node:crypto';
import {
  USER_COUNT,
  OPERATOR_COUNT,
  UUID,
  loopbackOrigin,
  markerMatches,
  meMatches,
  validateFixture,
} from '../contract.mjs';

export const BUILD = 'e8f16925196e149220a3f7dca6e7421767c68ff6';
export const HOUR = 3_600_000,
  MINUTE = 60_000,
  DAY = 24 * HOUR;
export const hash = (data) => createHash('sha256').update(data).digest('hex');
export class Refusal extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
export function need(v, code) {
  if (!v) throw new Refusal(code);
}
export const keys = (v, names) =>
  v !== null &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.keys(v).length === names.length &&
  names.every((k) => Object.hasOwn(v, k));
const d64 = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const token = (x) => typeof x === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(x);
const positive = (x) => Number.isSafeInteger(x) && x > 0;
const guardOrigin = (x) => {
  try {
    return loopbackOrigin(x);
  } catch {
    throw new Refusal('target-must-be-literal-loopback');
  }
};
export function context(intent, plan, accounts, conditionsBytes) {
  need(
    keys(intent, [
      'purpose',
      'cohort',
      'buildSha',
      'configSha256',
      'planSha256',
      'rosterSha256',
      'target',
      'mailpit',
      'browserSha256',
      'noExternalMail',
      'isolatedEgress',
      'dedicatedTenant',
      'approvedWindowUntilUnixMs',
    ]) &&
      intent.purpose === 'imbc-nfr07-bff-disposable-v1' &&
      intent.buildSha === BUILD &&
      /^[0-9a-f]{12}$/.test(intent.cohort) &&
      d64(intent.browserSha256) &&
      d64(intent.planSha256) &&
      d64(intent.rosterSha256) &&
      positive(intent.approvedWindowUntilUnixMs),
    'bad-disposable-intent',
  );
  guardOrigin(intent.target);
  guardOrigin(intent.mailpit);
  need(
    intent.target !== intent.mailpit &&
      intent.noExternalMail === true &&
      intent.isolatedEgress === true &&
      intent.dedicatedTenant === true &&
      hash(conditionsBytes) === intent.configSha256,
    'incorrect-context',
  );
  need(
    keys(plan, ['cohort', 'buildSha', 'configSha256', 'profiles', 'accounts']) &&
      plan.cohort === intent.cohort &&
      plan.buildSha === BUILD &&
      plan.configSha256 === intent.configSha256 &&
      Array.isArray(plan.profiles) &&
      plan.profiles.length === 2000 &&
      Array.isArray(plan.accounts) &&
      plan.accounts.length === USER_COUNT,
    'bad-plan',
  );
  need(Array.isArray(accounts) && accounts.length === USER_COUNT, 'bad-roster');
  const ids = new Set(),
    orgs = new Set(),
    profiles = new Set(),
    bins = new Set();
  for (let j = 0; j < plan.profiles.length; j++) {
    const p = plan.profiles[j];
    need(
      keys(p, ['legalName', 'syntheticBin']) &&
        p.legalName === 'NFR07' + intent.cohort + ' ' + String(j + 1).padStart(4, '0') &&
        /^2999\d{8}$/.test(p.syntheticBin) &&
        !bins.has(p.syntheticBin),
      'bad-profile-plan',
    );
    bins.add(p.syntheticBin);
  }
  for (let i = 0; i < USER_COUNT; i++) {
    const maker = i >= OPERATOR_COUNT,
      role = maker ? 'manufacturer' : 'operator',
      a = accounts[i],
      b = plan.accounts[i];
    const email = role + '-' + String(i + 1).padStart(3, '0') + '@nfr07-' + intent.cohort + '.local';
    need(
      keys(b, maker ? ['email', 'role', 'ownsSyntheticBin'] : ['email', 'role']) &&
        b.email === email &&
        b.role === role &&
        keys(
          a,
          maker
            ? ['accountId', 'organizationId', 'email', 'role', 'password', 'profileId']
            : ['accountId', 'organizationId', 'email', 'role', 'password'],
        ),
      'bad-account-plan',
    );
    need(
      a.email === email &&
        a.role === role &&
        UUID.test(a.accountId) &&
        UUID.test(a.organizationId) &&
        !ids.has(a.accountId) &&
        typeof a.password === 'string' &&
        a.password.length >= 1 &&
        a.password.length <= 1024,
      'bad-account',
    );
    ids.add(a.accountId);
    if (maker) {
      need(
        b.ownsSyntheticBin === plan.profiles[i - OPERATOR_COUNT].syntheticBin &&
          UUID.test(a.profileId) &&
          !profiles.has(a.profileId) &&
          !orgs.has(a.organizationId),
        'bad-owner',
      );
      orgs.add(a.organizationId);
      profiles.add(a.profileId);
    }
  }
  const cookieName = (intent.target.startsWith('https:') ? '__Host-' : '') + 'imbc-session';
  return {
    intent,
    plan,
    accounts,
    cookieName,
    deviceName: cookieName.replace(/session$/, 'device'),
    binding: hash(
      JSON.stringify([
        intent.cohort,
        BUILD,
        intent.configSha256,
        intent.planSha256,
        intent.rosterSha256,
        intent.target,
        intent.mailpit,
        intent.browserSha256,
        intent.approvedWindowUntilUnixMs,
      ]),
    ),
  };
}
export function checkMarkers(c, app, mail) {
  need(
    markerMatches(app, c.intent) &&
      keys(mail, ['kind', 'cohort', 'buildSha', 'configSha256', 'target', 'noRelay']) &&
      mail.kind === 'imbc-nfr07-mailpit-disposable' &&
      mail.cohort === c.intent.cohort &&
      mail.buildSha === BUILD &&
      mail.configSha256 === c.intent.configSha256 &&
      mail.target === c.intent.mailpit &&
      mail.noRelay === true,
    'dedicated-edge-markers-required',
  );
}
export function checkActor(c, i, me, own) {
  const a = c.accounts[i];
  need(
    meMatches(me, a) &&
      [undefined, false].includes(me.gates.initialNdaRequired) &&
      me.user.organizationType === a.role &&
      me.otpDelivery === 'email' &&
      me.homePath === (a.role === 'operator' ? '/dashboard' : '/profile'),
    'actor-or-active-gates-mismatch',
  );
  if (a.role === 'manufacturer')
    need(
      own?.profileId === a.profileId &&
        own.bin === c.plan.accounts[i].ownsSyntheticBin &&
        own.organizationName === c.plan.profiles[i - OPERATOR_COUNT].legalName &&
        own.status === 'verified' &&
        own.hasPendingChanges === false,
      'editable-published-owner-required',
    );
}
export function cookie(c, row, name, now) {
  const u = new URL(c.intent.target),
    isDevice = name === c.deviceName;
  const max = isDevice ? 30 * DAY : 12 * HOUR,
    min = isDevice ? 20 * MINUTE : 11 * HOUR;
  need(
    row &&
      row.name === name &&
      token(row.value) &&
      row.domain === u.hostname &&
      row.path === '/' &&
      row.httpOnly === true &&
      row.secure === (u.protocol === 'https:') &&
      row.sameSite === 'Lax' &&
      Number.isFinite(row.expires) &&
      row.expires * 1000 >= now + min &&
      row.expires * 1000 <= now + max + 2 * MINUTE,
    'cookie-scope-or-expiry',
  );
  return Object.fromEntries(
    ['name', 'value', 'domain', 'path', 'httpOnly', 'secure', 'sameSite', 'expires'].map((k) => [k, row[k]]),
  );
}
export const blank = (c) => ({
  version: 1,
  binding: c.binding,
  state: 'enrolling',
  pending: null,
  devices: [],
  otpIntents: [],
  lastClock: 0,
});
function ledger(c, s, now) {
  need(
    keys(s, ['version', 'binding', 'state', 'pending', 'devices', 'otpIntents', 'lastClock']) &&
      s.version === 1 &&
      s.binding === c.binding &&
      ['enrolling', 'enrolled', 'collecting', 'sealed'].includes(s.state) &&
      s.pending === null &&
      Array.isArray(s.devices) &&
      s.devices.length <= USER_COUNT &&
      Array.isArray(s.otpIntents) &&
      s.otpIntents.length === s.devices.length &&
      Number.isSafeInteger(s.lastClock) &&
      s.lastClock <= now,
    'prior-attempt-unresolved-or-wrong-context',
  );
  const seen = new Set();
  s.devices.forEach((x, i) => {
    need(
      keys(x, ['accountId', 'cookie']) &&
        x.accountId === c.accounts[i].accountId &&
        !seen.has(x.cookie?.value) &&
        positive(s.otpIntents[i]) &&
        s.otpIntents[i] <= now &&
        (i === 0 || s.otpIntents[i] >= s.otpIntents[i - 1]),
      'device-state-invalid',
    );
    seen.add(cookie(c, x.cookie, c.deviceName, now).value);
  });
  need(s.state !== 'enrolling' || s.devices.length < USER_COUNT, 'device-state-invalid');
  need(s.state === 'enrolling' || s.devices.length === USER_COUNT, 'device-state-invalid');
}
function within(c, now) {
  need(positive(now) && now < c.intent.approvedWindowUntilUnixMs, 'approved-window-ended');
}
export async function prepare({ phase, c, s, driver, save, publish, now = Date.now }) {
  let last = s.lastClock;
  const clock = () => {
    const t = now();
    within(c, t);
    need(t >= last, 'clock-moved-backwards');
    last = t;
    return t;
  };
  ledger(c, s, clock());
  need(
    phase === 'enroll' ? s.state === 'enrolling' : phase === 'collect' && s.state === 'enrolled',
    'wrong-phase-or-already-used',
  );
  const store = async () => {
    s.lastClock = clock();
    await save(s);
  };
  const verifyMarker = async () => {
    const [app, mail] = await driver.markers();
    checkMarkers(c, app, mail);
  };
  const pause = (i, t) =>
    s.otpIntents.filter((x) => x > t - HOUR).length >= 100
      ? { status: 'wait-for-otp-window', enrolled: i, resumeAfterUnixMs: s.otpIntents[i - 100] + HOUR + 1000 }
      : null;
  if (phase === 'enroll') {
    const waiting = pause(s.devices.length, clock());
    if (waiting) return waiting;
  }
  await verifyMarker();
  if (phase === 'enroll') {
    for (let i = s.devices.length; i < USER_COUNT; i++) {
      const t = clock();
      // At most 100 requests in ANY rolling hour. Product also enforces 120/IP/fixed UTC hour and 60/user/hour.
      // Count before dispatch; never retry a possibly delivered OTP.
      const waiting = pause(i, t);
      if (waiting) return waiting;
      await verifyMarker();
      s.pending = { phase: 'enroll', index: i };
      s.otpIntents.push(clock());
      await store();
      const r = await driver.enroll(i);
      checkActor(c, i, r.me, r.own);
      need(
        [r.oidcPkce, r.branded, r.callback, r.sent, r.verified, r.logout401].every((x) => x === true) &&
          r.afterLogoutDevice === r.device.value,
        'otp-or-logout-not-proven',
      );
      const d = cookie(c, r.device, c.deviceName, clock());
      need(!s.devices.some((v) => v.cookie.value === d.value), 'duplicate-device');
      s.devices.push({ accountId: c.accounts[i].accountId, cookie: d });
      s.pending = null;
      if (i + 1 === USER_COUNT) s.state = 'enrolled';
      await store();
    }
    return { status: 'enrolled', enrolled: USER_COUNT };
  }
  // A crashed capture is not resumed or silently reissued: server sessions may still exist.
  s.state = 'collecting';
  s.pending = { phase: 'collect' };
  await store();
  const began = clock(),
    rows = [],
    seen = new Set();
  for (let i = 0; i < USER_COUNT; i++) {
    need(clock() - began < 15 * MINUTE, 'cohort-capture-too-old');
    await verifyMarker();
    const r = await driver.collect(i, s.devices[i].cookie);
    checkActor(c, i, r.me, r.own);
    need(
      [r.onlyExpectedDevice, r.oidcPkce, r.branded, r.callback, r.noOtp, r.anonymousBefore].every((x) => x === true),
      'fresh-remembered-login-not-proven',
    );
    const v = cookie(c, r.session, c.cookieName, clock()).value;
    need(!seen.has(v), 'duplicate-session');
    seen.add(v);
    const { accountId, organizationId, email, role } = c.accounts[i];
    rows.push({ accountId, organizationId, email, role, session: v });
  }
  await verifyMarker();
  const verifiedFrom = clock();
  const fresh = () => {
    const at = clock();
    need(at - verifiedFrom <= 2 * MINUTE && at - began <= 15 * MINUTE, 'freshness-window-elapsed');
    return at;
  };
  for (let i = 0; i < USER_COUNT; i++) {
    fresh();
    const f = await driver.recheck(i, rows[i].session);
    checkActor(c, i, f.me, f.own);
  }
  await driver.close();
  const verifiedTo = fresh();
  const val = validateFixture({
    schemaVersion: 2,
    purpose: 'imbc-nfr07-disposable',
    target: c.intent.target,
    cohort: c.intent.cohort,
    buildSha: BUILD,
    configSha256: c.intent.configSha256,
    cookieName: c.cookieName,
    sessions: rows,
  });
  // Flush the irreversible publication intent and drop persisted device tokens before the create-only link.
  s.pending = { phase: 'publish' };
  s.state = 'publication-intent';
  s.devices = [];
  s.otpIntents = [];
  await store();
  fresh();
  await publish(val);
  return {
    status: 'sealed',
    users: USER_COUNT,
    operators: OPERATOR_COUNT,
    manufacturers: USER_COUNT - OPERATOR_COUNT,
    verifiedFromUnixMs: verifiedFrom,
    verifiedToUnixMs: verifiedTo,
  };
}
