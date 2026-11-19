import { lpsPlannedLaunchSchema } from '@imbc/contracts';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { ProblemException } from '../../common/problem.js';
import type { OriginalRow, SourceKind } from './workbook.js';

const label = z.string().trim().min(1).max(10000),
  nullable = label.nullable().default(null),
  uuid = z.uuid(),
  ids = z.array(uuid).max(100).default([]);
const key = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/);
const phone = z.string().regex(/^\+[1-9][0-9]{6,14}( ext\. [0-9]+)?$/);
const date = z.iso.date();
const decimal = z
  .string()
  .regex(/^\d+(?:\.\d{1,12})?$/)
  .max(60);
const contact = z.strictObject({
  fullName: nullable,
  roleTitle: nullable,
  emails: z.array(z.email().toLowerCase()).max(50).default([]),
  phones: z.array(phone).max(50).default([]),
  focal: z.boolean().default(false),
});
const site = z.strictObject({
  scopeKey: key,
  address: label,
  city: nullable,
  regionId: uuid.nullable().default(null),
  confirmedProduction: z.literal(true),
});
const company = z.strictObject({
  bin: z.string().regex(/^\d{12}$/),
  legalName: label,
  nameEn: nullable,
  companyEmail: z.email().toLowerCase().nullable().default(null),
  loginEmail: z.email().toLowerCase().nullable().default(null),
  loginEmailDecision: label.nullable().default(null),
  companyPhone: phone.nullable().default(null),
  website: z.url().nullable().default(null),
  registerRegistered: z.boolean().nullable().default(null),
  registerIncludedOn: date.nullable().default(null),
  sites: z.array(site).max(100).default([]),
  contacts: z.array(contact).max(100).default([]),
});
const code = z.strictObject({
  code: z.string().regex(/^\d[\d.]{1,19}$/),
  entryId: uuid.nullable().default(null),
  sourceName: nullable,
});
const agar = z
  .strictObject({
    kind: z.enum(['agar', 'cdp']),
    status: z.enum([
      'shortlisted',
      'visit_done',
      'technical_assessment_done',
      'report_issued',
      'recommendations_in_progress',
      'recommendation_issued',
      'paused',
      'discontinued',
    ]),
    executionPercent: z
      .string()
      .regex(/^(?:100(?:\.0{1,2})?|[0-9]{1,2}(?:\.[0-9]{1,2})?)$/)
      .nullable()
      .default(null),
    executionScaleDecision: label.nullable().default(null),
    productScopeDecision: label,
    comment: nullable,
  })
  .refine((a) => a.executionPercent === null || a.executionScaleDecision !== null);
const product = z.strictObject({
  scopeKey: key,
  nameEn: nullable,
  nameRu: nullable,
  commodityTypeId: uuid.nullable().default(null),
  tnved: code.nullable().default(null),
  kpved: z.array(code).max(100).default([]),
  siteScopeKey: key.nullable().default(null),
  programmeId: uuid.nullable().default(null),
  priorityId: uuid.nullable().default(null),
  agar: agar.nullable().default(null),
});
const engagement = z.strictObject({
  receiptConfirmed: z.boolean().nullable().default(null),
  response: z.enum(['interested', 'not_interested']).nullable().default(null),
  summary: nullable,
  readyForSiteVisit: z.boolean().nullable().default(null),
  addedYear: z.number().int().min(1).max(9999).nullable().default(null),
  folderUrl: z.url().nullable().default(null),
  sourceEntryIds: ids,
  eoiDates: z.array(date).max(200).default([]),
});
const survey = z
  .strictObject({
    scopeKey: key,
    visitStartedOn: date,
    visitEndedOn: date.nullable().default(null),
    result: z.enum(['yes', 'no']),
    fileReference: key.nullable().default(null),
    comment: nullable,
  })
  .refine((s) => s.visitEndedOn === null || s.visitEndedOn >= s.visitStartedOn);
