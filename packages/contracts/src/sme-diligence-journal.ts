import { z } from 'zod';
import { legalFormFieldSchema } from './legal-form.js';
import { isValidBin } from './bin.js';
import { staffDiligenceDisplaySchema } from './portal-diligence.js';

const id = z.uuid(),
  bin = z
    .string()
    .regex(/^\d{12}$/u)
    .refine(isValidBin),
  text = z.string().trim().min(1);
const company = text.max(512),
  iso = z.iso.datetime({ offset: true }),
  risk = z.enum(['green', 'amber', 'red']),
  initiator = z.enum(['imbc', 'operator']);
export const smeDiligenceRunInputSchema = z
  .strictObject({
    selection: z.discriminatedUnion('mode', [
      z.strictObject({ mode: z.literal('profile'), profileId: id }),
      z.strictObject({ mode: z.literal('bin'), bin, companyName: company.optional() }),
    ]),
    basis: text.max(2000),
    request: z.strictObject({ id, reply: text.max(20000) }).optional(),
  })
  .refine((v) => !v.request || v.selection.mode === 'profile');
export const smeDiligenceFiltersSchema = z
  .strictObject({
    q: z.string().trim().max(256).optional(),
    profileId: id.optional(),
    state: z.literal("succeeded").optional(),
    risk: z.union([risk, z.array(risk).min(1).max(3)]).optional(),
    initiator: z.union([initiator, z.array(initiator).min(1).max(2)]).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    sort: z.enum(['newest', 'oldest', 'name']).default('newest'),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(10000000).default(0),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to);
export const smeDiligenceCompaniesQuerySchema = z.strictObject({
  q: z.string().trim().max(256).default(''),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});
export const smeDiligenceCompaniesSchema = z.strictObject({
  items: z.array(z.strictObject({ profileId: id, bin: z.string().regex(/^\d{12}$/), name: company, legalForm: legalFormFieldSchema })),
});
const item = z.strictObject({
  id,
  profileId: id.nullable(),
  bin: z.string().regex(/^\d{12}$/),
  companyName: company.nullable(),
  initiator: initiator.nullable(),
  expertName: company.nullable(),
  state: z.enum(['queued', 'running', 'succeeded', 'failed']),
  risk: risk.nullable(),
  reportId: id.nullable(),
  checkedAt: z.iso.date().nullable(),
  startedAt: iso,
  failure: z
    .enum([
      'not_configured',
      'quota_exhausted',
      'unavailable',
      'no_answer',
      'malformed',
      'modules_not_connected',
      'scope_changed',
    ])
    .nullable(),
});
const coherent = (v: z.infer<typeof item>) =>
  (v.state === 'succeeded') === (v.reportId !== null && v.checkedAt !== null) &&
  (v.state === 'succeeded' || (v.reportId === null && v.checkedAt === null && v.risk === null)) &&
  (v.state === 'failed') === (v.failure !== null);
export const smeDiligenceRunSchema = item.refine(coherent);
export const smeDiligenceRunDetailSchema = item
  .extend({ basis: text.max(2000).nullable(), threadId: id.nullable(), report: staffDiligenceDisplaySchema.nullable() })
  .refine((v) => coherent(v) && (v.report?.id ?? null) === v.reportId);
export const smeDiligenceJournalSchema = z.strictObject({
  items: z.array(smeDiligenceRunSchema),
  total: z.int().nonnegative(),
  limit: z.int().positive(),
  offset: z.int().nonnegative(),
  summary: z.strictObject({
    reports: z.int().nonnegative(),
    lowRisk: z.int().nonnegative(),
    otherRisk: z.int().nonnegative(),
    pendingRequests: z.int().nonnegative(),
  }),
});
export type SmeDiligenceRunInput = z.infer<typeof smeDiligenceRunInputSchema>;
export type SmeDiligenceRun = z.infer<typeof smeDiligenceRunSchema>;
export type SmeDiligenceRunDetail = z.infer<typeof smeDiligenceRunDetailSchema>;
export type SmeDiligenceJournal = z.infer<typeof smeDiligenceJournalSchema>;
export type SmeDiligenceFilters = z.output<typeof smeDiligenceFiltersSchema>;
