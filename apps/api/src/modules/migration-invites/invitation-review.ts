import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type {
  MigrationInvitationCompany, MigrationInvitationReason, MigrationInvitationReport,
} from '@imbc/contracts';
import type { AuthContext } from '../auth/auth.types.js';

export interface InvitationPlan {
  batchId: string;
  applyRunId: string;
  acceptanceId: string;
  smeSealId: string;
  manifestSha256: string;
  importTargetId: string;
  profileId: string;
  organizationId: string;
  bin: string;
  companyName: string | null;
  loginEmail: string | null;
  companyEmail: string | null;
  contacts: string[];
  planSha256: string;
  eligible: boolean;
  reason: MigrationInvitationReason | null;
}

export interface ReviewedCompany {
  plan: InvitationPlan;
  requested: boolean;
  reason: MigrationInvitationReason | null;
}

const emailSchema = z.email();

/** Consider accepted login claims independently of live accounts or previously queued receipts. */
export function invitationLoginCollisions(plans: readonly InvitationPlan[]): Set<string> {
  const mailboxes = new Map<string, Set<string>>();
  for (const { loginEmail, profileId } of plans) {
    if (!loginEmail) continue;
    const address = loginEmail.trim().toLowerCase();
    if (!emailSchema.safeParse(address).success) continue;
    const profiles = mailboxes.get(address) ?? new Set<string>();
    profiles.add(profileId);
    mailboxes.set(address, profiles);
  }
  return new Set([...mailboxes.values()].filter(profiles => profiles.size > 1).flatMap(profiles => [...profiles]));
}

/** Ready and already requested have the same proof. Only promotion into or out of eligibility invalidates it.
 * Existing receipts are immutable; a retry after a lost response can recover them without another write.
 */
export function makeInvitationReview(
  secret: string, auth: AuthContext, batchId: string, entries: ReviewedCompany[],
): MigrationInvitationReport {
  const ordered = [...entries].sort((a, b) => a.plan.profileId < b.plan.profileId ? -1 : a.plan.profileId === b.plan.profileId ? 0 : 1);
  const reviewToken = createHmac('sha256', secret).update(JSON.stringify([
    'imbc:migration-invitation-review:v1', auth.sessionId, auth.user.id, auth.user.organizationId, batchId,
    ordered.map(({ plan: p, reason }) => [
      p.profileId, p.organizationId, p.bin, p.importTargetId, p.applyRunId, p.acceptanceId, p.smeSealId,
      p.manifestSha256, p.planSha256, reason,
    ]),
  ])).digest('hex');
  const companies = entries.map(({ plan: p, requested, reason }): MigrationInvitationCompany => {
    const profile = { profileId: p.profileId, bin: p.bin, companyName: p.companyName };
    if (reason) return { ...profile, status: 'excluded', reason };
    return requested ? { ...profile, status: 'requested' } : { ...profile, status: 'ready' };
  });
  return { batchId, reviewToken, companies };
}

export function matchesInvitationReview(known: string, supplied: string): boolean {
  return /^[0-9a-f]{64}$/.test(supplied) &&
    timingSafeEqual(Buffer.from(known, 'hex'), Buffer.from(supplied, 'hex'));
}
