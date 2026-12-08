import { z } from 'zod';
import { catalogVerifiedSectionsSchema } from './catalog-company.js';
import { SECTION_KINDS } from './profile-sections.js';
import { PROFILE_TIERS } from './enums.js';

/** MFR-01: the private workspace follows its review; publication stays per section (REV-08). */
export const manufacturerPortalSchema = z.strictObject({
  accountId: z.uuid(),
  organizationId: z.uuid(),
  profileId: z.uuid(),
  organizationName: z.string(),
  bin: z.string().nullable(),
  lifecycle: z.enum(['draft', 'under_review', 'needs_revision', 'verified', 'pending_changes']),
  published: z.boolean(),
  /**
   * IMBC-11, REV-07: the profile is in the operator catalogue now. A verified profile stays out of it
   * until IMBC records a due-diligence result of green or amber; the reason is not disclosed here.
   */
  visibleToOperators: z.boolean(),
  expanded: z.boolean(),
  currentNdaAccepted: z.boolean(),
  tier: z.enum(PROFILE_TIERS).nullable(),
  surveyed: z.boolean(),
  agarProgramme: z
    .strictObject({
      year: z.int().min(2000).max(9999),
      status: z.enum(['under_assessment', 'recommendations_issued', 'in_implementation', 'ceased']),
    })
    .nullable(),
  lastConfirmedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  submittedAt: z.iso.datetime().nullable(),
  verifiedAt: z.iso.datetime().nullable(),
  asOfDate: z.iso.date(),
  certificates: z.array(
    z.strictObject({ id: z.uuid(), label: z.string().nullable(), expiresOn: z.iso.date().nullable() }),
  ),
  remarks: z.array(z.strictObject({ kind: z.enum(SECTION_KINDS), comment: z.string().nullable() })),
  history: z.array(
    z.strictObject({ kind: z.enum(['submitted', 'published', 'returned', 'registered']), at: z.iso.datetime() }),
  ),
});
export type ManufacturerPortal = z.infer<typeof manufacturerPortalSchema>;

/** A preview selects public business fields for this owner's exact revision, not operator-only collaboration data. */
export const manufacturerPreviewSchema = z.strictObject({
  accountId: z.uuid(),
  organizationId: z.uuid(),
  profileId: z.uuid(),
  published: z.boolean(),
  organizationName: z.string(),
  bin: z.string().nullable(),
  sections: catalogVerifiedSectionsSchema.partial(),
  /** Only the authorized owner or assigned reviewer preview; always from the same revision as the other contacts. */
  primaryContact: z.strictObject({ fullName: z.string().nullable(), position: z.string().nullable(),
    email: z.string().nullable(), phone: z.string().nullable() }).nullable().optional(),
  /**
   * OPR-19/20: the public «N of 3» counter operators see (confirmed marks only); `null` before publication.
   * Optional so that a response without it (previous API) still parses.
   */
  worksWithCount: z.number().int().min(0).max(3).nullable().optional(),
});
export type ManufacturerPreview = z.infer<typeof manufacturerPreviewSchema>;
