import { z } from 'zod';
import { registrationTermsSchema } from './registration.js';

const expectationFields = {
  expectedAccountId: z.uuid().optional(),
  expectedOrganizationId: z.uuid().optional(),
};
const pairedExpectation = (value: CurrentNdaExpectation) =>
  (value.expectedAccountId === undefined) === (value.expectedOrganizationId === undefined);

export interface CurrentNdaExpectation {
  expectedAccountId?: string | undefined;
  expectedOrganizationId?: string | undefined;
}
export const currentNdaQuerySchema = z.strictObject(expectationFields).refine(pairedExpectation);

/** A tick names the displayed current version and, when present, the account shown in the browser. */
export const acceptCurrentNdaInputSchema = z.strictObject({
  ...expectationFields,
  versionNumber: z.number().int().positive(),
  accepted: z.literal(true),
}).refine(pairedExpectation);
export type AcceptCurrentNdaInput = z.infer<typeof acceptCurrentNdaInputSchema>;
export const currentNdaStateSchema = registrationTermsSchema
  .extend({
    accepted: z.boolean(),
    acceptedAt: z.iso.datetime().nullable(),
    profileLinked: z.boolean(),
  })
  .superRefine((value, context) => {
    if (value.accepted !== (value.acceptedAt !== null) || (value.profileLinked && !value.accepted))
      context.addIssue({ code: 'custom', path: ['accepted'], message: 'invalid_nda_evidence' });
  });
export type CurrentNdaState = z.infer<typeof currentNdaStateSchema>;

const initialNdaScope = {
  accountId: z.uuid(),
  organizationId: z.uuid(),
};
export const initialNdaStateSchema = currentNdaStateSchema.safeExtend(initialNdaScope);
export const initialNdaDecisionSchema = z.discriminatedUnion('intent', [
  z.strictObject({ ...initialNdaScope, versionNumber: z.number().int().positive(),
    intent: z.literal('accept'), accepted: z.literal(true) }),
  z.strictObject({ ...initialNdaScope, versionNumber: z.number().int().positive(),
    intent: z.literal('link_existing') }),
]);
export type InitialNdaDecision = z.infer<typeof initialNdaDecisionSchema>;
