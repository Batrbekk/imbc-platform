import { z } from 'zod';
// IMBC-09: the regulator's exact decimal strings never pass through a JS number.
const id = z.uuid(),
  time = z.iso.datetime({ offset: true }),
  date = z.iso.date();
const money = z.string().regex(/^-?(?:0|[1-9]\d{0,37})(?:\.\d{1,16})?$/),
  count = z.string().regex(/^(?:0|[1-9]\d{0,36})$/);
const row = z.strictObject({
  year: z.int().min(1).max(9999),
  tax: money.nullable(),
  payroll: money.nullable(),
  total: money.nullable(),
});
const contract = z.strictObject({ count: count.nullable(), total: money.nullable() });
const registry = z.strictObject({
  code: z.string().regex(/^company_(?:enterprise|finance|procurement)\.\d{2}$/),
  label: z.string().min(1).max(512),
  mark: z.enum(['clear', 'finding', 'shown_only', 'no_answer']),
});
export const portalDiligenceReportSchema = z.strictObject({
  id,
  checkedAt: date,
  risk: z.enum(['green', 'amber', 'red']).nullable(),
  overview: z.strictObject({
    companyName: z.string().min(1).max(512).nullable(),
    bin: z
      .string()
      .regex(/^\d{12}$/)
      .nullable(),
    taxRegime: z.string().trim().min(1).max(240).nullable(),
    manualFields: z
      .array(z.string().regex(/^(?:taxRegime|contracts:(?:count|total)|tax:[0-9]{1,4}:(?:tax|payroll|total))$/))
      .max(303)
      .optional(),
  }),
  registries: z.array(registry).max(512),
  taxPayments: z.array(row).max(1000),
  contracts: contract.nullable(),
});
export const portalDiligenceRequestSchema = z.strictObject({
  id,
  threadId: id,
  status: z.enum(['pending', 'completed']),
  createdAt: time,
  completedAt: time.nullable(),
  reportId: id.nullable(),
});
export const portalDiligenceTaskSchema = portalDiligenceRequestSchema.extend({
  profileId: id,
  companyName: z.string(),
  eligibleReportIds: z.array(id),
  /** SME-04 «Входящие запросы от Операторов»: BIN, author, operator organisation and subject of the request thread. */
  bin: z.string().regex(/^\d{12}$/).optional(),
  subject: z.string().nullable().optional(),
  authorName: z.string().nullable().optional(),
  organizationName: z.string().nullable().optional(),
});
export const portalDiligenceTasksSchema = z.strictObject({
  items: z.array(portalDiligenceTaskSchema),
  total: z.int().nonnegative(),
});
export const portalDiligenceViewSchema = z
  .strictObject({
    profileId: id,
    access: z.enum(['summary', 'report']),
    checkedAt: date.nullable(),
    enhanced: z.boolean().nullable(),
    reports: z.array(z.strictObject({ id, checkedAt: date })),
    report: portalDiligenceReportSchema.nullable(),
    request: portalDiligenceRequestSchema.nullable(),
    canRequest: z.boolean(),
    publication: z.strictObject({ sourceVersion: z.string().max(120).nullable(), canPublish: z.boolean() }),
  })
  .refine(
    (v) =>
      v.access !== 'summary' ||
      (!v.report &&
        !v.reports.length &&
        !v.publication.canPublish &&
        v.publication.sourceVersion === null &&
        (v.request?.reportId ?? null) === null),
  );
export const portalDiligenceRequestInputSchema = z.strictObject({
  subject: z.string().trim().min(1).max(256),
  body: z.string().trim().min(1).max(20000),
  attachmentIds: z
    .array(id)
    .max(10)
    .refine((a) => new Set(a).size === a.length)
    .default([]),
});
export const portalDiligencePublicationSchema = z.strictObject({
  expectedSourceVersion: z.string().min(1).max(120),
  manual: z
    .strictObject({
      taxRegime: z.string().trim().min(1).max(240).optional(),
      taxPayments: z
        .array(
          z
            .strictObject({
              year: row.shape.year,
              tax: money.optional(),
              payroll: money.optional(),
              total: money.optional(),
            })
            .refine((v) => v.tax !== undefined || v.payroll !== undefined || v.total !== undefined),
        )
        .max(100)
        .refine((v) => new Set(v.map((x) => x.year)).size === v.length)
        .optional(),
      contracts: z
        .strictObject({ count: count.optional(), total: money.optional() })
        .refine((v) => v.count !== undefined || v.total !== undefined)
        .optional(),
    })
    .optional(),
});
export const portalDiligenceCompletionSchema = z.strictObject({
  reportId: id,
  body: z.string().trim().min(1).max(20000),
});
export type PortalDiligenceRequest = z.output<typeof portalDiligenceRequestSchema>;
export type PortalDiligenceTask = z.output<typeof portalDiligenceTaskSchema>;
export type PortalDiligenceView = z.output<typeof portalDiligenceViewSchema>;
export type PortalDiligenceReport = z.output<typeof portalDiligenceReportSchema>;
export type PortalDiligencePublication = z.output<typeof portalDiligencePublicationSchema>;
