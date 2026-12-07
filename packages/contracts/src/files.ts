import { z } from 'zod';
import { ALLOWED_FILE_TYPES, MAX_FILE_BYTES } from './enums.js';
import { POLICY_DATA_CLASSES } from './policy-actions.js';

/**
 * Файлы платформы (DATA-05, DATA-06, GEN-09). Значения — перечисления DBML `file_purpose`,
 * `data_class` (порядок тот же); типы PostgreSQL строятся из этих констант.
 */

/**
 * Назначение файла: по нему решается, кто его читает (GEN-09). Compatibility names remain during expand:
 * conformity_certificate means a held certificate.product, and production_photo also covers equipment photos.
 */
export const FILE_PURPOSES = [
  'organisation_chart',
  'cv',
  'unified_register_extract',
  'conformity_certificate',
  'production_photo',
  'certificate_file',
  'document_file',
  'site_survey_report',
  'due_diligence_report',
  'enhanced_due_diligence_report',
  'operator_visit_file',
  'technical_requirements',
  'agar_cdp_report',
  'organisation_chart_sample',
  'export',
  'company_logo',
  'forecast_commodity_pdf',
  'lps_project_attachment',
] as const;
export type FilePurpose = (typeof FILE_PURPOSES)[number];

/** Класс данных v1.4: A — реестр, B — производитель, C — IMBC, D — оператор, E — администрирование, F — прогноз, G — LPS. */
export const DATA_CLASSES = POLICY_DATA_CLASSES;
export type DataClass = (typeof DATA_CLASSES)[number];

/**
 * Файлы секций профиля производителя (класс `b_manufacturer`): назначения, на которые ссылаются
 * таблицы профиля DBML v1.4 — `products_section`, `personnel_org_chart`, `personnel_cv`,
 * `production_photo`, `equipment_item`, `certificate`, `document`. Product-certificate links reuse the
 * certificate identity; they do not attach another file to product_line.
 */
export const MANUFACTURER_FILE_PURPOSES = [
  'organisation_chart',
  'cv',
  'unified_register_extract',
  'conformity_certificate',
  'production_photo',
  'certificate_file',
  'document_file',
  'company_logo',
] as const satisfies readonly FilePurpose[];
export type ManufacturerFilePurpose = (typeof MANUFACTURER_FILE_PURPOSES)[number];

/** Тип файла, который принимает платформа (DATA-06): PDF, JPG, PNG, DOCX, XLSX. */
export type AllowedMediaType = keyof typeof ALLOWED_FILE_TYPES;

export const isAllowedMediaType = (value: string): value is AllowedMediaType =>
  Object.hasOwn(ALLOWED_FILE_TYPES, value);

/**
 * Расширение имени соответствует типу по содержимому (DATA-06): без учёта регистра, `jpeg` — то же, что `jpg`.
 * Расширение — часть имени после последней точки; имя без точки или с точкой в конце не совпадает ни с чем.
 */
export function fileExtensionMatches(name: string, mediaType: AllowedMediaType): boolean {
  const dot = name.lastIndexOf('.');
  if (dot === -1) return false;
  const extension = name.slice(dot + 1).toLowerCase();
  return (extension === 'jpeg' ? 'jpg' : extension) === ALLOWED_FILE_TYPES[mediaType];
}

/**
 * Номер версии в `GET /api/v1/files/:id/content?version=`: целое от 1, без знака и дробей.
 * Без него выбирается последняя разрешённая версия: для frozen-владельца только из снимка отправки.
 */
export const fileContentQuerySchema = z
  .object({
    version: z
      .string()
      .regex(/^[1-9]\d{0,8}$/)
      .transform(Number)
      .optional(),
  })
  .strict();
export type FileContentQuery = z.infer<typeof fileContentQuerySchema>;

/** ADM-11: current sample metadata. The service activates a completed upload atomically. */
export const orgChartSampleFileSchema = z.strictObject({
  fileId: z.uuid(),
  originalName: z.string(),
  byteSize: z.number().int(),
  mediaType: z.string(),
  uploadedAt: z.iso.datetime(),
  contentAvailable: z.boolean(),
});
export type OrgChartSampleFile = z.infer<typeof orgChartSampleFileSchema>;

/** GET returns only the current sample; no pending/latest branch exists. */
export const orgChartSampleStateSchema = z.strictObject({
  current: orgChartSampleFileSchema.nullable(),
});
export type OrgChartSampleState = z.infer<typeof orgChartSampleStateSchema>;

/** POST — 201: completed upload, already the current sample. */
export const orgChartSampleUploadSchema = z.strictObject({
  upload: orgChartSampleFileSchema.extend({
    contentAvailable: z.literal(true),
    byteSize: z.number().int().positive().max(MAX_FILE_BYTES),
  }),
});
export type OrgChartSampleUpload = z.infer<typeof orgChartSampleUploadSchema>;

/**
 * `GET /api/v1/org-chart-sample/current` — текущий образец для производителя (MAN-19): только то, что нужно
 * для ссылки «Скачать» (`/api/v1/org-chart-sample/current/content`). Без id файла, истории
 * и загрузившего. Текущего нет — `null`.
 */
export const orgChartSampleCurrentSchema = z
  .object({
    current: z
      .object({
        originalName: z.string(),
        byteSize: z.number().int(),
        mediaType: z.string(),
        uploadedAt: z.iso.datetime(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type OrgChartSampleCurrent = z.infer<typeof orgChartSampleCurrentSchema>;

/** File problems: storage transport errors remain distinct from proven missing or corrupt exact bytes. */
export const FILE_PROBLEM_CODES = [
  'validation',
  'unauthenticated',
  'mfa_required',
  'responsibility_required',
  'initial_nda_required',
  'forbidden',
  'bad_origin',
  'not_found',
  'file_missing',
  'file_empty',
  'file_too_large',
  'file_type_not_allowed',
  'file_type_mismatch',
  'file_structure_unsupported',
  'file_encrypted',
  'file_too_complex',
  'file_has_attachments',
  'upload_busy',
  'upload_parallel_limit',
  'file_content_unavailable',
  'file_content_corrupt',
  'storage_unavailable',
  'busy',
  'internal',
] as const;
export type FileProblemCode = (typeof FILE_PROBLEM_CODES)[number];
