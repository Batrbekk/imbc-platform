import { actor, caseNames, ownedFixture, participants, read, uuid } from './common.mjs';
import { manufacturerProfileReview } from './profile.mjs';
import { anonymousManufacturerInquiry, confirmedCooperation, manufacturerSurvey } from './interactions.mjs';
import { settleProducerCases } from './outcomes.mjs';
export { inspectApprovedMajorOperator } from './major-membership.mjs';
export { caseNames, manufacturerProfileReview, anonymousManufacturerInquiry, confirmedCooperation, manufacturerSurvey };
const functions = [manufacturerProfileReview, anonymousManufacturerInquiry, confirmedCooperation, manufacturerSurvey];

async function prerequisite(ctx, f, name, observed) {
  if (name === caseNames[0])
    return /^(qa_cabinet_[a-f0-9]{32}|qa_synthetic_alpha_v1)$/.test(f.commodityCode)
      ? null
      : 'missing_approved_commodity';
  if (name === caseNames[2] && (!uuid(f.majorAccountId) || !uuid(f.majorOrganizationId)))
    return 'missing_explicit_synthetic_membership';
  if (observed[caseNames[0]]?.status === 'passed') return null;
  // A failed profile check might have completed publication before failing its final assertion.
  // Survey needs an accepted profile; inquiries and N/3 need separate, current catalogue visibility.
  const owner = await actor(ctx, f.owner, 'manufacturer');
  if (owner.email !== f.email) throw Error('foreign_owner');
  const own = await read(ctx, f.owner.page, '/api/v1/profiles/own');
  if (own.profileId !== f.profileId || own.bin !== f.bin || own.organizationName !== f.company)
    throw Error('foreign_profile');
  if (own.status !== 'verified') return 'profile_not_verified';
  if (name === caseNames[3]) return null;
  return participants(ctx, f, ['operator'], async ({ operator }) => {
    const c = await read(ctx, operator.page, '/api/v1/catalog/companies/' + f.profileId + '?locale=en', [200, 404]);
    return c.profileId === f.profileId && c.bin === f.bin && c.view === 'public' ? null : 'profile_not_published';
  });
}
export async function runOwnedManufacturerCases(ctx, { open, close }) {
  if (typeof open !== 'function' || typeof close !== 'function') throw Error('owned_provisioning_and_cleanup_required');
  const chosen = caseNames.filter((n) => ctx.writeCases?.has(n));
  if (!chosen.length) throw Error('no_producer_cases_enabled');
  let f,
    unavailable,
    owned = false;
  try {
    await ctx.verifyTarget();
    f = await open(ctx);
    try {
      await ownedFixture(ctx, chosen[0], f);
      owned = true;
    } catch {
      unavailable = 'invalid_owned_fixture';
    }
  } catch {
    unavailable = 'owned_fixture_unavailable';
  }
  return settleProducerCases(chosen, {
    record: ctx.recordProducerCase?.bind(ctx),
    precondition: (name, rows) => unavailable ?? prerequisite(ctx, f, name, rows),
    run: (name) => functions[caseNames.indexOf(name)](ctx, f),
    close: async () => {
      if (owned) {
        await ownedFixture(ctx, chosen[0], f);
        await close(ctx, f);
      }
    },
  });
}
