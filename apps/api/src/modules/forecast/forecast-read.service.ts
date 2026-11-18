import {
  LOCALES,
  manufacturerForecastPageSchema,
  manufacturerForecastQuerySchema,
  type Locale,
  type ManufacturerForecastPage,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException, parseOrThrow } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { DB, type Database } from '../../database/database.module.js';
import {
  boundLockWaits,
  lockWaitExceeded,
  sqlState,
} from '../../database/lock-waits.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import type { AuthUser } from '../auth/auth.types.js';

const route = '/api/v1/forecast';
const accountLocale = z.enum(LOCALES).catch('kk');
const cursorSchema = z.strictObject({
  version: z.literal(1),
  after: z.uuid(),
  context: z.string().regex(/^[0-9a-f]{64}$/),
});
const authoritySchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('profile_verification_required') }),
  z.strictObject({ status: z.literal('nda_unavailable') }),
  z.strictObject({
    status: z.literal('nda_acceptance_required'),
    versionNumber: z.number().int().positive(),
  }),
  z.strictObject({
    status: z.literal('ok'),
    edition: manufacturerForecastPageSchema.shape.edition,
    items: manufacturerForecastPageSchema.shape.items,
    next: cursorSchema.nullable(),
  }),
]);

const message = {
  forbidden: {
    kk: 'Бұл бөлім өндірушілерге ғана қолжетімді.',
    ru: 'Раздел доступен только производителю.',
    en: 'This section is available only to manufacturers.',
  },
  profile_verification_required: {
    kk: 'Бөлім профиль расталғаннан кейін қолжетімді болады.',
    ru: 'Раздел доступен после верификации профиля.',
    en: 'This section is available after your profile is verified.',
  },
  nda_unavailable: {
    kk: 'NDA келісімінің қазіргі нұсқасы қолжетімсіз.',
    ru: 'Текущая версия NDA недоступна.',
    en: 'The current NDA is unavailable.',
  },
  nda_acceptance_required: {
    kk: 'NDA келісімінің қазіргі нұсқасын қабылдаңыз.',
    ru: 'Примите текущую версию NDA.',
    en: 'Accept the current NDA version.',
  },
  forecast_cursor_invalid: {
    kk: 'Бетке өту сілтемесі жарамсыз.',
    ru: 'Недействительная ссылка на страницу.',
    en: 'This page link is invalid.',
  },
  forecast_account_changed: {
    kk: 'Тіркелгі өзгерді. Бетті жаңартыңыз.',
    ru: 'Учётная запись изменилась. Обновите страницу.',
    en: 'The account changed. Refresh the page.',
  },
  forecast_page_changed: {
    kk: 'Болжам немесе сүзгілер өзгерді. Бірінші беттен бастаңыз.',
    ru: 'Прогноз или фильтры изменились. Начните с первой страницы.',
    en: 'The forecast or filters changed. Start from the first page.',
  },
  forecast_busy: {
    kk: 'Болжам уақытша қолжетімсіз. Қайталап көріңіз.',
    ru: 'Прогноз временно недоступен. Повторите попытку.',
    en: 'The forecast is temporarily unavailable. Try again.',
  },
} as const;

const problem = (
  code: keyof typeof message,
  status: number,
  locale: Locale,
  extra?: Record<string, unknown>,
) =>
  new ProblemException(status, code, message[code][locale], undefined, extra);

function readCursor(token: string | undefined, locale: Locale) {
  if (!token) return null;
  try {
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.toString('base64url') !== token) throw new Error('noncanonical');
    return cursorSchema.parse(JSON.parse(bytes.toString('utf8')));
  } catch {
    throw problem('forecast_cursor_invalid', 400, locale);
  }
}

@Injectable()
export class ManufacturerForecastService {
  private readonly logger = new Logger('ManufacturerForecast');

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  private async recordDenial(actor: AuthUser, ip: string | null) {
    try {
      await this.audit.record({
        userId: actor.id,
        organizationId: actor.organizationId,
        action: 'forecast.read',
        objectType: 'route',
        objectId: route,
        outcome: 'denied',
        ip,
      });
    } catch (error) {
      this.logger.error(
        databaseErrorSummary(error) ?? {
          name: error instanceof Error ? error.name : 'unknown',
        },
        'Forecast read denial audit failed',
      );
    }
  }

  async list(
    actor: AuthUser,
    input: unknown,
    ip: string | null = null,
  ): Promise<ManufacturerForecastPage> {
    const query = parseOrThrow(manufacturerForecastQuerySchema, input);
    const locale = query.locale ?? accountLocale.parse(actor.locale);
    const cursor = readCursor(query.cursor, locale);
    try {
      const result = await this.db.transaction(
        async (transaction) => {
          const tx = transaction as unknown as Database;
          await boundLockWaits(tx);
          const { rows } = await tx.execute<{ response: unknown }>(sql`
          select public.forecast_manufacturer_read(
            ${actor.id}::uuid,${actor.organizationId}::uuid,${locale}::text,${query.q ?? null}::text,
            ${query.commodityId ?? null}::uuid,${query.subcommodityId ?? null}::uuid,${query.unitId ?? null}::uuid,
            ${query.groupId ?? null}::uuid,${query.typeId ?? null}::uuid,${query.tnVedPrefix ?? null}::text,
            ${query.kpvedPrefix ?? null}::text,${query.size}::int,${cursor?.after ?? null}::uuid,${cursor?.context ?? null}::text,
            ${query.expectedAccountId ?? null}::uuid,${query.expectedOrganizationId ?? null}::uuid
          ) as response
        `);
          return parseResponse(
            authoritySchema,
            rows[0]?.response,
            'manufacturer forecast',
          );
        },
        { isolationLevel: 'read committed' },
      );

      if (result.status === 'nda_unavailable')
        throw problem(result.status, 503, locale);
      if (
        result.status === 'profile_verification_required' ||
        result.status === 'nda_acceptance_required'
      ) {
        await this.recordDenial(actor, ip);
        throw problem(
          result.status,
          403,
          locale,
          result.status === 'nda_acceptance_required'
            ? { versionNumber: result.versionNumber }
            : undefined,
        );
      }
      return {
        edition: result.edition,
        items: result.items,
        nextCursor: result.next
          ? Buffer.from(JSON.stringify(result.next)).toString('base64url')
          : null,
      };
    } catch (error) {
      const state = sqlState(error);
      if (state === '42501') {
        await this.recordDenial(actor, ip);
        throw problem('forbidden', 403, locale);
      }
      if (state === 'PFR04')
        throw problem('forecast_page_changed', 409, locale);
      if (state === 'PFR05')
        throw problem('forecast_account_changed', 409, locale);
      if (lockWaitExceeded(error) || state === '42883')
        throw problem('forecast_busy', 503, locale);
      throw error;
    }
  }
}
