import {
  LOCALES,forecastWorkspaceValuesQuerySchema,forecastWorkspaceValuesSchema,forecastWorkspaceQuerySchema,forecastWorkspacePageSchema,type ForecastWorkspacePage,
  isStaffForecastReader,
  manufacturerForecastOptionsQuerySchema,
  manufacturerForecastOptionsSchema,
  manufacturerForecastPageSchema,
  manufacturerForecastQuerySchema,
  type Locale,
  type ManufacturerForecastOptions,
  type ManufacturerForecastPage,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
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

const readers = {
  manufacturer: {
    path: '/api/v1/forecast',
    lines: sql`public.forecast_manufacturer_read`,
    options: sql`public.forecast_manufacturer_options`,
  },
  director: {
    path: '/api/v1/imbc/forecast',
    lines: sql`public.forecast_director_read`,
    options: sql`public.forecast_director_options`,
  },
  expert: {
    path: '/api/v1/imbc/forecast',
    lines: sql`public.forecast_expert_read`,
    options: sql`public.forecast_expert_options`,
  },
  administrator: {
    path: '/api/v1/imbc/forecast',
    lines: sql`public.forecast_administrator_read`,
    options: sql`public.forecast_administrator_options`,
  },
} as const;
type Reader = 'manufacturer' | 'staff';
const viewerFor = (reader: Reader, actor: AuthUser) =>
  reader === 'manufacturer' ? readers.manufacturer
    : isStaffForecastReader(actor.role) && actor.organizationType === 'imbc' ? readers[actor.role] : undefined;
const accountLocale = z.enum(LOCALES).catch('kk');
const cursorSchema = z.strictObject({
  version: z.literal(1),
  after: z.uuid(),
  context: z.string().regex(/^[0-9a-f]{64}$/),
});
const gate = [
  z.strictObject({ status: z.literal('profile_verification_required') }),
  z.strictObject({ status: z.literal('nda_unavailable') }),
  z.strictObject({
    status: z.literal('nda_acceptance_required'),
    versionNumber: z.number().int().positive(),
  }),
] as const;
const authoritySchema = z.discriminatedUnion('status', [
  ...gate,
  z.strictObject({
    status: z.literal('ok'),
    edition: manufacturerForecastPageSchema.shape.edition,
    items: manufacturerForecastPageSchema.shape.items,
    next: cursorSchema.nullable(),
  }),
]);

const optionsAuthoritySchema = z.discriminatedUnion('status', [
  ...gate,
  z.strictObject({
    status: z.literal('ok'),
    items: manufacturerForecastOptionsSchema.shape.items,
    next: cursorSchema.nullable(),
  }),
]);
const gridAuthoritySchema=z.discriminatedUnion('status',[...gate,forecastWorkspacePageSchema.extend({status:z.literal('ok')})]);
const valueAuthoritySchema=z.discriminatedUnion('status',[...gate,forecastWorkspaceValuesSchema.extend({status:z.literal('ok')})]);
type ForecastOutcome = z.infer<typeof valueAuthoritySchema> | z.infer<typeof gridAuthoritySchema> | 
  z.infer<typeof authoritySchema> | z.infer<typeof optionsAuthoritySchema>;

const message = {
  forbidden: {
    kk: 'Бұл бөлімді ашуға рұқсатыңыз жоқ.',
    ru: 'У вас нет доступа к этому разделу.',
    en: 'You do not have access to this section.',
  },
  forecast_identity_required: {
    kk: 'Тіркелгіні тексеру үшін бетті жаңартыңыз.',
    ru: 'Обновите страницу, чтобы проверить учётную запись.',
    en: 'Refresh the page to check your account.',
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
  forecast_filter_parent_invalid: {
    kk: 'Таңдалған санат бұл болжамда жоқ.',
    ru: 'Выбранной категории нет в этом прогнозе.',
    en: 'The selected category is not in this forecast.',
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

  private async recordDenial(actor: AuthUser, ip: string | null, path: string) {
    try {
      await this.audit.record({
        userId: actor.id,
        organizationId: actor.organizationId,
        action: 'forecast.read',
        objectType: 'route',
        objectId: path,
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
    reader: Reader = 'manufacturer',
  ): Promise<ManufacturerForecastPage> {
    const query = parseOrThrow(manufacturerForecastQuerySchema, input);
    const locale = query.locale ?? accountLocale.parse(actor.locale);
    if (reader === 'staff' && (!query.expectedAccountId || !query.expectedOrganizationId))
      throw problem('forecast_identity_required', 400, locale);
    const viewer = viewerFor(reader, actor);
    if (!viewer) {
      await this.recordDenial(actor, ip, readers.director.path);
      throw problem('forbidden', 403, locale);
    }
    const cursor = readCursor(query.cursor, locale);
    const result = await this.read(
      actor,
      ip,
      locale,
      viewer.path,
      authoritySchema,
      sql`
          select ${viewer.lines}(
            ${actor.id}::uuid,${actor.organizationId}::uuid,${locale}::text,${query.q ?? null}::text,
            ${query.commodityId ?? null}::uuid,${query.subcommodityId ?? null}::uuid,${query.unitId ?? null}::uuid,
            ${query.groupId ?? null}::uuid,${query.typeId ?? null}::uuid,${query.tnVedPrefix ?? null}::text,
            ${query.kpvedPrefix ?? null}::text,${query.size}::int,${cursor?.after ?? null}::uuid,${cursor?.context ?? null}::text,
            ${query.expectedAccountId ?? null}::uuid,${query.expectedOrganizationId ?? null}::uuid
          ) as response
        `,
    );
    return {
      edition: result.edition,
      items: result.items,
      nextCursor: result.next
        ? Buffer.from(JSON.stringify(result.next)).toString('base64url')
        : null,
    };
  }

  async workspace(actor:AuthUser,input:unknown,ip:string|null=null,reader:Reader='manufacturer'):Promise<ForecastWorkspacePage>{
    const query=parseOrThrow(forecastWorkspaceQuerySchema,input);
    const locale=query.locale??accountLocale.parse(actor.locale), viewer=viewerFor(reader,actor);
    if(!viewer || (reader==='manufacturer'&&actor.role!=='manufacturer')) {
      await this.recordDenial(actor,ip,reader==='manufacturer'?readers.manufacturer.path:readers.director.path);
      throw problem('forbidden',403,locale);
    }
    const result=await this.read(actor,ip,locale,viewer.path,gridAuthoritySchema,sql`
      select public.forecast_workspace_read(${actor.role},${actor.id}::uuid,${actor.organizationId}::uuid,${locale},${JSON.stringify(query)}::jsonb) as response`);
    const {status:_status,...page}=result;
    return page;
  }

  async workspaceValues(actor:AuthUser,input:unknown,ip:string|null=null,reader:Reader='manufacturer'){
    const query=parseOrThrow(forecastWorkspaceValuesQuerySchema,input),locale=query.locale??accountLocale.parse(actor.locale),viewer=viewerFor(reader,actor);
    if(!viewer||(reader==='manufacturer'&&actor.role!=='manufacturer')){await this.recordDenial(actor,ip,reader==='manufacturer'?readers.manufacturer.path:readers.director.path);throw problem('forbidden',403,locale);}
    const result=await this.read(actor,ip,locale,viewer.path+'/workspace-values',valueAuthoritySchema,sql`select public.forecast_workspace_values(${actor.role},${actor.id}::uuid,${actor.organizationId}::uuid,${locale},${JSON.stringify(query)}::jsonb) as response`);
    const {status:_status,...page}=result;return page;
  }
  async options(
    actor: AuthUser,
    input: unknown,
    ip: string | null = null,
    reader: Reader = 'manufacturer',
  ): Promise<ManufacturerForecastOptions> {
    const query = parseOrThrow(manufacturerForecastOptionsQuerySchema, input);
    const locale = query.locale ?? accountLocale.parse(actor.locale);
    const viewer = viewerFor(reader, actor);
    if (!viewer) {
      await this.recordDenial(actor, ip, `${readers.director.path}/options`);
      throw problem('forbidden', 403, locale);
    }
    const cursor = readCursor(query.cursor, locale);
    const result = await this.read(
      actor,
      ip,
      locale,
      `${viewer.path}/options`,
      optionsAuthoritySchema,
      sql`
      select ${viewer.options}(
        ${actor.id}::uuid,${actor.organizationId}::uuid,
        ${query.expectedAccountId}::uuid,${query.expectedOrganizationId}::uuid,
        ${locale}::text,${query.editionId ?? null}::uuid,${query.dimension}::text,${query.q ?? null}::text,
        ${query.commodityId ?? null}::uuid,${query.groupId ?? null}::uuid,${query.size}::int,
        ${cursor?.after ?? null}::uuid,${cursor?.context ?? null}::text
      ) as response
    `,
    );
    return {
      items: result.items,
      nextCursor: result.next
        ? Buffer.from(JSON.stringify(result.next)).toString('base64url')
        : null,
    };
  }

  private async read<T extends ForecastOutcome>(
    actor: AuthUser,
    ip: string | null,
    locale: Locale,
    path: string,
    resultSchema: z.ZodType<T>,
    statement: SQL,
  ): Promise<Extract<T, { status: 'ok' }>> {
    try {
      const result = await this.db.transaction(
        async (transaction) => {
          const tx = transaction as unknown as Database;
          await boundLockWaits(tx);
          const { rows } = await tx.execute<{ response: unknown }>(statement);
          return parseResponse(
            resultSchema,
            rows[0]?.response,
            'published forecast',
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
        await this.recordDenial(actor, ip, path);
        throw problem(
          result.status,
          403,
          locale,
          result.status === 'nda_acceptance_required'
            ? { versionNumber: result.versionNumber }
            : undefined,
        );
      }
      return result as Extract<T, { status: 'ok' }>;
    } catch (error) {
      const state = sqlState(error);
      if (state === '42501') {
        await this.recordDenial(actor, ip, path);
        throw problem('forbidden', 403, locale);
      }
      if (state === 'PFR04')
        throw problem('forecast_page_changed', 409, locale);
      if (state === 'PFR05')
        throw problem('forecast_account_changed', 409, locale);
      if (state === 'PFR06')
        throw problem('forecast_filter_parent_invalid', 400, locale);
      if (lockWaitExceeded(error) || state === '42883')
        throw problem('forecast_busy', 503, locale);
      throw error;
    }
  }
}
