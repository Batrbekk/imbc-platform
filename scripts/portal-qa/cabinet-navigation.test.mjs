import test from 'node:test';
import assert from 'node:assert/strict';
import { expectedRoleMenu, currentMenuItem } from './cabinet-navigation.mjs';

test('required menus come from the role and server publication state; no DOM input can shrink a plan', () => {
  assert.deepEqual(expectedRoleMenu('manufacturer', false), ['/manufacturer/overview','/profile','/manufacturer/requests']);
  assert.deepEqual(expectedRoleMenu('manufacturer', true), [
    '/manufacturer/overview',
    '/profile',
    '/manufacturer/development',
    '/manufacturer/forecast',
    '/technical-requirements',
    '/manufacturer/requests',
  ]);
  assert.throws(() => expectedRoleMenu('manufacturer', undefined));
  for (const role of ['operator', 'expert', 'director', 'administrator', 'observer']) {
    const first = expectedRoleMenu(role),
      count = first.length;
    assert(count >= 2);
    first.length = 0;
    assert.equal(expectedRoleMenu(role).length, count);
  }
});
test('nested routes highlight their actual parent, account and the standalone LPS audit do not', () => {
  const op = expectedRoleMenu('operator'),
    director = expectedRoleMenu('director');
  assert.equal(currentMenuItem(op, '/operator/requests/manufacturer'), '/operator/requests');
  assert.equal(currentMenuItem(op, '/catalog/subscriptions'), '/catalog/subscriptions');
  assert.equal(currentMenuItem(op, '/companies/fixture'), '/catalog');
  assert.equal(currentMenuItem(director, '/lps/companies'), '/lps');
  assert.equal(currentMenuItem(director, '/lps/audit'), null);
  assert.equal(currentMenuItem(director, '/account'), null);
});
