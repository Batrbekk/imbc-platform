import { z } from 'zod';
import { adminIntegrationStatus } from './admin-portal.js';

/**
 * Решение владельца 30.11.2026 (delta v1.4): синхронизация Adata и e-Ondiris у администратора — ручной запуск по
 * одной компании и квартальный автоматический прогон по всем компаниям (IMBC-07, EXT-02). Ответы без ответа
 * Adata, токена и контактов: только состояние, время и код отказа.
 */
const at = z.iso.datetime();
const count = z.int().nonnegative();

/** Состояние последней попытки Adata компании; `none` — попыток ещё не было. */
export const ADMIN_SYNC_ADATA_STATES = [
  'none',
  'queued',
  'polling',
  'received',
  'unavailable',
  'not_configured',
  'quota_exhausted',
] as const;
/** Повторное применение локальной копии e-Ondiris к профилю; `no_source` — копии по этому БИН нет. */
export const ADMIN_SYNC_E_ONDIRIS_STATES = ['no_source', 'pending', 'applied', 'deferred', 'ambiguous', 'no_profile'] as const;

export const adminCompanySyncSchema = z.strictObject({
  profileId: z.uuid(),
  /** Пока попытка Adata в очереди или опрашивается, второй запуск не ставится. */
  running: z.boolean(),
  adata: z.strictObject({
    state: z.enum(ADMIN_SYNC_ADATA_STATES),
    requestedAt: at.nullable(),
    completedAt: at.nullable(),
    /** Код отказа Adata (`adata.client.ts`), без текста ответа и адреса. */
    failure: z.string().regex(/^[a-z_]{1,40}$/).nullable(),
  }),
  eOndiris: z.strictObject({
    state: z.enum(ADMIN_SYNC_E_ONDIRIS_STATES),
    observedAt: at.nullable(),
    lastAttemptAt: at.nullable(),
  }),
  /** Последний ручной запуск администратора по этой компании. */
  lastRequestedAt: at.nullable(),
});
export type AdminCompanySync = z.infer<typeof adminCompanySyncSchema>;

/** Квартальный прогон Adata по всем компаниям: остаток сверх квоты переносится на следующие такты. */
export const adminQuarterlyRunSchema = z.strictObject({
  quarterStart: z.iso.date(),
  startedAt: at,
  completedAt: at.nullable(),
  dispatched: count,
  remaining: count,
});

export const adminIntegrationsSchema = z.strictObject({
  asOf: at,
  integrations: z.tuple([
    adminIntegrationStatus.extend({ provider: z.literal('adata') }),
    adminIntegrationStatus.extend({ provider: z.literal('e_ondiris') }),
  ]),
  quarterly: z.strictObject({
    /** Флаг окружения `ADATA_QUARTERLY_SYNC_ENABLED`; по умолчанию выключен. */
    enabled: z.boolean(),
    lastRun: adminQuarterlyRunSchema.nullable(),
    /** Начало следующего календарного квартала по Asia/Almaty. */
    nextRunAt: at,
  }),
  allowance: z.strictObject({ periodStart: z.iso.date(), used: count, limit: count }),
});
export type AdminIntegrations = z.infer<typeof adminIntegrationsSchema>;
