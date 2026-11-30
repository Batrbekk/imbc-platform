import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardManifest, selectCabinetGroup, dashboardSlice, groupRequest } from './cabinet-navigation.mjs';
const d = {
  total: 3,
  siteSurveyed: 1,
  unifiedRegister: 2,
  tier: { tier_1: 1, tier_2: 1, tier_3: 1 },
  updateStatus: { active: 2, outdated: 0, unresponsive: 0 },
  byRegion: [
    { region: 'Север / KZ', count: 1 },
    { region: 'A', count: 2 },
  ],
  byCommodityGroup: [{ group: 'A', count: 3 }],
};
const director = { ...d, tier3Manufacturers: 2 };
const env = {
  PORTAL_QA_SCOPE: 'isolated-staging',
  PORTAL_QA_PROJECT: 'imbc-staging-e8f1692',
  PORTAL_STAGE_REVISION: 'a'.repeat(40),
  PORTAL_STAGE_CHECKPOINT: 'checkpoint.Ab123Cd4',
  PORTAL_ROLES: 'director',
  PORTAL_CABINET_GROUP: 'dashboard-0',
  PORTAL_CABINET_INVOCATION: 'a'.repeat(32),
};
test('deterministic, exact, role-scoped complete fiscal snapshot, including zero, repeated totals and Unicode', () => {
  const m = dashboardManifest('director', director),
    o = dashboardManifest('observer', d);
  assert.equal(m.records.length, 12);
  assert.equal(new Set(m.records.map((x) => x.key)).size, 12);
  assert.notEqual(m.digest, o.digest);
  assert.equal(
    m.digest,
    dashboardManifest('director', { ...director, tier: { tier_3: 1, tier_2: 1, tier_1: 1 }, byRegion: [...d.byRegion].reverse() }).digest,
  );
  assert.notEqual(m.digest, dashboardManifest('director', { ...director, total: 4, tier: { ...d.tier, tier_1: 2 } }).digest);
  assert.throws(() => dashboardManifest('director', { ...director, updateStatus: { active: 1 } }));
  assert.throws(() => dashboardManifest('director', { ...director, byRegion: [...d.byRegion, ...d.byRegion] }));
  for (const invalid of [null, undefined, 2.2, -1, '2'])
    assert.throws(() => dashboardManifest('observer', { ...d, total: invalid }));
  assert.throws(() => dashboardManifest('director', { ...director, byRegion: [{ region: '', count: 1 }] }));
  const all = [0, 1, 2, 3, 4, 5].flatMap((i) => dashboardSlice(m, i, i ? m.digest : undefined));
  assert.deepEqual(all, m.records);
  assert.throws(() => dashboardSlice(m, 6, m.digest));
  assert.throws(() => dashboardSlice(m, 1, 'a'.repeat(64)));
  assert.throws(() => dashboardSlice(m, 1));
  assert.throws(() => dashboardSlice(m, 0, m.digest));
});
test('company tiers partition the register; only the director can follow the union of company and product Tier 3', () => {
  const m = dashboardManifest('director', director);
  const union = m.records.find(({ query }) => query.includes('productTier3'));
  assert.equal(union?.query, 'productTier3=true&register=published&tier=tier_3');
  assert.equal(union.count, 2);
  assert(!dashboardManifest('observer', d).records.some(({ query }) => query.includes('productTier3')));
  assert.throws(() => dashboardManifest('observer', director), /restricted product/);
  assert.throws(() => dashboardManifest('director', { ...director, tier3Manufacturers: 0 }), /include every Tier 3 company/);
  assert.throws(() => dashboardManifest('director', { ...director, tier: { ...d.tier, tier_3: 0 } }), /partition/);
  assert.throws(() => dashboardManifest('observer', { ...d, tier: { tier_1: 1, tier_2: 2 } }));
});
test('only fixed contiguous native groups, strict metadata, no side effects when grouping disabled', () => {
  const ps = ['/one', '/two', '/three', '/account'];
  assert.equal(groupRequest({}), null);
  const q = groupRequest(env);
  assert.equal(q.role, 'director');
  assert.equal(q.kind, 'dashboard');
  assert.deepEqual(selectCabinetGroup(ps, q), []);
  assert.deepEqual(selectCabinetGroup(ps, { kind: 'routes', index: 0 }), ps.slice(0, 3));
  assert.deepEqual(selectCabinetGroup(ps, { kind: 'routes', index: 1 }), ['/account']);
  assert.throws(() => selectCabinetGroup(ps, { kind: 'routes', index: 2 }));
  for (const patch of [
    { PORTAL_CABINET_GROUP: 'routes-00' },
    { PORTAL_CABINET_GROUP: '/admin/audit' },
    { PORTAL_CABINET_GROUP: 'dashboard-1' },
    { PORTAL_CABINET_DIGEST: 'b'.repeat(64) },
    { PORTAL_ROLES: 'admin,director' },
    { PORTAL_ROLES: 'operator' },
    { PORTAL_WRITE_CASE: 'anything' },
    { PORTAL_QA_SCOPE: 'local' },
    { PORTAL_CABINET_INVOCATION: '' },
    { PORTAL_STAGE_CHECKPOINT: 'bad' },
  ])
    assert.throws(() => groupRequest({ ...env, ...patch }));
  assert.throws(() => groupRequest({ PORTAL_CABINET_DIGEST: 'b'.repeat(64) }));
});
