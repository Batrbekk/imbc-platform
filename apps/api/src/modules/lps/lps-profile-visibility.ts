import type { LpsEntryRead, Role } from '@imbc/contracts';
import type { PolicyEngine } from '../../common/policy.js';

/** Unpublished manufacturer links reveal an internal identity even without the catalogue card. */
export function canReadInternalProfileLink(policy: PolicyEngine, role: Role) {
  return policy.can(role, 'catalog.search', 'a_register') === 'all'
    && policy.can(role, 'profile.read', 'b_manufacturer') === 'all';
}
export function projectLpsStaffEntry(row: LpsEntryRead, canReadLink: boolean): LpsEntryRead {
  if (canReadLink || row.manufacturerProfileId === undefined) return row;
  const { manufacturerProfileId: _internalLink, ...visible } = row;
  return visible;
}
