import { z } from 'zod';
import { LOCALES } from './enums.js';

export const STAFF_FORECAST_READER_ROLES = ['director', 'expert', 'administrator'] as const;
export function isStaffForecastReader(role: unknown): role is (typeof STAFF_FORECAST_READER_ROLES)[number] {
  return STAFF_FORECAST_READER_ROLES.some(candidate => candidate === role);
}

const boundSize = z.number().int().min(1).max(100);
const normalizedId = z.uuid().transform((id) => id.toLowerCase());
const optionalId = normalizedId.optional();
const queryNumber = (bounds: z.ZodNumber, digits: RegExp) =>
  z.union([bounds, z.string().regex(digits).transform(Number).pipe(bounds)]);
const querySize = queryNumber(boundSize, /^[0-9]{1,3}$/);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\u0000-\u001f\u007f]*$/)
    .transform((value) => value || undefined)
    .optional();

export const manufacturerForecastQuerySchema = z
  .strictObject({
    locale: z.enum(LOCALES).optional(),
    expectedAccountId: optionalId,
    expectedOrganizationId: optionalId,
    q: optionalText(160),
    commodityId: optionalId,
    subcommodityId: optionalId,
    unitId: optionalId,
    groupId: optionalId,
    typeId: optionalId,
    tnVedPrefix: z
      .string()
      .trim()
      .regex(/^[0-9]{1,10}$/)
      .optional(),
    kpvedPrefix: optionalText(64),
    size: querySize.default(50),
    cursor: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
  })
  .refine(
    (value) =>
      (value.expectedAccountId === undefined) ===
      (value.expectedOrganizationId === undefined),
    {
      path: ['expectedAccountId'],
      message: 'expected_forecast_identity_pair',
    },
  );

const forecastLabel = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1),
});

export const manufacturerForecastOptionsQuerySchema = z
  .strictObject({
    expectedAccountId: normalizedId,
    expectedOrganizationId: normalizedId,
    editionId: optionalId,
    locale: z.enum(LOCALES).optional(),
    dimension: z.enum(['commodity', 'subcommodity', 'unit', 'group', 'type']),
    q: optionalText(160),
    commodityId: optionalId,
    groupId: optionalId,
    cursor: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
    size: querySize.default(25),
  })
  .superRefine((value, context) => {
    if (value.commodityId !== undefined && value.dimension !== 'subcommodity')
      context.addIssue({
        code: 'custom',
        path: ['commodityId'],
        message: 'unexpected_forecast_filter_parent',
      });
    if (value.groupId !== undefined && value.dimension !== 'type')
      context.addIssue({
        code: 'custom',
        path: ['groupId'],
        message: 'unexpected_forecast_filter_parent',
      });
  });

export const manufacturerForecastOptionsSchema = z.strictObject({
  items: z.array(forecastLabel).max(100),
  nextCursor: z.string().nullable(),
});
export type ManufacturerForecastOptions = z.infer<
  typeof manufacturerForecastOptionsSchema
>;

const forecastItem = z.strictObject({
  id: z.uuid(),
  kpvedCode: z.string().nullable(),
  kpvedName: z.string().nullable(),
  tnVedCode: z.string().regex(/^[0-9]{1,10}$/),
  commodity: forecastLabel,
  /** A 2026-12-01 book row has its subcategory as text only, so the identifier is null. */
  subcommodity: forecastLabel.extend({ id: z.uuid().nullable() }),
  description: z.string().min(1),
  unit: forecastLabel,
  totalQuantity: z.string().regex(/^-?[0-9]+(\.[0-9]+)?$/),
  hasApprovedManufacturerClassification: z.boolean(),
});

export const manufacturerForecastPageSchema = z.strictObject({
  edition: z
    .strictObject({
      id: z.uuid(),
      horizonEndYear: z.number().int().min(1000).max(9999),
    })
    .nullable(),
  items: z.array(forecastItem).max(100),
  nextCursor: z.string().nullable(),
});

