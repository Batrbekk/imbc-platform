import { z } from 'zod';
import { catalogFilterFields, catalogProductMatchSchema, validateCatalogRanges } from './catalog.js';

const format = z.enum(['csv', 'xlsx']);
const period = z.enum(['daily', 'weekly', 'monthly']);
const pauseReason = z.enum(['user', 'inactive_account']);
const name = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}]+$/u);
// Keep the scheduled-filter contract aligned with the durable PostgreSQL execution allowlist.
const { register: _register, productTier3: _productTier3, agarYear: _agarYear, agarStatus: _agarStatus, ...scheduledFilterFields } = catalogFilterFields;
const { page: _page, pageSize: _pageSize, ...savedFilterFields } = scheduledFilterFields;

const strictCatalogFilters = z.strictObject(scheduledFilterFields).superRefine(validateCatalogRanges);
export const savedExportFilterSchema = z.strictObject(savedFilterFields)
  .superRefine((filter, context) => validateCatalogRanges({ ...filter, page: 1, pageSize: 25 }, context));

const identityFields = { expectedAccountId: z.uuid(), expectedOrganizationId: z.uuid() };
export const exportSubscriptionIdentitySchema = z.strictObject(identityFields);
/** The web always supplies both; existing signed-in callers can request an owned file by receipt id. */
export const exportSubscriptionDownloadQuerySchema = z.union([exportSubscriptionIdentitySchema, z.strictObject({}).transform(() => undefined)]);
export type ExportSubscriptionIdentity = z.infer<typeof exportSubscriptionIdentitySchema>;

export const createExportSubscriptionSchema = z.strictObject({
  ...identityFields,
  operationId: z.uuid(),
  // OPR-04: older clients omit the rule; their subscriptions keep independent product facets.
  groupAndType: catalogProductMatchSchema.optional(),
  name,
  filters: strictCatalogFilters,
  format,
  period,
}).transform(({ filters: { page: _p, pageSize: _s, ...search }, ...data }, context) => {
  const canonical: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(search)) {
    if (Array.isArray(value)) {
      if (value.length) canonical[field] = [...new Set<string | number>(value)].sort();
    } else if (value !== undefined && (typeof value !== 'string' || value.trim())) {
      canonical[field] = value;
    }
  }
  if (Object.values(canonical).some(value => Array.isArray(value)
    && (value.length > 100 || value.some(item => typeof item === 'string' && !/^[^\p{Cc}]+$/u.test(item))))
    || (typeof canonical.q === 'string' && /\p{Cc}/u.test(canonical.q))) {
    context.addIssue({ code: 'custom', path: ['filters'], message: 'Invalid saved catalog filters' });
    return z.NEVER;
  }
  return { ...data, filters: savedExportFilterSchema.parse(canonical) };
});

export const exportSubscriptionStateSchema = z.strictObject({
  ...identityFields, state: z.enum(['active', 'paused']),
});
const pageFields = {
  ...identityFields,
  after: z.uuid().optional(),
  size: z.coerce.number().int().min(1).max(100).default(25),
};
export const exportSubscriptionPageQuerySchema = z.strictObject(pageFields);
export const exportSubscriptionListQuerySchema = z.strictObject({
  ...pageFields,
  archived: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
});

const timestamp = z.iso.datetime();
export const exportSubscriptionSchema = z.strictObject({
  id: z.uuid(), name, filters: savedExportFilterSchema, format, period,
  state: z.enum(['active', 'paused', 'deleted']), pauseReason: pauseReason.nullable(),
  createdAt: timestamp, nextRunAt: timestamp.nullable(),
});
export const exportSubscriptionPageSchema = z.strictObject({
  items: z.array(exportSubscriptionSchema), next: z.uuid().nullable(),
});
export const exportSubscriptionRunSchema = z.strictObject({
  id: z.uuid(), scheduledFor: timestamp, ranAt: timestamp,
  outcome: z.enum(['success', 'failure']),
  rowCount: z.number().int().nonnegative().nullable(),
  file: z.strictObject({ id: z.uuid(), expiresAt: timestamp }).nullable(),
  error: z.enum(['catalog_unavailable', 'render_failed', 'storage_unavailable']).nullable(),
});
export const exportSubscriptionRunsSchema = z.strictObject({
  items: z.array(exportSubscriptionRunSchema), next: z.uuid().nullable(),
});
export type ExportSubscription = z.infer<typeof exportSubscriptionSchema>;
export type ExportSubscriptionRun = z.infer<typeof exportSubscriptionRunSchema>;
