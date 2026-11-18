import { z } from 'zod';
import { LOCALES } from './enums.js';
import { technicalRequirementsIdSchema, technicalRequirementsKindSchema } from './technical-requirements.js';

const cursor = z
  .string()
  .max(320)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u);

export const manufacturerTechnicalRequirementsQuerySchema = z.strictObject({
  expectedAccountId: technicalRequirementsIdSchema,
  expectedOrganizationId: technicalRequirementsIdSchema,
  groupId: technicalRequirementsIdSchema.optional(),
  locale: z.enum(LOCALES).optional(),
  size: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/u)
    .transform(Number)
    .pipe(z.number().int().max(100))
    .prefault('50'),
  cursor: cursor.optional(),
});

export const manufacturerTechnicalRequirementsPageSchema = z.strictObject({
  groups: z
    .array(
      z.strictObject({
        id: technicalRequirementsIdSchema,
        label: z.string().min(1),
        products: z
          .array(
            z.strictObject({
              id: technicalRequirementsIdSchema,
              label: z.string().min(1).max(240),
              files: z
                .array(
                  z.strictObject({
                    id: technicalRequirementsIdSchema,
                    kind: technicalRequirementsKindSchema,
                  }),
                )
                .max(2),
            }),
          )
          .min(1)
          .max(100),
      }),
    )
    .max(100),
  nextCursor: cursor.nullable(),
});

export type ManufacturerTechnicalRequirementsPage = z.infer<typeof manufacturerTechnicalRequirementsPageSchema>;
