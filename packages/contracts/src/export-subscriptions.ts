import { z } from 'zod';
import { catalogFilterFields, catalogProductMatchSchema, validateCatalogRanges } from './catalog.js';

const format = z.enum(['csv', 'xlsx']);
const period = z.enum(['daily', 'weekly', 'monthly']);
const pauseReason = z.enum(['user', 'inactive_account']);
const name = z.string().trim().min(1).max(120).regex(/^[^\p{Cc}]+$/u);
// P1-07 (аудит 02.12.2026), OPR-15: подписка сохраняет текущий поиск каталога — тот же набор фильтров, что у поиска и
// разовой выгрузки, включая Tier 3 продукции, AGAR и «Проверку Adata». Не входят только фильтры сотрудников IMBC
// (register, profileStatus): подписки — у Оператора. Список совпадает с допустимыми ключами PostgreSQL (миграция 0117).
// OP-02: направление сортировки (`dir`) — свойство показа каталога, не выборки: в подписки и выгрузки рабочего места оно не
// входит (порядок файла от сортировки не зависит, ключи PostgreSQL прежние — NFR-06).
const { register: _register, profileStatus: _profileStatus, dir: _dir, ...scheduledFilterFields } = catalogFilterFields;
const { page: _page, pageSize: _pageSize, ...savedFilterFields } = scheduledFilterFields;

type RegistryPair = { eondiris?: 'yes' | 'no'; unifiedRegister?: boolean };
/** Both catalogue predicates match the identical unified_register column. Contradictory conditions cannot be saved as one. */
export const exportRegistryConsistent = (filter: RegistryPair) => filter.eondiris === undefined || filter.unifiedRegister === undefined ||
  filter.unifiedRegister === (filter.eondiris === 'yes');
const registryIssue = { path: ['eondiris'], message: 'Conflicting registry conditions' };
function storeRegistry<T extends RegistryPair>(filters: T): T {
  if (filters.eondiris === undefined) return filters;
  const next = { ...filters, unifiedRegister: filters.eondiris === 'yes' };
  delete next.eondiris;
  return next;
}
// Keep the persisted selection readable by the previous strict clients and by the previous scheduled-job runner.
const strictCatalogFilters = z.strictObject(scheduledFilterFields).superRefine(validateCatalogRanges)
  .refine(exportRegistryConsistent, registryIssue).transform(storeRegistry);
export const savedExportFilterSchema = z.strictObject(savedFilterFields)
  .superRefine((filter, context) => validateCatalogRanges({ ...filter, page: 1, pageSize: 25 }, context))
  .refine(exportRegistryConsistent, registryIssue).transform(storeRegistry);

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

// OP-06: the versioned workspace shape is deliberately separate from the original strict response.
const filterLabels=z.record(z.string(),z.record(z.string(),z.string())).optional();
export const portalSubscriptionViewSchema = exportSubscriptionSchema.extend({
  version:z.int().positive(), groupAndType:catalogProductMatchSchema,filterLabels,
});
const portalName = name.max(100);
const settingsFields = { ...identityFields, operationId:z.uuid(), name:portalName, filters:strictCatalogFilters, format, period };
export const portalSubscriptionEditSchema = z.strictObject({...settingsFields,expectedVersion:z.int().positive()})
  .transform(({expectedVersion,...input}) => {
    const canonical=createExportSubscriptionSchema.parse(input);
    return {...canonical,expectedVersion};
  });

// P1-07: разовая выгрузка рабочего места принимает ту же выборку, что каталог, в том числе «Проверку Adata».
const { page:_opPage,pageSize:_opSize,dir:_opDir,...facetFields }=catalogFilterFields;
const streamedSelection = z.strictObject(facetFields).superRefine((filter,ctx)=>validateCatalogRanges({...filter,page:1,pageSize:25},ctx));
const fullSelection = streamedSelection.refine(exportRegistryConsistent, registryIssue).transform(storeRegistry);
export const portalOnDemandExportSchema = z.strictObject({...identityFields,operationId:z.uuid(),name:portalName,format,filters:fullSelection});
const queryBase={...identityFields,lang:z.enum(['kk','ru','en']).default('kk'),q:z.string().trim().max(200).default(''),order:z.enum(['asc','desc']).default('desc'),
  offset:z.coerce.number().int().min(0).max(2_000_000).default(0),limit:z.coerce.number().int().min(1).max(100).default(10)};
const many=<T extends z.ZodType<string>>(item:T)=>z.union([item,z.array(item).max(12)]).optional().transform(x=>x===undefined?[]:Array.isArray(x)?[...new Set(x)]:[x]);
export const portalSubscriptionListQuerySchema=z.strictObject({...queryBase,format:many(format),period:many(period),
  state:many(z.enum(['active','paused'])),sort:z.enum(['name','createdOn','period','format','state']).default('createdOn')});
const jobState=z.enum(['ready','delivered','failed','processing','unavailable']);
export const portalExportHistoryQuerySchema=z.strictObject({...queryBase,format:many(format),state:many(jobState),
  from:z.iso.date().optional(),to:z.iso.date().optional(),sort:z.enum(['date','name','count','format','status']).default('date')})
  .refine(x=>!x.from||!x.to||x.from<=x.to,'Invalid date interval');
const jobFields={id:z.uuid(),name:z.string().min(1).max(120),source:z.enum(['once','scheduled']),format,
  createdAt:timestamp,filterLabels,rowCount:z.int().nonnegative().nullable(),fileId:z.uuid().nullable(),expiresAt:timestamp.nullable()};
// Streamed receipts preserve the actual search. Unlike reusable saved selections, a past search
// may have deliberately combined contradictory conditions and returned zero rows.
export const portalExportJobSchema=z.union([
  z.strictObject({...jobFields,state:z.literal('delivered'),source:z.literal('once'),filters:streamedSelection,
    rowCount:z.int().nonnegative(),fileId:z.null(),expiresAt:z.null()}),
  z.strictObject({...jobFields,state:z.enum(['ready','failed','processing','unavailable']),filters:fullSelection})
    .refine(x=>x.state==='ready'?!!x.fileId&&!!x.expiresAt&&x.rowCount!==null:x.fileId===null,'Invalid export receipt'),
]);
const bounds={total:z.int().nonnegative(),unfilteredTotal:z.int().nonnegative(),asOf:timestamp};
export const portalSubscriptionPageSchema=z.strictObject({...bounds,items:z.array(portalSubscriptionViewSchema).max(100)});
export const portalExportHistorySchema=z.strictObject({...bounds,items:z.array(portalExportJobSchema).max(100)});
export type PortalSubscriptionView=z.output<typeof portalSubscriptionViewSchema>;
export type PortalExportJob=z.output<typeof portalExportJobSchema>;
export type PortalExportSelection=z.output<typeof fullSelection>;