const manufacturer = z.strictObject({
  company,
  products: z.array(product).min(1).max(100),
  engagement: engagement.nullable().default(null),
  notes: z
    .array(
      z.strictObject({
        scopeKey: key,
        kind: z.enum(['general', 'legacy_ranking', 'registry_review', 'migration_context']),
        body: label,
      }),
    )
    .max(100)
    .default([]),
  surveys: z.array(survey).max(100).default([]),
  cooperationOperatorIds: ids,
  identityDecision: label,
  certificates: z
    .array(
      z.strictObject({
        scopeKey: key,
        group: z.enum(['company', 'product', 'other']),
        typeId: uuid.nullable().default(null),
        customTypeName: nullable,
        productScopeKeys: z.array(key).max(100).default([]),
      }),
    )
    .max(100)
    .default([]),
});
const lps = z.strictObject({
  companyKey: key,
  companyName: label,
  countryIds: ids,
  scopeKey: key,
  scopeDescription: label,
  sourceTypeId: uuid,
  statusId: uuid,
  commodityTypeIds: ids,
  locations: z
    .array(
      z
        .strictObject({ city: nullable, regionId: uuid.nullable().default(null) })
        .refine((l) => l.city !== null || l.regionId !== null),
    )
    .max(100)
    .default([]),
  contacts: z
    .array(contact.omit({ focal: true }))
    .max(100)
    .default([]),
  plannedLaunch: nullable.pipe(lpsPlannedLaunchSchema),
  comment: nullable,
  lastUpdatedOn: date.nullable().default(null),
  investmentAllocation: decimal.nullable().default(null),
  jobsAllocation: z.number().int().min(0).max(2147483647).nullable().default(null),
});
export const rowPlanSchema = z.strictObject({
  outcome: z.enum(['imported', 'flagged', 'rejected']),
  reason: label,
  columnDecisions: z
    .array(
      z.strictObject({
        column: z.string().regex(/^[A-Z]{1,2}$/),
        disposition: z.enum(['mapped', 'unresolved', 'metadata', 'empty']),
        reason: label,
      }),
    )
    .min(19)
    .max(38),
  evidenceCells: z
    .array(z.string().regex(/^[A-Z]+[1-9][0-9]*$/))
    .min(1)
    .max(38),
  manufacturer: manufacturer.nullable().default(null),
  lps: z.array(lps).max(100).default([]),
  measureDecision: z.enum(['allocated', 'unresolved']).nullable().default(null),
});
// A saved decision is hashed in its stored form. Require the already-approved
// representation here; only the input schema may normalize a new decision.
const storedLaunchSchema = z
  .string()
  .min(1)
  .max(10000)
  .nullable()
  .superRefine((value, ctx) => {
    const canonical = lpsPlannedLaunchSchema.safeParse(value);
    if (!canonical.success || canonical.data !== value)
      ctx.addIssue({ code: 'custom', message: 'planned_launch_format' });
  })
  .default(null);
export const storedRowPlanSchema = rowPlanSchema.extend({
  lps: z.array(lps.extend({ plannedLaunch: storedLaunchSchema })).max(100).default([]),
});
export type RowPlan = z.infer<typeof rowPlanSchema>;
export type ManufacturerPlan = z.infer<typeof manufacturer>;
export type LpsPlan = z.infer<typeof lps>;
export type ResolvedRow = { id: string; row: number; raw: OriginalRow; resolutionId: string; plan: RowPlan };
export const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = (code: string) => new ProblemException(409, code, 'План миграции требует разрешения SME.');
const comparableDecimal = (value: string) =>
  value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
