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

/**
 * Решение владельца 06.12.2026: кнопка «Запустить синхронизацию» Adata во вкладке интеграций — проверка всех компаний
 * разом (IMBC-07, EXT-02). Предпросмотр и запуск считают одно и то же: компании с действительным БИН, не удалённые и
 * не в архиве, без попытки Adata в очереди или в работе. В проверку идёт не больше свободной квоты периода.
 */
export const adminAdataBulkSyncPreviewSchema = z.strictObject({
  /** Компании, которые можно проверить сейчас, без учёта квоты. */
  eligible: count,
  /** Signed short-lived consent for this actor, current quota and exact ordered scope. */
  confirmation: z.string().regex(/^\d{10,14}\.[a-f0-9]{64}$/),
  /** Столько попыток поставит запуск: `min(eligible, remaining)`. */
  willQueue: count,
  /** Свободная квота периода до запуска: лимит минус списанное и минус уже стоящие в очереди запросы. */
  remaining: count,
  limit: count,
  /** Списано в текущем периоде (`adata_allowance`). */
  used: count,
});
export type AdminAdataBulkSyncPreview = z.infer<typeof adminAdataBulkSyncPreviewSchema>;

/** Однократное намерение: возвращаем число и подпись снимка; устаревшие состав или квота дают 409. */
export const adminAdataBulkSyncInputSchema = z.strictObject({ expectedCount: z.int().positive().max(1_000_000), confirmation: adminAdataBulkSyncPreviewSchema.shape.confirmation });
export type AdminAdataBulkSyncInput = z.infer<typeof adminAdataBulkSyncInputSchema>;

export const adminAdataBulkSyncResultSchema = z.strictObject({
  /** Поставлено попыток в очередь Adata. */
  queued: count,
  /** Свободная квота периода после запуска. */
  remaining: count,
  limit: count,
  used: count,
  /** Повтор с тем же Idempotency-Key: ответ первого запуска, новых задач нет. */
  replayed: z.boolean(),
});
export type AdminAdataBulkSyncResult = z.infer<typeof adminAdataBulkSyncResultSchema>;
