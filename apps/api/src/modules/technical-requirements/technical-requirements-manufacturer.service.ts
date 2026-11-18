import { createHmac } from 'node:crypto';
import {
  LOCALES,
  MAX_FILE_BYTES,
  manufacturerTechnicalRequirementsPageSchema,
  manufacturerTechnicalRequirementsQuerySchema,
  technicalRequirementsIdSchema,
  technicalRequirementsKindSchema,
  TECHNICAL_REQUIREMENTS_STAFF_ROLES,
  type Locale,
  type ManufacturerTechnicalRequirementsPage,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded, sqlState } from '../../database/lock-waits.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import type { AuthUser } from '../auth/auth.types.js';
import { sign, unsign } from '../auth/crypto.js';
import type { TechnicalRequirementsReader } from './technical-requirements-session.js';

const readers = {
  manufacturer: {
    list: sql`public.technical_requirements_manufacturer_list`,
    render: sql`public.technical_requirements_manufacturer_render_binding`,
    route: '/api/v1/technical-requirements',
    bindingAction: 'technical_requirements.render_binding',
    cursorPurpose: 'imbc:technical-requirements-cursor:v1',
  },
  staff: {
    list: sql`public.technical_requirements_staff_list`,
    render: sql`public.technical_requirements_staff_render_binding`,
    route: '/api/v1/staff/technical-requirements',
    bindingAction: 'technical_requirements.staff.render_binding',
    cursorPurpose: 'imbc:technical-requirements-staff-cursor:v1',
  },
} as const;
const accountLocale = z.enum(LOCALES).catch('kk');
const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const id = technicalRequirementsIdSchema;
const cursorSchema = z.strictObject({ version: z.literal(1), after: id, context: digest });
const renderInputSchema = z.strictObject({
  expectedAccountId: id,
  expectedOrganizationId: id,
  productId: id,
  documentId: id,
});
const commonBindingSchema = z.strictObject({
  accountId: id,
  organizationId: id,
  productId: id,
  ownerId: id,
  documentId: id,
  kind: technicalRequirementsKindSchema,
  fileObjectId: id,
  fileVersionId: id,
  byteSize: z.number().int().positive().max(MAX_FILE_BYTES),
  checksum: digest,
});
const manufacturerBindingSchema = commonBindingSchema.extend({ profileId: id, ndaVersionId: id });
const staffBindingSchema = commonBindingSchema.extend({ staffRole: z.enum(TECHNICAL_REQUIREMENTS_STAFF_ROLES) });
const bindingSchema = z.union([manufacturerBindingSchema, staffBindingSchema]);
type RenderBindingInput = z.infer<typeof renderInputSchema>;
/** Internal only. This is a pinned identity, not a URL or bearer permission. */
export type TechnicalRequirementsRenderBinding = Readonly<z.infer<typeof bindingSchema>>;

export function requirementsStaffForbidden(actor: AuthUser) {
  const title = {
    kk: 'Бөлім тиісті рұқсаты бар IMBC қызметкерлеріне ғана қолжетімді.',
    ru: 'Раздел доступен только сотрудникам IMBC с соответствующим правом.',
    en: 'This section is available only to authorized IMBC staff.',
  };
  return new ProblemException(403, 'forbidden', title[accountLocale.parse(actor.locale)]);
}

const gate = [
  z.strictObject({ status: z.literal('profile_verification_required') }),
  z.strictObject({ status: z.literal('nda_unavailable') }),
  z.strictObject({ status: z.literal('nda_acceptance_required'), versionNumber: z.number().int().positive() }),
] as const;
const catalogResult = z.discriminatedUnion('status', [
  ...gate,
  z.strictObject({
    status: z.literal('ok'),
    groups: manufacturerTechnicalRequirementsPageSchema.shape.groups,
    next: cursorSchema.nullable(),
  }),
]);
const renderResult = z.discriminatedUnion('status', [
  ...gate,
  z.strictObject({ status: z.literal('document_unavailable') }),
  z.strictObject({ status: z.literal('ok'), binding: bindingSchema }),
]);
type Outcome = z.infer<typeof catalogResult> | z.infer<typeof renderResult>;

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
  technical_requirements_query_invalid: {
    kk: 'Техникалық талаптар сұрауының параметрлерін тексеріңіз.',
    ru: 'Проверьте параметры запроса технических требований.',
    en: 'Check the technical requirements query parameters.',
  },
  technical_requirements_cursor_invalid: {
    kk: 'Бетке өту сілтемесі жарамсыз.',
    ru: 'Недействительная ссылка на страницу.',
    en: 'This page link is invalid.',
  },
  technical_requirements_account_changed: {
    kk: 'Тіркелгі өзгерді. Бетті жаңартыңыз.',
    ru: 'Учётная запись изменилась. Обновите страницу.',
    en: 'The account changed. Refresh the page.',
  },
  technical_requirements_page_changed: {
    kk: 'Құжаттар тізімі өзгерді. Бірінші беттен бастаңыз.',
    ru: 'Список документов изменился. Начните с первой страницы.',
    en: 'The document list changed. Start from the first page.',
  },
  technical_requirements_document_unavailable: {
    kk: 'Бұл құжат қолжетімсіз.',
    ru: 'Этот документ недоступен.',
    en: 'This document is unavailable.',
  },
  technical_requirements_busy: {
    kk: 'Техникалық талаптар уақытша қолжетімсіз. Қайталап көріңіз.',
    ru: 'Технические требования временно недоступны. Повторите попытку.',
    en: 'Technical requirements are temporarily unavailable. Try again.',
  },
} as const;

