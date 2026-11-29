import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ownedActionSubject } from './owned-activation.mjs';

const base = 'http://localhost:8786';
const issuer = base + '/kc/realms/imbc';
const email = 'qa-observer-e6000000-0000-1000-8000-000000000000@auth-qa.local';
const subject = 'ae000000-0000-1000-8000-000000000000';
const now = 1_801_000_000;
const options = { base, email, role: 'observer', now };
const payload = {
  iss: issuer, aud: issuer, azp: 'imbc-bff', typ: 'execute-actions', sub: subject, eml: email,
  reduri: base + '/api/auth/login', iat: now - 1, exp: now + 300, rqac: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'],
};

// Structural fixtures only, deliberately not valid Keycloak signatures.
function url(change = {}, header = {}) {
  const target = new URL(issuer + '/login-actions/action-token');
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  target.searchParams.set('key', encode({ alg: 'HS512', kid: 'qa-not-a-real-key', typ: 'JWT', ...header }) +
    '.' + encode({ ...payload, ...change }) + '.dummy');
  return target;
}

test('accepts the expected case only before the independent subject check and Keycloak signature validation', () => {
  assert.equal(ownedActionSubject(url(), options), subject);
});

test('rejects a link issued for another account even when the rest of the invitation looks valid', () => {
  for (const change of [
    { eml: email.replace('e600', 'b500') }, { eml: undefined, email }, { sub: 'not-a-subject' },
    { iss: issuer + '-other' }, { aud: [issuer] }, { azp: 'another-client' },
  ]) assert.throws(() => ownedActionSubject(url(change), options));
});

test('rejects unexpected login actions and invalid time or redirect', () => {
  for (const change of [
    { rqac: ['VERIFY_EMAIL'] }, { rqac: ['UPDATE_PASSWORD', 'CONFIGURE_TOTP'] },
    { exp: now - 1 }, { iat: now + 120 }, { exp: now + 300000 }, { reduri: base + '/account' },
  ]) assert.throws(() => ownedActionSubject(url(change), options));
});

test('rejects an alternate route, duplicate keys and non-Keycloak signature form', () => {
  const duplicate = url();
  duplicate.searchParams.append('key', duplicate.searchParams.get('key'));
  assert.throws(() => ownedActionSubject(duplicate, options));
  const route = url();
  route.pathname += '/other';
  assert.throws(() => ownedActionSubject(route, options));
  assert.throws(() => ownedActionSubject(url({}, { alg: 'none' }), options));
  assert.throws(() => ownedActionSubject(url(), { ...options, role: 'manufacturer' }));
});