function sourceDecimal(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const match = /^(\d+)(?:\.(\d*))?(?:[Ee]([+-]?\d+))?$/.exec(value);
  if (!match) return null;
  const exponent = Number(match[3] ?? 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) return null;
  const digits = match[1]! + (match[2] ?? ''),
    point = match[1]!.length + exponent;
  if (point <= 0) return '0.' + '0'.repeat(-point) + digits;
  if (point >= digits.length) return digits + '0'.repeat(point - digits.length);
  return digits.slice(0, point) + '.' + digits.slice(point);
}
export function addDecimal(values: string[]): string {
  const scale = Math.max(0, ...values.map((v) => (v.split('.')[1] ?? '').length));
  const sum = values
    .reduce((s, v) => {
      const [a, b = ''] = v.split('.');
      return s + BigInt(a! + b.padEnd(scale, '0'));
    }, 0n)
    .toString()
    .padStart(scale + 1, '0');
  return scale ? sum.slice(0, -scale) + '.' + sum.slice(-scale) : sum;
}
/** Explicit source attribution and approved scopes, never positional pairing or code-only deduplication. */
export function validateRowPlan(kind: SourceKind, raw: OriginalRow, plan: RowPlan) {
  const columns = Array.from({ length: kind === 'manufacturer' ? 38 : 19 }, (_, i) =>
    i < 26 ? String.fromCharCode(65 + i) : 'A' + String.fromCharCode(65 + i - 26),
  );
  if (
    new Set(plan.columnDecisions.map((d) => d.column)).size !== columns.length ||
    plan.columnDecisions.length !== columns.length ||
    plan.columnDecisions.some((d) => !columns.includes(d.column))
  )
    throw invalid('migration_column_inventory');
  for (const decision of plan.columnDecisions) {
    const cell = raw.cells.find((c) => c.address === decision.column + raw.row);
    if (decision.disposition === 'empty' && cell?.value !== undefined && cell.value !== null && cell.value !== '')
      throw invalid('migration_nonempty_column_omitted');
    if (decision.disposition === 'metadata' && decision.column !== 'A')
      throw invalid('migration_business_column_omitted');
  }
  if (plan.outcome === 'imported' && plan.columnDecisions.some((d) => d.disposition === 'unresolved'))
    throw invalid('migration_unresolved_outcome');
  const available = new Set(raw.cells.map((c) => c.address));
  if (plan.evidenceCells.some((c) => !available.has(c))) throw invalid('migration_evidence_scope');
  if (plan.outcome === 'rejected') {
    if (plan.manufacturer !== null || plan.lps.length) throw invalid('migration_rejected_target');
    return;
  }
  if (kind === 'manufacturer') {
    if (!plan.manufacturer || plan.lps.length) throw invalid('migration_kind_scope');
    if (new Set(plan.manufacturer.products.map((p) => p.scopeKey)).size !== plan.manufacturer.products.length)
      throw invalid('migration_product_duplicate');
    if (plan.manufacturer.company.contacts.filter((c) => c.focal).length > 1)
      throw invalid('migration_focal_ambiguous');
    const company = plan.manufacturer.company;
    if (
      company.loginEmail !== null &&
      (!company.loginEmailDecision ||
        ![company.companyEmail, ...company.contacts.flatMap((c) => c.emails)].includes(company.loginEmail))
    )
      throw invalid('migration_login_email_unresolved');
    const sites = new Set(plan.manufacturer.company.sites.map((s) => s.scopeKey));
    if (plan.manufacturer.products.some((p) => p.siteScopeKey !== null && !sites.has(p.siteScopeKey)))
      throw invalid('migration_site_scope');
    const products = new Set(plan.manufacturer.products.map((p) => p.scopeKey));
    if (plan.manufacturer.certificates.some((c) => c.productScopeKeys.some((k) => !products.has(k))))
      throw invalid('migration_certificate_product_scope');
  } else {
    if (plan.manufacturer !== null || !plan.lps.length || plan.measureDecision === null)
      throw invalid('migration_kind_scope');
    if (new Set(plan.lps.map((p) => p.companyKey + ':' + p.scopeKey)).size !== plan.lps.length)
      throw invalid('migration_lps_duplicate');
    if (
      plan.measureDecision === 'unresolved' &&
      plan.lps.some((p) => p.investmentAllocation !== null || p.jobsAllocation !== null)
    )
      throw invalid('migration_measure_unresolved');
    if (plan.measureDecision === 'allocated') {
      for (const [column, values] of [
        ['K', plan.lps.map((p) => p.investmentAllocation)],
        ['L', plan.lps.map((p) => (p.jobsAllocation === null ? null : String(p.jobsAllocation)))],
      ] as const) {
        const cell = raw.cells.find((c) => c.address === column + raw.row),
          source = sourceDecimal(cell?.numericLexical);
        if (source === null) {
          if (values.some((v) => v !== null)) throw invalid('migration_measure_source_unknown');
        } else if (
          !values.some((v) => v !== null) ||
          comparableDecimal(addDecimal(values.filter((v): v is string => v !== null))) !==
            comparableDecimal(addDecimal([source]))
        )
          throw invalid('migration_measure_not_conserved');
      }
    }
  }
}
export function validateResolvedRows(kind: SourceKind, rows: ResolvedRow[]) {
  const companies = new Map<string, string>(),
    targets = new Map<string, string>();
  for (const r of rows) {
    validateRowPlan(kind, r.raw, r.plan);
    if (r.plan.outcome === 'rejected') continue;
    if (kind === 'manufacturer') {
      const p = r.plan.manufacturer!,
        companyKey = p.company.bin,
        digest = sha(p.company);
      if (companies.has(companyKey) && companies.get(companyKey) !== digest)
        throw invalid('migration_company_conflict');
      companies.set(companyKey, digest);
      for (const product of p.products) {
        const target = companyKey + ':' + product.scopeKey,
          d = sha(product);
        if (targets.has(target) && targets.get(target) !== d) throw invalid('migration_product_conflict');
        targets.set(target, d);
      }
    } else
      for (const p of r.plan.lps) {
        const digest = sha({ name: p.companyName, countryIds: p.countryIds });
        if (companies.has(p.companyKey) && companies.get(p.companyKey) !== digest)
          throw invalid('migration_company_conflict');
        companies.set(p.companyKey, digest);
        const target = p.companyKey + ':' + p.scopeKey,
          d = sha({ ...p, investmentAllocation: null, jobsAllocation: null });
        if (targets.has(target) && targets.get(target) !== d) throw invalid('migration_lps_scope_conflict');
        targets.set(target, d);
      }
  }
}
