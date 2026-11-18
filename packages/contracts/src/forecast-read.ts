import { z } from 'zod';
import { LOCALES } from './enums.js';

const boundSize = z.number().int().min(1).max(100);
const optionalId = z
  .uuid()
  .transform((id) => id.toLowerCase())
  .optional();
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
    size: z
      .union([
        boundSize,
        z
          .string()
          .regex(/^[0-9]{1,3}$/)
          .transform(Number)
          .pipe(boundSize),
      ])
      .default(50),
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
