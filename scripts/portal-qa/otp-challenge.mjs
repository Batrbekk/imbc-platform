import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';

const roles = new Set(['administrator', 'director', 'expert', 'manufacturer', 'observer', 'operator']);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function parseRoster(rows) {
  assert(Array.isArray(rows) && rows.length === roles.size, 'Expected six nominated QA identities');
  const byEmail = new Map();
  for (const row of rows) {
    assert(roles.has(row.role) && uuid.test(row.id) && /^[a-z0-9._+-]+@[a-z0-9.-]+\.local$/.test(row.email),
      'Invalid synthetic QA identity');
    byEmail.set(row.email, {id: row.id, role: row.role, email: row.email});
  }
  assert([byEmail.size, new Set(rows.map(x=>x.id)).size, new Set(rows.map(x=>x.role)).size].every(n=>n===roles.size),
    'Duplicate QA identity, role or address');
  return byEmail;
}
export function readFixedRoster(path) {
  if (!path) return new Map();
  const s = lstatSync(path);
  assert(s.isFile() && s.uid === process.getuid() && !(s.mode & 0o077), 'Expected private roster');
  return parseRoster(JSON.parse(readFileSync(path, 'utf8')));
}

// The server chooses the challenge; a fixture never overrides the authentication mode.
export function challengeKind({account, role, email, session, dispatch}) {
  assert.equal(session?.user?.email, email, 'Unexpected authenticated identity');
  assert.equal(session.user.role, role, 'Unexpected role');
  assert.equal(session.gates?.mfa, false, 'Password must precede a pending challenge');
  if (account) {
    assert.equal(account.id, session.user.id, 'Wrong account UUID');
    assert.equal(account.role, role);
    assert.equal(account.email, email);
    assert.equal(session.otpDelivery, 'development_code', 'Fixture and server challenge differ');
    assert.equal(dispatch.sent, false);
    assert.equal(dispatch.reason, 'development_code');
    return 'fixed';
  }
  assert.equal(session.otpDelivery, 'email', 'Unexpected challenge for an unlisted account');
  assert.equal(dispatch.sent, true, 'OTP delivery did not succeed');
  return 'mail';
}
