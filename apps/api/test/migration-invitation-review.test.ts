import { describe, expect, it } from 'vitest';
import type { AuthContext } from '../src/modules/auth/auth.types.js';
import {
  invitationLoginCollisions, makeInvitationReview, matchesInvitationReview, type ReviewedCompany,
} from '../src/modules/migration-invites/invitation-review.js';

const auth: AuthContext = {
  sessionId: 'synthetic-session', mfaPassed: true, responsibilityAccepted: true,
  user: {
    id: 'synthetic-admin', organizationId: 'synthetic-imbc', organizationType: 'imbc',
    role: 'administrator', email: 'admin@migration.local', fullName: null, locale: 'en',
  },
};
const ready: ReviewedCompany = {
  plan: {
    batchId: 'batch', applyRunId: 'apply', acceptanceId: 'approved', smeSealId: 'sealed', manifestSha256: 'manifest',
    importTargetId: 'target', profileId: 'ready', organizationId: 'org', bin: '000000000001', companyName: 'Fixture',
    loginEmail: 'sign-in@migration.local', companyEmail: 'company@migration.local', contacts: ['contact@migration.local'],
    planSha256: 'original', eligible: true, reason: null,
  },
  requested: false,
  reason: null,
};
const excluded: ReviewedCompany = {
  ...ready, plan: { ...ready.plan, profileId: 'issue' }, reason: 'migration_identity_conflict',
};
const report = (entries = [ready, excluded], current = auth, batch = 'batch') =>
  makeInvitationReview('synthetic test configuration', current, batch, entries);

describe('ADM-04 sealed review and receipt binding', () => {
  it('projects eligibility facts only and never serializes a mailbox or source receipt', () => {
    const response = report();
    expect(response.companies).toEqual([
      { profileId: 'ready', bin: '000000000001', companyName: 'Fixture', status: 'ready' },
      { profileId: 'issue', bin: '000000000001', companyName: 'Fixture', status: 'excluded', reason: 'migration_identity_conflict' },
    ]);
    expect(JSON.stringify(response)).not.toMatch(/@|importTargetId|manifestSha256|planSha256/);
  });

  it('reuses the same proof for a known immutable receipt after the submitter loses the response', () => {
    const replay = report([excluded, { ...ready, requested: true }]);
    expect(replay.companies[1]?.status).toBe('requested');
    expect(matchesInvitationReview(replay.reviewToken, report().reviewToken)).toBe(true);
  });

  it('flags only distinct profiles claiming the same normalized login; shared notice addresses are allowed', () => {
    const claims = [
      ready.plan,
      { ...ready.plan, profileId: 'collision', loginEmail: ' SIGN-IN@migration.local ' },
      { ...ready.plan, profileId: 'different', loginEmail: 'other@migration.local' },
      { ...ready.plan, profileId: 'no-login', loginEmail: null },
    ];
    expect([...invitationLoginCollisions(claims)]).toEqual(['ready', 'collision']);
    expect(invitationLoginCollisions([ready.plan, ready.plan])).toHaveProperty('size', 0);
  });

  it('rejects a second session or admin, batch swap, row replacement, or any new eligibility', () => {
    const proof = report().reviewToken;
    for (const changed of [
      report(undefined, { ...auth, sessionId: 'new-session' }),
      report(undefined, { ...auth, user: { ...auth.user, id: 'second-admin' } }),
      report(undefined, auth, 'different-batch'),
      report([ready, { ...excluded, reason: null }]),
      report([excluded, { ...ready, reason: 'migration_identity_conflict' }]),
      report([ready]),
      report([{ ...ready, plan: { ...ready.plan, planSha256: 'different-sealed-plan' } }, excluded]),
    ]) expect(matchesInvitationReview(changed.reviewToken, proof)).toBe(false);
    expect(matchesInvitationReview(proof, '00')).toBe(false);
  });
});