function problem(code: keyof typeof message, status: number, locale: Locale, extra?: Record<string, unknown>) {
  return new ProblemException(status, code, message[code][locale], undefined, extra);
}

/** FC-01/03/08/09. The controller exposes metadata only. */
@Injectable()
export class ManufacturerTechnicalRequirementsService {
  private readonly logger = new Logger(ManufacturerTechnicalRequirementsService.name);
  private readonly cursorKeys: Record<TechnicalRequirementsReader, string>;

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
    @Inject(ENV) env: Env,
  ) {
    // A separate purpose key allows the shared deployment secret to rotate without accepting auth cookies as cursors.
    const key = (reader: TechnicalRequirementsReader) =>
      createHmac('sha256', env.SESSION_SECRET).update(readers[reader].cursorPurpose).digest('hex');
    this.cursorKeys = { manufacturer: key('manufacturer'), staff: key('staff') };
  }

  async list(
    actor: AuthUser, input: unknown, ip: string | null, reader: TechnicalRequirementsReader = 'manufacturer', tx?: Database,
  ): Promise<ManufacturerTechnicalRequirementsPage> {
    const surface = readers[reader], cursorKey = this.cursorKeys[reader];
    const validation = manufacturerTechnicalRequirementsQuerySchema.safeParse(input);
    const locale = validation.data?.locale ?? accountLocale.parse(actor.locale);
    if (!validation.success) throw problem('technical_requirements_query_invalid', 400, locale);
    const query = validation.data;
    const cursor = query.cursor ? cursorSchema.safeParse(unsign<unknown>(query.cursor, cursorKey)) : null;
    if (cursor && !cursor.success) throw problem('technical_requirements_cursor_invalid', 400, locale);
    const page = await this.read(
      actor,
      ip,
      locale,
      surface.route,
      reader,
      catalogResult,
      sql`
      select ${surface.list}(
        ${actor.id}::uuid,${actor.organizationId}::uuid,
        ${query.expectedAccountId}::uuid,${query.expectedOrganizationId}::uuid,
        ${locale}::text,${query.groupId ?? null}::uuid,${query.size}::int,
        ${cursor?.data.after ?? null}::uuid,${cursor?.data.context ?? null}::text
      ) as result`,
      tx,
    );
    return { groups: page.groups, nextCursor: page.next ? sign(page.next, cursorKey) : null };
  }

  /** No object-store work occurs here. The renderer service gets only this exact private binding. */
  async authorizeRender(actor: AuthUser, input: RenderBindingInput, ip: string | null, tx?: Database):
    Promise<Readonly<z.infer<typeof manufacturerBindingSchema>>>;
  async authorizeRender(
    actor: AuthUser, input: RenderBindingInput, ip: string | null, tx: Database | undefined, reader: TechnicalRequirementsReader,
  ): Promise<TechnicalRequirementsRenderBinding>;
  async authorizeRender(
    actor: AuthUser,
    input: RenderBindingInput,
    ip: string | null,
    tx?: Database,
    reader: TechnicalRequirementsReader = 'manufacturer',
  ): Promise<TechnicalRequirementsRenderBinding> {
    const locale = accountLocale.parse(actor.locale);
    const validation = renderInputSchema.safeParse(input);
    if (!validation.success) throw problem('technical_requirements_query_invalid', 400, locale);
    const target = validation.data;
    const result = await this.read(
      actor,
      ip,
      locale,
      readers[reader].bindingAction,
      reader,
      renderResult,
      sql`
      select ${readers[reader].render}(
        ${actor.id}::uuid,${actor.organizationId}::uuid,
        ${target.expectedAccountId}::uuid,${target.expectedOrganizationId}::uuid,
        ${target.productId}::uuid,${target.documentId}::uuid
      ) as result`,
      tx,
    );
    if ((reader === 'staff') !== ('staffRole' in result.binding))
      throw problem('technical_requirements_busy', 503, locale);
    return Object.freeze(result.binding);
  }

  /** Recheck all authority and pin facts after isolated rendering; discard a result from any changed context. */
  async confirmRenderBinding(
    actor: AuthUser,
    prior: TechnicalRequirementsRenderBinding,
    ip: string | null,
    tx?: Database,
  ): Promise<void> {
    const reader = 'staffRole' in prior ? 'staff' : 'manufacturer';
    const current = await this.authorizeRender(
      actor,
      {
        expectedAccountId: prior.accountId,
        expectedOrganizationId: prior.organizationId,
        productId: prior.productId,
        documentId: prior.documentId,
      },
      ip,
      tx,
      reader,
    );
    const expected: Readonly<Record<string, unknown>> = prior;
    if (Object.entries(current).some(([key, value]) => value !== expected[key])) {
      throw problem('technical_requirements_document_unavailable', 404, accountLocale.parse(actor.locale));
    }
  }

  async auditDeniedHandoff(
    error: unknown, actor: AuthUser, ip: string | null, reader: TechnicalRequirementsReader = 'manufacturer',
    operation: 'render' | 'list' = 'render',
  ) {
    if (error instanceof ProblemException && (
      error.getStatus() === 403 || (reader === 'staff' &&
        (error.code === 'technical_requirements_session_changed' || error.code === 'technical_requirements_account_changed'))
    )) {
      await this.recordDenial(actor, ip, operation === 'list' ? readers[reader].route : readers[reader].bindingAction);
    }
  }

  private async recordDenial(actor: AuthUser, ip: string | null, operation: string) {
    try {
      await this.audit.record({
        userId: actor.id,
        organizationId: actor.organizationId,
        action: 'forecast.read',
        objectType: 'route',
        objectId: operation,
        outcome: 'denied',
        ip,
      });
    } catch (error) {
      this.logger.error(databaseErrorSummary(error) ?? 'Technical requirements denial audit failed');
    }
  }

  private async read<T extends Outcome>(
    actor: AuthUser,
    ip: string | null,
    locale: Locale,
    operation: string,
    reader: TechnicalRequirementsReader,
    resultSchema: z.ZodType<T>,
    statement: SQL,
    tx?: Database,
  ): Promise<Extract<T, { status: 'ok' }>> {
    try {
      const execute = async (connection: Database) => {
        const { rows } = await connection.execute<{ result: unknown }>(statement);
        return parseResponse(resultSchema, rows[0]?.result, 'published technical requirements');
      };
      const result = tx ? await execute(tx) : await this.db.transaction(async (connection) => {
        await boundLockWaits(connection);
        return execute(connection);
      }, { isolationLevel: 'read committed' });
      if (result.status === 'nda_unavailable') throw problem(result.status, 503, locale);
      if (result.status === 'document_unavailable')
        throw problem('technical_requirements_document_unavailable', 404, locale);
      if (result.status === 'profile_verification_required' || result.status === 'nda_acceptance_required') {
        if (!tx) await this.recordDenial(actor, ip, operation);
        throw problem(
          result.status,
          403,
          locale,
          result.status === 'nda_acceptance_required' ? { versionNumber: result.versionNumber } : undefined,
        );
      }
      return result as Extract<T, { status: 'ok' }>;
    } catch (error) {
      const state = sqlState(error);
      if (state === '42501') {
        if (!tx) await this.recordDenial(actor, ip, operation);
        throw reader === 'staff' ? requirementsStaffForbidden(actor) : problem('forbidden', 403, locale);
      }
      if (state === 'PTR05') throw problem('technical_requirements_page_changed', 409, locale);
      if (state === 'PTR06') {
        if (!tx && reader === 'staff') await this.recordDenial(actor, ip, operation);
        throw problem('technical_requirements_account_changed', 409, locale);
      }
      if (lockWaitExceeded(error) || state === '42883') throw problem('technical_requirements_busy', 503, locale);
      throw error;
    }
  }
}
