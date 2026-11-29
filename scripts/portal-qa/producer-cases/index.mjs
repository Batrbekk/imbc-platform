export { inspectApprovedMajorOperator } from './major-membership.mjs';
export { manufacturerProfileReview } from './profile.mjs';
export { anonymousManufacturerInquiry, confirmedCooperation, manufacturerSurvey } from './interactions.mjs';
export { caseNames } from './common.mjs';

// Use the caller's authoritative, target-specific provisioning and cleanup. A checkpoint or a real company's profile is not a fixture.
export async function runOwnedManufacturerCases(ctx, { open, close }) {
  if (typeof open !== 'function' || typeof close !== 'function') throw Error('owned_provisioning_and_cleanup_required');
  const { caseNames, ownedFixture } = await import('./common.mjs');
  const { manufacturerProfileReview } = await import('./profile.mjs');
  const { anonymousManufacturerInquiry, confirmedCooperation, manufacturerSurvey } = await import('./interactions.mjs');
  const cases = [manufacturerProfileReview, anonymousManufacturerInquiry, confirmedCooperation, manufacturerSurvey];
  const chosen = caseNames.filter((x) => ctx.writeCases.has(x));
  if (!chosen.length) throw Error('no_producer_cases_enabled');
  await ctx.verifyTarget();
  const f = await open(ctx);
  const proof = {};
  try {
    for (let i = 0; i < cases.length; i++)
      if (chosen.includes(caseNames[i])) proof[caseNames[i]] = await cases[i](ctx, f);
  } finally {
    // An erroneous/fabricated fixture must never reach an account-block/delete callback.
    await ownedFixture(ctx, chosen[0], f);
    await close(ctx, f);
  }
  return proof;
}
