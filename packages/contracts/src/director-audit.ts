import { z } from 'zod';
import { ROLES } from './enums.js';
export const DIRECTOR_AUDIT_CATEGORIES = [
  'access',
  'profiles',
  'inquiries',
  'localization',
  'documents',
  'exports',
  'integration',
  'administration',
  'forecast',
  'diligence',
  'surveys',
  'catalog',
  'other',
] as const;
export const DIRECTOR_AUDIT_RESULTS = ['success', 'denied', 'failed', 'other'] as const;
const id = z.uuid(),
  role = z.enum(ROLES),
  cat = z.enum(DIRECTOR_AUDIT_CATEGORIES),
  outcome = z.enum(DIRECTOR_AUDIT_RESULTS),
  code = z.string().regex(/^[a-z][a-z0-9_.-]{0,95}$/),
  idLabel = z.string().max(160),
  label = z.string().max(512);
const array = <T extends z.ZodType<string>>(t: T) =>
  z
    .union([t, z.array(t).max(100)])
    .transform((a) => [...new Set(Array.isArray(a) ? a : [a])])
    .default([]);
const filters = z.strictObject({
  q: z.string().trim().max(200).default(''),
  roles: array(z.enum([...ROLES, 'unknown'])),
  actions: array(code),
  categories: array(cat),
  results: array(outcome),
  userId: id.optional(),
  organizationId: id.optional(),
  objectType: code.optional(),
  objectId: idLabel.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  sort: z.enum(['recent', 'oldest', 'person', 'object']).default('recent'),
});
const dateOrder = (v: { from?: string; to?: string }) => !v.from || !v.to || v.from <= v.to;
export const directorAuditExportQuerySchema = filters.refine(dateOrder, { path: ['to'] });
export const directorAuditQuerySchema = filters
  .extend({
    offset: z.coerce.number().int().min(0).max(10000000).default(0),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .refine(dateOrder, { path: ['to'] });
export const directorAuditEventSchema = z.strictObject({
  id,
  at: z.iso.datetime({ offset: true }),
  action: code,
  category: cat,
  result: outcome,
  actor: z.strictObject({
    userId: id.nullable(),
    organizationId: id.nullable(),
    name: label.nullable(),
    organizationName: label.nullable(),
    role: role.nullable(),
    identitySource: z.enum(['event', 'identifiers']),
  }),
  object: z.strictObject({ type: code, id: idLabel.nullable() }),
});
export const directorAuditDetailSchema = directorAuditEventSchema.extend({
  changes: z.array(
    z.strictObject({ field: code, before: z.string().max(96).nullable(), after: z.string().max(96).nullable() }),
  ),
});
const count = z.int().nonnegative();
export const directorAuditPageSchema = z.strictObject({
  items: z.array(directorAuditEventSchema).max(100),
  total: count,
  offset: count,
  limit: z.int().positive(),
  summary: z.strictObject({
    entries: count,
    success: count,
    denied: count,
    failed: count,
    users: count,
    organizations: count,
  }),
  facets: z.strictObject({
    roles: z.array(z.enum([...ROLES, 'unknown'])),
    actions: z.array(code),
    categories: z.array(cat),
    results: z.array(outcome),
  }),
});
export type DirectorAuditEvent = z.output<typeof directorAuditEventSchema>;
export type DirectorAuditPage = z.output<typeof directorAuditPageSchema>;
export type DirectorAuditDetail = z.output<typeof directorAuditDetailSchema>;
export type DirectorAuditFilters = z.output<typeof directorAuditExportQuerySchema>;
