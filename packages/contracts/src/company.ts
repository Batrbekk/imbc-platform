import { z } from 'zod';
import { COMMODITY_GROUPS, PROFILE_TIERS, UPDATE_STATUSES } from './enums.js';
import { diligencePublicSummarySchema } from './diligence.js';
import { siteSurveyCurrentReportSchema } from './site-survey.js';
import { catalogTier3ProductsSchema } from './agar-cdp.js';

/** Контактное лицо компании (focal point). Видят роли с `focal_point.read`, наблюдатель — нет (GEN-13). */
export const companyContactSchema = z.object({
  fullName: z.string(),
  position: z.string(),
  email: z.string(),
  phone: z.string(),
});
export type CompanyContact = z.infer<typeof companyContactSchema>;

/** Форма jsonb catalog_visible.card — seed пишет её, сервис разбирает safeParse, иначе поля пустые. */
export const companyCardDataSchema = z.object({
  companyPhone: z.string().nullable(),
  companyEmail: z.string().nullable(),
  focalPoint: companyContactSchema.nullable(),
  /** Legacy cards may predate this summary; no DD result, checks or reports are public. */
  diligence: diligencePublicSummarySchema.optional(),
});
export type CompanyCardData = z.infer<typeof companyCardDataSchema>;

/**
 * Страница компании из каталога, только для чтения (OPR-09, OPR-10, OPR-11). Поля — из проекции
 * catalog_visible; IMBC-записей, заметок и ожидающих значений в ней нет (OPR-12).
 * Ключа `focalPoint` нет в ответе роли без `focal_point.read` (GEN-13).
 */
export const companyPageSchema = z.object({
  profileId: z.uuid(),
  bin: z.string(),
  nameEn: z.string(),
  nameRu: z.string(),
  region: z.string(),
  commodityGroups: z.array(z.enum(COMMODITY_GROUPS)),
  tnvedCodes: z.array(z.string()),
  mainTnved: z.string().nullable(),
  headcountTotal: z.number().int().nullable(),
  /** certificate_types с датой из certificates_valid_until. */
  certificates: z.array(z.object({ type: z.string(), validUntil: z.iso.date().nullable() })),
  siteSurveyed: z.boolean(),
  tier: z.enum(PROFILE_TIERS),
  unifiedRegister: z.boolean(),
  worksWithCount: z.number().int().min(0).max(3),
  updateStatus: z.enum(UPDATE_STATUSES),
  pendingChanges: z.boolean(),
  verifiedAt: z.string(),
  /** Телефон и email компании из префилла — видит и наблюдатель (GEN-13). */
  companyPhone: z.string().nullable(),
  companyEmail: z.string().nullable(),
  focalPoint: companyContactSchema.nullable().optional(),
  diligence: diligencePublicSummarySchema.optional(),
  /** OPR-10/GEN-13: exact current signed report and dates; no Class C comment, result or history. */
  siteSurvey: siteSurveyCurrentReportSchema.nullable().optional(),
  /**
   * OPR-10, решение 06.12.2026: у профиля есть хотя бы одна запись обследования IMBC (любой результат и срок).
   * Без дат, результата и комментария — только чтобы шапка различала «не проводилось» и «нет действующего».
   * Нет ключа — старый сервер; интерфейс показывает «нет действующего».
   */
  siteSurveyRecorded: z.boolean().optional(),
  /** Operator-only exact current qualifying product names/IDs. Observers omit the entire key. */
  tier3Products: catalogTier3ProductsSchema.optional(),
});
export type CompanyPage = z.infer<typeof companyPageSchema>;
