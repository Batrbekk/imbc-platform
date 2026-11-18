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
  subcommodity: forecastLabel,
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