export type ManufacturerForecastQuery = z.infer<
  typeof manufacturerForecastQuerySchema
>;
export type ManufacturerForecastPage = z.infer<
  typeof manufacturerForecastPageSchema
>;

/** MFR-FORECAST / IMBC-13. Offset refers to an explicit ordering of a sealed edition. */
export const forecastWorkspaceSorts = ['row','group','commodity','subcommodity','description','kpved','kpvedName','tnVed','quantity','unit'] as const;
const ids = z.union([z.string().max(1850).transform(v=>v.split(',')),z.array(normalizedId)]).pipe(z.array(normalizedId).max(50)).optional();
const labels = (max:number,re?:RegExp) => {
  const value=z.string().min(1).max(max).refine(s=>!/[\u0000-\u001f\u007f]/u.test(s)&&(!re||re.test(s)));
  return z.union([value.transform(v=>[v]),z.array(value).max(50)]).optional();
};
export const forecastWorkspaceQuerySchema = z.strictObject({
  layout:z.literal('workspace'),locale:z.enum(LOCALES).optional(),expectedAccountId:normalizedId,expectedOrganizationId:normalizedId,
  q:optionalText(160),tnVedPrefix:z.string().trim().regex(/^[0-9]{1,10}$/).optional(),kpvedPrefix:optionalText(64),
  commodityIds:ids,subcommodityIds:ids,unitIds:ids,groupIds:ids,typeIds:ids,sourceGroup:optionalText(500),sourceGroups:labels(500),kpvedCodes:labels(64),tnVedCodes:labels(10,/^[0-9]{1,10}$/),
  /** Subcategory filter by its shown text (решение IMBC 01.12.2026: a book subcategory is text). */
  subcommodityNames:labels(32767),
  editionId:optionalId,offset:queryNumber(z.number().int().min(0).max(2147483647),/^[0-9]{1,10}$/).default(0),size:querySize.default(10),
  sort:z.enum(forecastWorkspaceSorts).default('row'),direction:z.enum(['asc','desc']).default('asc'),
}).refine(q=>!q.offset||!!q.editionId,{message:'expected_forecast_edition',path:['editionId']});
export const forecastWorkspacePageSchema=z.strictObject({
  edition:z.strictObject({id:z.uuid(),horizonEndYear:z.number().int(),publishedAt:z.iso.datetime()}).nullable(),
  items:z.array(forecastItem.extend({sourceGroup:z.string().nullable(),groups:z.array(forecastLabel),
    /** Russian TN VED name from the reference, in the Russian interface only. */
    tnVedName:z.string().nullable().optional(),
    /** IMBC staff only (решение IMBC 01.12.2026). The manufacturer response has no such key. */
    fpalCode:z.string().nullable().optional()})).max(100),
  total:z.number().int().nonnegative(),offset:z.number().int().nonnegative(),limit:boundSize,
});
export type ForecastWorkspaceQuery=z.infer<typeof forecastWorkspaceQuerySchema>;
export type ForecastWorkspacePage=z.infer<typeof forecastWorkspacePageSchema>;

export const forecastWorkspaceValueDimensions=['source','kpvedCode','tnVedCode','subcommodity','commodity'] as const;
export const forecastWorkspaceValuesQuerySchema=z.strictObject({
  layout:z.literal('workspace').optional(),locale:z.enum(LOCALES).optional(),expectedAccountId:normalizedId,expectedOrganizationId:normalizedId,
  editionId:normalizedId,dimension:z.enum(forecastWorkspaceValueDimensions),q:optionalText(160),
  sourceGroups:labels(500),commodityIds:ids,
  offset:queryNumber(z.number().int().min(0).max(2147483647),/^[0-9]{1,10}$/).default(0),size:querySize.default(30),
});
export const forecastWorkspaceValuesSchema=z.strictObject({items:z.array(z.union([z.string(),forecastLabel])).max(100),total:z.number().int().nonnegative(),offset:z.number().int().nonnegative(),limit:boundSize});
