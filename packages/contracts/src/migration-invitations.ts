import { z } from 'zod';

export const MIGRATION_INVITATION_ACCOUNT_HEADER = 'x-imbc-migration-account';
export const migrationInvitationReviewSchema = z.object({ reviewToken: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export const migrationInvitationBatchSchema = z.object({ batchId: z.uuid().nullable() });
const invitationProfile = z.object({
  profileId: z.uuid(),
  bin: z.string(),
  companyName: z.string().nullable(),
});
export const migrationInvitationReasons = [
  'ambiguous_approved_company',
  'missing_approved_login_email',
  'missing_approved_login_decision',
  'invalid_approved_login',
  'migration_identity_conflict',
  'ambiguous_approved_login_email',
] as const;
const invitationCompany = z.discriminatedUnion('status', [
  invitationProfile.extend({ status: z.literal('ready') }),
  invitationProfile.extend({ status: z.literal('requested') }),
  invitationProfile.extend({ status: z.literal('excluded'), reason: z.enum(migrationInvitationReasons) }),
]);
export const migrationInvitationReportSchema = migrationInvitationReviewSchema.extend({
  batchId: z.uuid(),
  companies: z.array(invitationCompany),
});
export type MigrationInvitationCompany = z.infer<typeof invitationCompany>;
export type MigrationInvitationReason = (typeof migrationInvitationReasons)[number];
export type MigrationInvitationReport = z.infer<typeof migrationInvitationReportSchema>;
