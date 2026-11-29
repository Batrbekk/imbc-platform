import { actor, read, uuid } from './common.mjs';
export function eligibleMajorMember(organizations, approved) {
  if (!uuid(approved?.id) || !uuid(approved?.organizationId) || !/@[^@]+[.]local$/i.test(approved.email ?? ''))
    return false;
  const org = organizations.find(
    (x) =>
      x.id === approved.organizationId &&
      x.type === 'operator' &&
      x.isMajorOperator === true &&
      ['NCOC', 'TCO', 'KPO'].includes(x.name.toUpperCase()),
  );
  return Boolean(
    org?.accounts.some(
      (a) => a.id === approved.id && a.email === approved.email && a.role === 'operator' && a.state === 'active',
    ),
  );
}
// A read-only preflight for the coordinator: do not discover, pick or reassign somebody else's canonical membership.
export async function inspectApprovedMajorOperator(ctx, approved, existingAdmin) {
  if (!uuid(approved?.id) || !uuid(approved?.organizationId) || !/@[^@]+[.]local$/i.test(approved.email ?? ''))
    return { eligible: false, reason: 'missing_explicit_synthetic_membership' };
  await ctx.verifyTarget();
  const s = existingAdmin ?? (await ctx.signIn('administrator', 'en'));
  try {
    await actor(ctx, s, 'administrator');
    const page = await read(ctx, s.page, '/api/v1/admin/accounts');
    return eligibleMajorMember(page.organizations, approved)
      ? { eligible: true }
      : { eligible: false, reason: 'approved_canonical_membership_unavailable' };
  } finally {
    if (!existingAdmin) await ctx.signOut(s);
  }
}
