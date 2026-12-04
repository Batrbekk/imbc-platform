import { z } from 'zod';

/**
 * «Оценка IMBC» (IMBC Assessment) — просьба IMBC от 03.12.2026 (Excel IMBC, строка B12), решение команды 05.12.2026:
 * Специалист IMBC ставит заводу оценку в процентах в записи обследования площадки; «Обзор» показывает, сколько заводов
 * в каждом из пяти диапазонов. Отменяет для этой оценки IMBC-06 / MIG-09 («без ранга и балла»): delta v1.4.
 *
 * Параметры, которые меняют ответы IMBC (вопросы Ермеку), собраны здесь и в команде импорта
 * (`apps/api/src/modules/initial-import/imbc-assessment-workbook.ts`):
 * - границы диапазонов — `IMBC_ASSESSMENT_BOUNDARY`;
 * - какая колонка книги — оценка и как брать её у завода с несколькими значениями — параметры команды.
 */

/** Пять диапазонов по 20 процентных пунктов. Ключ — в адресе «Обзора» и каталога (`assessment=20-40`). */
export const IMBC_ASSESSMENT_BANDS = [
  { key: '0-20', from: 0, to: 20 },
  { key: '20-40', from: 20, to: 40 },
  { key: '40-60', from: 40, to: 60 },
  { key: '60-80', from: 60, to: 80 },
  { key: '80-100', from: 80, to: 100 },
] as const;
export const IMBC_ASSESSMENT_BAND_KEYS = IMBC_ASSESSMENT_BANDS.map((band) => band.key) as [
  '0-20',
  '20-40',
  '40-60',
  '60-80',
  '80-100',
];
export type ImbcAssessmentBand = (typeof IMBC_ASSESSMENT_BAND_KEYS)[number];

/**
 * Правило границ (вопрос IMBC). `lower` — граница относится к верхнему диапазону: [0,20), [20,40), [40,60), [60,80),
 * [80,100] — 20 % это «20–40». `upper` — к нижнему: [0,20], (20,40], (40,60], (60,80], (80,100] — 20 % это «0–20».
 * Одно место: по нему считает сервер (счётчики и отбор), по нему же интерфейс подписывает диапазоны.
 */
export const IMBC_ASSESSMENT_BOUNDARIES = ['lower', 'upper'] as const;
export type ImbcAssessmentBoundary = (typeof IMBC_ASSESSMENT_BOUNDARIES)[number];
export const IMBC_ASSESSMENT_BOUNDARY: ImbcAssessmentBoundary = 'lower';

/** Диапазон оценки по правилу границ. Значение вне 0–100 — ошибка вызывающего. */
export function imbcAssessmentBand(
  percent: number,
  boundary: ImbcAssessmentBoundary = IMBC_ASSESSMENT_BOUNDARY,
): ImbcAssessmentBand {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new RangeError('assessment_out_of_range');
  const band = IMBC_ASSESSMENT_BANDS.find(({ from, to }) =>
    boundary === 'lower' ? percent >= from && (percent < to || to === 100) : (percent > from || from === 0) && percent <= to,
  );
  return band!.key;
}

/** Целое или с одной десятой, от 0 до 100 включительно (значение формы — число, без знака %). */
export const imbcAssessmentPercentSchema = z
  .number()
  .min(0)
  .max(100)
  .refine((value) => Math.abs(Math.round(value * 10) - value * 10) < 1e-6, { message: 'assessment_one_decimal' })
  .transform((value) => Math.round(value * 10) / 10);

/** Откуда оценка: запись Специалиста IMBC при обследовании или историческая из книги аналитика (MIG-09). */
export const IMBC_ASSESSMENT_SOURCES = ['expert', 'analyst_workbook'] as const;
export type ImbcAssessmentSource = (typeof IMBC_ASSESSMENT_SOURCES)[number];

const day = z.iso.date();
/**
 * Текущая оценка компании (вид `imbc_assessment_current`, 0122): оценка последнего по дате визита обследования, у
 * которого она есть. Только для ролей с `imbc_assessment.read` (SME, ГД, Администратор IMBC).
 */
export const imbcAssessmentCurrentSchema = z.strictObject({
  percent: z.number().min(0).max(100),
  band: z.enum(IMBC_ASSESSMENT_BAND_KEYS),
  visitOn: day.nullable(),
  source: z.enum(IMBC_ASSESSMENT_SOURCES),
  surveyRecordId: z.uuid().nullable(),
});
export type ImbcAssessmentCurrent = z.infer<typeof imbcAssessmentCurrentSchema>;
export const imbcAssessmentReadSchema = z.strictObject({
  profileId: z.uuid(),
  current: imbcAssessmentCurrentSchema.nullable(),
});
export type ImbcAssessmentRead = z.infer<typeof imbcAssessmentReadSchema>;

const count = z.number().int().min(0);
/**
 * Блок «Оценка IMBC» на «Обзоре»: число заводов текущей выборки в каждом диапазоне, без самих оценок. Видят все роли
 * с «Обзором»; отбор по диапазону — только роли с `imbc_assessment.filter`.
 */
export const imbcAssessmentDistributionSchema = z.object({
  /** Заводы выборки с оценкой. */
  assessed: count,
  bands: z.object({
    '0-20': count,
    '20-40': count,
    '40-60': count,
    '60-80': count,
    '80-100': count,
  }),
});
export type ImbcAssessmentDistribution = z.infer<typeof imbcAssessmentDistributionSchema>;
