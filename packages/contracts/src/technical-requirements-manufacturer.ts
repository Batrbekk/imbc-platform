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
                    // Only the expert in the owning IMBC organization receives the publication label.
                    publication: z.strictObject({ filename:z.string().min(1), uploadedAt:z.iso.datetime({offset:true}) }).optional(),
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

export const TECHNICAL_REQUIREMENTS_MAX_PAGES = 500;
export const TECHNICAL_REQUIREMENTS_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const TECHNICAL_REQUIREMENTS_PAGE_COUNT_HEADER = 'x-imbc-page-count';
export const TECHNICAL_REQUIREMENTS_ZOOMS = ['fit', 'large', 'detail'] as const;
export type TechnicalRequirementsZoom = (typeof TECHNICAL_REQUIREMENTS_ZOOMS)[number];
export const technicalRequirementsPageQuerySchema = z.strictObject({
  expectedAccountId: technicalRequirementsIdSchema,
  expectedOrganizationId: technicalRequirementsIdSchema,
  page: z.number().int().min(1).max(TECHNICAL_REQUIREMENTS_MAX_PAGES),
  zoom: z.enum(TECHNICAL_REQUIREMENTS_ZOOMS),
});

export const TECHNICAL_REQUIREMENTS_STAFF_ROLES = ['expert', 'administrator', 'director'] as const;
export type TechnicalRequirementsStaffRole = (typeof TECHNICAL_REQUIREMENTS_STAFF_ROLES)[number];
export function isTechnicalRequirementsStaffRole(role: unknown): role is TechnicalRequirementsStaffRole {
  return (TECHNICAL_REQUIREMENTS_STAFF_ROLES as readonly unknown[]).includes(role);
}
