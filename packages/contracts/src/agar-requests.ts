import { z } from 'zod';
import { AGAR_CDP_KINDS, agarCdpStatusSchema, agarCdpTimestampSchema } from './agar-cdp.js';
import { technicalRequirementsIdSchema as id, technicalRequirementsReviewerSchema as reviewer } from './technical-requirements.js';

const label = z.string().trim().min(1).max(240);
const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const pagination = {
  after: id.optional(),
  size: z.string().regex(/^[1-9][0-9]{0,2}$/u).transform(Number).pipe(z.number().int().max(100)).optional(),
};
const scope = { reviewer, profileId: id, productLineIdentityId: id };

export const agarEligibilityStates = [
  'eligible',
  'profile_not_verified',
  'product_not_current',
  'no_current_match',
  'no_current_str',
  'already_recorded',
] as const;

/** Own Class B evidence, including no technical product or document metadata. */
export const agarRequestEligibilitySchema = z.strictObject({
  ...scope,
  profileId: id.nullable(),
  status: z.enum(agarEligibilityStates),
  eligibilityToken: digest.nullable(),
}).refine(({ profileId, status, eligibilityToken }) =>
  (status === 'eligible') === (eligibilityToken !== null) && (status === 'profile_not_verified' || profileId !== null),
);
export const agarRequestEligibilityQuerySchema = reviewer.extend({ expectedRevisionId: id, expectedMainRevisionId: id });
export const agarVerifiedProductChoiceQuerySchema = reviewer.extend({ expectedProfileId: id });
export const agarVerifiedProductChoicesSchema = z.strictObject({
  reviewer, profileId: id, revisionId: id, mainRevisionId: id,
  items: z.array(z.strictObject({
    productLineIdentityId: id,
    nameEn: z.string().nullable(),
    nameRu: z.string().nullable(),
    tnVedCode: z.string().nullable(),
    site: z.strictObject({ city: z.string().nullable(), address: z.string().nullable() }).nullable(),
  })),
});
export const agarRequestSubmitSchema = reviewer.extend({ eligibilityToken: digest });
export const agarRequestReceiptSchema = z.strictObject({
  id,
  profileId: id,
  productLineIdentityId: id,
  kind: z.enum(AGAR_CDP_KINDS),
  status: agarCdpStatusSchema,
  disposition: z.enum(['created', 'attached']),
}).refine(({ kind, status, disposition }) => disposition !== 'created' || (kind === 'agar' && status === 'requested'));

const exactProduct = z.strictObject({
  id,
  sectionRevisionId: id,
  nameEn: z.string().nullable(),
  nameRu: z.string().nullable(),
  tnVedCode: z.string().nullable(),
});
const approval = z.strictObject({
  id,
  approvedProductLineId: id,
  approvedAt: agarCdpTimestampSchema,
  revokedAt: agarCdpTimestampSchema.nullable(),
});
export const agarApplicabilityQuerySchema = reviewer.extend({
  ...pagination,
  q: z.string().trim().min(1).max(240).optional(),
});
export const agarApplicabilityReadSchema = z.strictObject({
  ...scope,
  verifiedProduct: exactProduct.nullable(),
  candidates: z.array(z.strictObject({
    technicalProductId: id,
    commodityGroupId: id,
    commodityGroupCode: z.string().min(1),
    commodityGroupNames: z.strictObject({ kk: z.string().nullable(), ru: z.string().nullable(), en: z.string().nullable() }),
    productLabel: label,
    retired: z.boolean(),
    hasLiveStr: z.boolean(),
    approval: approval.nullable(),
  })).max(100),
  nextAfter: id.nullable(),
});
export const agarApplicabilityDecisionSchema = reviewer.extend({
  expectedProductLineId: id,
  technicalProductId: id,
  expectedApprovalId: id.nullable(),
  decision: z.enum(['approve', 'revoke']),
}).refine(({ decision, expectedApprovalId }) => decision !== 'revoke' || expectedApprovalId !== null);
export const agarApplicabilityReceiptSchema = z.strictObject({
  ...scope,
  technicalProductId: id,
  approval,
});

export const agarRequestInboxQuerySchema = reviewer.extend(pagination);
export const agarRequestInboxSchema = z.strictObject({
  reviewer,
  items: z.array(z.strictObject({
    id,
    profileId: id,
    productLineIdentityId: id,
    organizationName: z.string(),
    productNameEn: z.string().nullable(),
    productNameRu: z.string().nullable(),
    status: agarCdpStatusSchema,
    requestedAt: agarCdpTimestampSchema,
  })).max(100),
  nextAfter: id.nullable(),
});

export type AgarEligibilityState = (typeof agarEligibilityStates)[number];
export type AgarRequestEligibility = z.infer<typeof agarRequestEligibilitySchema>;
export type AgarVerifiedProductChoiceQuery = z.infer<typeof agarVerifiedProductChoiceQuerySchema>;
export type AgarVerifiedProductChoice = z.infer<typeof agarVerifiedProductChoicesSchema>['items'][number];
export type AgarRequestSubmit = z.infer<typeof agarRequestSubmitSchema>;
export type AgarRequestReceipt = z.infer<typeof agarRequestReceiptSchema>;
export type AgarApplicabilityDecision = z.infer<typeof agarApplicabilityDecisionSchema>;
export type AgarApplicabilityRead = z.infer<typeof agarApplicabilityReadSchema>;
export type AgarApplicabilityReceipt = z.infer<typeof agarApplicabilityReceiptSchema>;
export type AgarRequestInbox = z.infer<typeof agarRequestInboxSchema>;
