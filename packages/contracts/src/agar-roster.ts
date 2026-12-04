import { z } from "zod";
import { AGAR_PROGRAM_STATUSES } from "./catalog.js";

/**
 * Реестр участников программы AGAR/CDP (IMBC-23/24, OP-01; комментарий Специалиста IMBC от 03.12.2026):
 * годовой состав `agar_program_participant` по всем компаниям. Читает право `imbc_records.read` (SME и ГД, GEN-08).
 * Сводка — те же четыре статуса, что в блоке AGAR на «Обзоре».
 */
export const agarRosterQuerySchema = z.strictObject({
  year: z.coerce.number().int().min(2000).max(9999).optional(),
  status: z.enum(AGAR_PROGRAM_STATUSES).optional(),
  q: z.string().trim().max(200).optional(),
  offset: z.coerce.number().int().nonnegative().max(1_000_000).default(0),
  limit: z.coerce.number().int().positive().max(100).default(20),
});
export type AgarRosterQuery = z.infer<typeof agarRosterQuerySchema>;

const count = z.number().int().nonnegative();
export const agarRosterParticipantSchema = z.strictObject({
  profileId: z.uuid(),
  organizationName: z.string(),
  bin: z.string().nullable(),
  year: z.number().int(),
  status: z.enum(AGAR_PROGRAM_STATUSES),
  /** Записи AGAR/CDP по товарам компании (agar_cdp_record): в годовом составе товара нет. */
  records: count,
  /** Компания видна операторам в каталоге (опубликована и без красного результата DD, OPR-01). */
  catalogued: z.boolean(),
  updatedAt: z.iso.datetime(),
});
export type AgarRosterParticipant = z.infer<typeof agarRosterParticipantSchema>;

export const agarRosterPageSchema = z.strictObject({
  year: z.number().int(),
  /** Годы, по которым загружен состав, по убыванию. */
  years: z.array(z.number().int()),
  /** Сводка по выбранному году и поиску, без фильтра статуса: клик по статусу фильтрует. */
  counts: z.strictObject({
    under_assessment: count,
    recommendations_issued: count,
    in_implementation: count,
    ceased: count,
  }),
  summaryTotal: count,
  items: z.array(agarRosterParticipantSchema).max(100),
  total: count,
  offset: count,
  limit: z.number().int().positive().max(100),
});
export type AgarRosterPage = z.infer<typeof agarRosterPageSchema>;
