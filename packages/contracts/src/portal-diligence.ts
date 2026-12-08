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
  /**
   * IMBC-14: a shown-only line that needs a person («Требуют внимания»); `false` — for information only. Absent in
   * versions published before 06.12.2026: a shown-only line there reads as attention, as IMBC-14 defines it.
   */
  attention: z.boolean().optional(),
});
const person = z.string().trim().min(1).max(512);
export const portalDiligenceReportSchema = z.strictObject({
  id,
  checkedAt: date,
  risk: z.enum(['green', 'amber', 'red']).nullable(),
  /**
   * «Индекс благонадёжности N из 100» of the approved design (owner 06.12.2026: «как у Руси»). Its Adata source is the
   * separate `trustworthy-index` method, which the platform does not call yet: the server stores `null`, and the
   * window then has no index block. Absent in versions published before that day.
   */
  reliabilityIndex: z.number().min(0).max(100).nullable().optional(),
  overview: z.strictObject({
    companyName: z.string().min(1).max(512).nullable(),
    bin: z
      .string()
      .regex(/^\d{12}$/)
      .nullable(),
    taxRegime: z.string().trim().min(1).max(240).nullable(),
    /**
     * «Сведения о компании» as Adata returned them (owner 06.12.2026: the report window as in the approved design).
     * Optional: versions published before that day do not have them and stay readable as stored.
     */
    director: person.nullable().optional(),
    founders: z.array(person).max(200).optional(),
    registeredOn: date.nullable().optional(),
    legalForm: z.string().trim().min(1).max(240).nullable().optional(),
    /** Only in versions published before 06.12.2026, when the specialist could add missing values by hand. */
    manualFields: z
      .array(z.string().regex(/^(?:taxRegime|contracts:(?:count|total)|tax:[0-9]{1,4}:(?:tax|payroll|total))$/))
      .max(303)
      .optional(),
  }),
  registries: z.array(registry).max(512),
  taxPayments: z.array(row).max(1000),
  contracts: contract.nullable(),
});
/** Staff-only read overlay; never accepted in a stored publication or publication preview. */
export const staffDiligenceDisplaySchema = portalDiligenceReportSchema.extend({
  staffChecks: z.array(registry.extend({ code: z.string().regex(/^(?:director|founder|beneficiary)\.\d{2}:\d+$/) })).optional(),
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
    report: staffDiligenceDisplaySchema.nullable(),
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
/**
 * Owner 06.12.2026: the report is built from the Adata source only; nobody types its values. A body with `manual`
 * is refused by the server with `diligence_manual_not_accepted` (GEN-08).
 */
export const portalDiligencePublicationSchema = z.strictObject({
  expectedSourceVersion: z.string().min(1).max(120),
});
/** The version that publishing `sourceVersion` would store, built on the server from the source (no `id` yet). */
export const portalDiligencePreviewSchema = z.strictObject({
  sourceVersion: z.string().min(1).max(120),
  report: portalDiligenceReportSchema.omit({ id: true }),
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
export type PortalDiligencePreview = z.output<typeof portalDiligencePreviewSchema>;
