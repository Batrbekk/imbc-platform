import { existsSync } from 'node:fs';
import { ROLES } from '@imbc/contracts';
import { z } from 'zod';

export const DEFAULT_SESSION_COOKIE_NAME = '__Host-imbc-session';

const developmentOtpAccounts = z
  .string()
  .default('[]')
  .transform((value, context) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'Fixed OTP accounts must be a valid JSON array' });
      return z.NEVER;
    }
  })
  .pipe(
    z.array(
      z
        .object({
          id: z.uuid().transform((value) => value.toLowerCase()),
          role: z.enum(ROLES),
        })
        .strict(),
    ),
  );

/** Конфигурация из переменных окружения; невалидная конфигурация останавливает старт. */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** Runtime optimization mode is independent of the explicitly selected deployment tier. */
    DEPLOYMENT_ENV: z.enum(['development', 'production']).default('production'),
    DEV_FIXED_OTP_ENABLED: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    DEV_FIXED_OTP_USER_ID: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z
        .uuid()
        .transform((value) => value.toLowerCase())
        .optional(),
    ),
    DEV_FIXED_OTP_ACCOUNTS: developmentOtpAccounts,
    PORT: z.coerce.number().int().default(3001),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    /** Роль процесса из одного образа: api (HTTP) или worker (очередь и расписание). */
    PROCESS_ROLE: z.enum(['api', 'worker']).default('api'),
    WORKER_HEALTH_PORT: z.coerce.number().int().default(3002),

    /** Публичный адрес платформы, например https://imbc.example.kz. */
    PUBLIC_URL: z.url(),

    DATABASE_URL: z.string().min(1),
    DATABASE_POOL_MAX: z.coerce.number().int().default(20),
    PGBOSS_SCHEMA: z.string().default('pgboss'),

    VALKEY_URL: z.string().default('redis://valkey:6379'),

    S3_ENDPOINT: z.url(),
    S3_REGION: z.string().default('us-east-1'),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    S3_BUCKET_FILES: z.string().default('imbc-files'),
    S3_BUCKET_EXPORTS: z.string().default('imbc-exports'),
    // Only a local Unix socket. The renderer never receives platform credentials or a storage URL.
    TECHNICAL_REQUIREMENTS_RENDERER_SOCKET: z.preprocess(
      (value) => value === '' ? undefined : value,
      z.string().max(100).regex(/^\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.sock$/u).optional(),
    ),

    /** Публичный issuer OIDC (как его видит браузер). */
    OIDC_ISSUER: z.url(),
    /** Внутренний адрес того же провайдера для запросов сервер-сервер (в compose — http://keycloak:8080). */
    OIDC_INTERNAL_URL: z.url().optional(),
    OIDC_CLIENT_ID: z.string().default('imbc-bff'),
    OIDC_CLIENT_SECRET: z.string().min(1),
    /** Сервисный клиент для Keycloak Admin API (регистрация, приглашения, required actions). */
    KEYCLOAK_ADMIN_CLIENT_ID: z.string().default('imbc-admin-api'),
    KEYCLOAK_ADMIN_CLIENT_SECRET: z.string().min(1),
    KEYCLOAK_REALM: z.string().default('imbc'),

    SESSION_COOKIE_NAME: z.string().default(DEFAULT_SESSION_COOKIE_NAME),
    DEVICE_COOKIE_NAME: z.string().default('__Host-imbc-device'),
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    SESSION_SECRET: z.string().min(32),

    /** Места занимаются до чтения файла в память: максимум 25 МБ на загрузку (DATA-06, NFR-09). */
    UPLOAD_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
    UPLOAD_CONCURRENCY_PER_ACCOUNT: z.coerce.number().int().min(1).max(8).default(2),

    SMTP_URL: z.string().default('smtp://mailpit:1025'),
    MAIL_FROM: z.string().default('IMBC Platform <no-reply@imbc.local>'),

    /**
     * Токен Adata из менеджера секретов (EXT-02, NFR-10). Нет значения или одни пробелы — коннектор выключен:
     * ошибка конфигурации остановила бы весь worker, в том числе отзыв сеансов при смене пароля.
     */
    ADATA_API_TOKEN: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.string().trim().min(1).max(512).optional(),
    ),
    /**
     * Наша граница квоты Adata за период (IMBC-07: 3 000 БИН в месяц); 0 — не запрашивать. Больше договорных
     * 3 000 — ошибка конфигурации; пустая строка — значение по умолчанию (иначе '' стало бы 0).
     */
    ADATA_MONTHLY_LIMIT: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.coerce.number().int().min(0).max(3000).default(3000),
    ),
    // Opt-in only for automatic imports and renewals; the existing interactive paths are independent.
    ADATA_AUTOMATIC_DISPATCH_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    // Решение владельца 30.11.2026: квартальный прогон Adata по всем компаниям (IMBC-07). Opt-in, по умолчанию выключен;
    // на стенде не включается сам. API читает флаг только для показа на вкладке интеграций.
    ADATA_QUARTERLY_SYNC_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    /**
     * Реальный реестр e-Ondiris (EXT-02, MAN-25; решение владельца 06.12.2026): суточный обход БИН производителей
     * и чтение при создании профиля. Читает только worker. Opt-in: без явного true — DisabledEOndirisFeedConnector.
     */
    E_ONDIRIS_ENABLED: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    /** Публичный адрес registry-front без авторизации; пустая строка — адрес по умолчанию (NFR-10: секрета нет). */
    E_ONDIRIS_BASE_URL: z.preprocess(
      (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
      z.url({ protocol: /^https?$/ }).default('https://e-ondiris.gov.kz/awp-api/registry-front'),
    ),
  })
  .superRefine((env, context) => {
    const ids = new Set<string>();
    for (const [index, account] of env.DEV_FIXED_OTP_ACCOUNTS.entries()) {
      if (ids.has(account.id))
        context.addIssue({
          code: 'custom',
          path: ['DEV_FIXED_OTP_ACCOUNTS', index, 'id'],
          message: 'Fixed OTP accounts must not contain duplicate UUIDs',
        });
      if (account.id === env.DEV_FIXED_OTP_USER_ID)
        context.addIssue({
          code: 'custom',
          path: ['DEV_FIXED_OTP_ACCOUNTS', index, 'id'],
          message: 'Fixed OTP account UUID must not also appear in the legacy administrator setting',
        });
      ids.add(account.id);
    }
    if (!env.DEV_FIXED_OTP_ENABLED) return;
    if (env.DEPLOYMENT_ENV !== 'development')
      context.addIssue({
        code: 'custom',
        path: ['DEPLOYMENT_ENV'],
        message: 'Fixed test OTP requires the development deployment tier',
      });
    if (!env.DEV_FIXED_OTP_USER_ID && env.DEV_FIXED_OTP_ACCOUNTS.length === 0)
      context.addIssue({
        code: 'custom',
        path: ['DEV_FIXED_OTP_ACCOUNTS'],
        message: 'Fixed test OTP requires at least one immutable account target',
      });
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // `pnpm dev` на хосте: переменные из apps/api/.env. В контейнерах файла нет — всё приходит из окружения.
  if (source === process.env && source.NODE_ENV !== 'production' && existsSync('.env')) process.loadEnvFile('.env');
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Некорректная конфигурация окружения:\n${issues}`);
  }
  const env = parsed.data;
  // Префикс __Host- браузер принимает только у Secure-cookie: на http-стенде он снимается автоматически.
  if (!env.COOKIE_SECURE) {
    env.SESSION_COOKIE_NAME = env.SESSION_COOKIE_NAME.replace(/^__Host-/, '');
    env.DEVICE_COOKIE_NAME = env.DEVICE_COOKIE_NAME.replace(/^__Host-/, '');
  }
  return env;
}

export const ENV = Symbol('ENV');
