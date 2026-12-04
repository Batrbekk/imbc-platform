import { z } from 'zod';
import { siteSurveyRecordViewSchema, surveySitePinSchema } from './site-survey.js';
import { imbcAssessmentPercentSchema } from './imbc-assessment.js';
const id = z.uuid();
const day = z.iso.date().refine((v) => v.slice(0, 4) !== '0000');
export const surveySiteOptionSchema = surveySitePinSchema.extend({
  address: z.string().nullable(),
  city: z.string().nullable(),
});
export const surveySiteChoicesSchema = z.strictObject({ profileId: id, sites: z.array(surveySiteOptionSchema) });
const visitFields = {
  site: surveySitePinSchema,
  visitStartedOn: day,
  visitEndedOn: day.nullable(),
  result: z.enum(['yes', 'no']),
  expiresOn: day.nullable(),
  comment: z
    .string()
    .max(10000)
    .refine((v) => !/[\u0000\uD800-\uDFFF]/u.test(v))
    .nullable(),
  reportFileId: id.nullable(),
  /** «Оценка IMBC, %» (B12 от 03.12.2026): необязательна; пишет только SME своей записью обследования. */
  assessmentPercent: imbcAssessmentPercentSchema.nullable().optional(),
};
const visitObject = z.strictObject(visitFields);
const validVisit = (v: z.infer<typeof visitObject>, ctx: z.RefinementCtx) => {
  if (v.result === 'yes' && !v.reportFileId)
    ctx.addIssue({ code: 'custom', path: ['reportFileId'], message: 'positive_requires_signed_report' });
  if (v.visitEndedOn && v.visitEndedOn < v.visitStartedOn)
    ctx.addIssue({ code: 'custom', path: ['visitEndedOn'], message: 'visit_date_order' });
  if (v.expiresOn && v.expiresOn < (v.visitEndedOn ?? v.visitStartedOn))
    ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: 'validity_precedes_visit' });
};
/** No task or implied request: the SME explicitly chooses a currently verified historical revision. */
export const smePlannedSurveyInputSchema = visitObject.superRefine(validVisit);
export const smeSurveyFieldInputSchema = z
  .strictObject({ ...visitFields, expectedRevision: z.string().regex(/^(0|[1-9]\d{0,18})$/) })
  .superRefine(validVisit);
export const smeSurveyFieldViewSchema = z.strictObject({
  requestId: id,
  profileId: id,
  requestedSite: surveySiteOptionSchema.nullable(),
  resultSite: surveySiteOptionSchema.nullable(),
  sites: z.array(surveySiteOptionSchema),
  result: siteSurveyRecordViewSchema.nullable(),
  /** Оценка IMBC, записанная с этим результатом; у прежнего сервера ключа нет. */
  assessmentPercent: z.number().min(0).max(100).nullable().optional(),
});
export type SurveySitePin = z.infer<typeof surveySitePinSchema>;
export type SurveySiteOption = z.infer<typeof surveySiteOptionSchema>;
export type SmeSurveyFieldInput = z.infer<typeof smeSurveyFieldInputSchema>;
export type SmeSurveyFieldView = z.infer<typeof smeSurveyFieldViewSchema>;

export const smePlannedSurveyViewSchema = surveySiteChoicesSchema.extend({
  companyName: z.string(),
  bin: z
    .string()
    .regex(/^\d{12}$/)
    .nullable(),
});
export const smeInspectionHistoryItemSchema = z
  .strictObject({
    id,
    visitStartedOn: day.nullable(),
    result: z.enum(['yes', 'no']),
    site: surveySiteOptionSchema.nullable(),
    origin: z.enum(['planned', 'requested', 'unknown']),
  })
  .refine((v) => (v.origin === 'unknown' ? v.site === null : v.site !== null));
export const smeInspectionHistoryPageSchema = z.strictObject({
  profileId: id,
  items: z.array(smeInspectionHistoryItemSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().min(1).max(100),
  offset: z.number().int().nonnegative(),
});
export type SmePlannedSurveyInput = z.infer<typeof smePlannedSurveyInputSchema>;
export type SmeInspectionHistoryPage = z.infer<typeof smeInspectionHistoryPageSchema>;
