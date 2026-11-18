import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  agarApplicabilityDecisionSchema,
  agarApplicabilityQuerySchema,
  agarApplicabilityReadSchema,
  agarApplicabilityReceiptSchema,
  agarCdpTimestampSchema,
  agarEligibilityStates,
  agarRequestEligibilityQuerySchema,
  agarRequestEligibilitySchema,
  agarRequestInboxQuerySchema,
  agarRequestInboxSchema,
  agarRequestReceiptSchema,
  agarRequestSubmitSchema,
  LOCALES,
  technicalRequirementsIdSchema as id,
  type Locale,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { ENV, type Env } from '../../config/env.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded, sqlState } from '../../database/lock-waits.js';
import type { AuthUser } from '../auth/auth.types.js';

type Expected = { expectedAccountId: string; expectedOrganizationId: string };
type Lane = 'tier.request' | 'imbc_records.read' | 'imbc_records.edit';
const checksum = z.string().regex(/^[0-9a-f]{64}$/u);
const factsSchema = z.strictObject({
  actorId: id, organizationId: id, profileId: id, verifiedAt: agarCdpTimestampSchema,
  stableProductId: id, sectionRevisionId: id, productLineId: id, approvedMappingId: id,
  technicalProductId: id, attachmentId: id, versionId: id, checksum,
  storageVerifiedAt: agarCdpTimestampSchema,
});
const privateContextSchema = z.strictObject({
  profileId: id.nullable(),
  status: z.enum(agarEligibilityStates),
  facts: factsSchema.optional(),
}).refine(({ facts, status }) => (status === 'eligible') === (facts !== undefined));
type Facts = z.infer<typeof factsSchema>;
const applicabilityDataSchema = agarApplicabilityReadSchema.omit({ reviewer: true, profileId: true, productLineIdentityId: true })
  .extend({ candidates: z.array(agarApplicabilityReadSchema.shape.candidates.element.omit({
    commodityGroupCode: true, commodityGroupNames: true,
  })).max(100) });
const decisionDataSchema = agarApplicabilityReceiptSchema.omit({ reviewer: true, profileId: true, productLineIdentityId: true });
const inboxDataSchema = agarRequestInboxSchema.omit({ reviewer: true });

const messages = {
  agar_request_forbidden: ['Бұл әрекетке рұқсат жоқ.', 'Нет доступа к этому действию.', 'You do not have access to this action.'],
  agar_request_account_changed: ['Тіркелгі өзгерді. Бетті жаңартыңыз.', 'Учётная запись изменилась. Обновите страницу.', 'The account changed. Refresh the page.'],
  agar_request_evidence_changed: ['Өнім немесе СТТ сәйкестігі өзгерді. Бетті жаңартыңыз.', 'Позиция или соответствие СТТ изменились. Обновите страницу.', 'The product or STR match changed. Refresh the page.'],
  agar_request_revision_changed: ['Өнімнің расталған деректері өзгерді. Тізімді жаңартыңыз.', 'Верифицированные сведения о продукции изменились. Обновите список.', 'The verified product details changed. Reload the list.'],
  agar_request_not_found: ['Өнім позициясы табылмады.', 'Позиция продукции не найдена.', 'This product line was not found.'],
  agar_request_already_recorded: ['Бұл позиция бойынша жазба бар.', 'По этой позиции уже есть запись.', 'There is already a record for this product line.'],
  agar_request_key_conflict: ['Сұрау кілті бұрын қолданылған.', 'Ключ запроса уже использован.', 'This request key has already been used.'],
  agar_request_busy: ['Әрекет уақытша қолжетімсіз. Қайта көріңіз.', 'Действие временно недоступно. Повторите попытку.', 'The action is temporarily unavailable. Try again.'],
} satisfies Record<string, readonly [string, string, string]>;
type ErrorCode = keyof typeof messages;

function problem(user: AuthUser, status: number, code: ErrorCode) {
  const locale: Locale = z.enum(LOCALES).catch('kk').parse(user.locale);
  return new ProblemException(status, code, messages[code][locale === 'kk' ? 0 : locale === 'ru' ? 1 : 2]);
}
function scope(user: AuthUser, expected: Expected) {
  return sql`${user.id}::uuid,${user.organizationId}::uuid,${expected.expectedAccountId}::uuid,${expected.expectedOrganizationId}::uuid`;
}
async function one(tx: Database, statement: SQL) {
  const result = await tx.execute<{ value: unknown }>(statement);
  return result.rows[0]?.value;
}

/** Called after 0056 acquires the own profile lock. Products identifies the line; Main identifies the displayed site. */
async function lockShownRevisions(tx: Database, profileId: string, organizationId: string) {
  const { rows } = await tx.execute<{ kind: 'main_information' | 'products'; revision: string }>(sql`
    select s.kind, r.id as revision from profile_section s join section_revision r
      on r.id=s.verified_revision_id and r.organization_id=s.organization_id and r.profile_section_id=s.id and r.state='verified'
    where s.kind in ('main_information','products') and s.profile_id=${profileId}::uuid and s.organization_id=${organizationId}::uuid
    order by s.kind for share of s,r
  `);
  return { products: rows.find(({ kind }) => kind === 'products')?.revision,
    main: rows.find(({ kind }) => kind === 'main_information')?.revision };
}

/** Manufacturer responses are validated against a distinct schema with no raw STR or Class C report fields. */
@Injectable()
export class AgarRequestsService {
  private readonly eligibilityKey: Buffer;

  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(ENV) env: Env,
    private readonly audit: AuditService,
  ) {
    this.eligibilityKey = createHmac('sha256', env.SESSION_SECRET).update('imbc:agar-eligibility:v1').digest();
  }

  private token(facts: Facts, mainRevisionId: string) {
    return createHmac('sha256', this.eligibilityKey)
      .update(JSON.stringify(Object.entries({ ...facts, mainRevisionId }).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
      .digest('hex');
  }

  private work<T>(user: AuthUser, action: Lane, ip: string | null, run: (tx: Database) => Promise<T>) {
    return this.db.transaction(async (tx) => {
      await boundLockWaits(tx);
      return run(tx);
    }).catch(async (error: unknown) => {
      switch (sqlState(error)) {
        case '42501':
          await this.audit.record({ userId: user.id, organizationId: user.organizationId, action, objectType: 'agar_request', outcome: 'denied', ip });
          throw problem(user, 403, 'agar_request_forbidden');
        case 'PAG01': throw problem(user, 409, 'agar_request_account_changed');
        case 'PAG02': throw problem(user, 409, 'agar_request_evidence_changed');
        case 'PAG03': throw problem(user, 404, 'agar_request_not_found');
        case 'PAG04': throw problem(user, 409, 'agar_request_already_recorded');
        case 'PAG05': throw problem(user, 409, 'agar_request_key_conflict');
        default:
          if (lockWaitExceeded(error) || sqlState(error) === '40P01') throw problem(user, 503, 'agar_request_busy');
          throw error;
      }
    });
  }

  async eligibility(user: AuthUser, product: unknown, params: unknown, ip: string | null) {
    const stable = parseOrThrow(id, product);
    const { expectedRevisionId, expectedMainRevisionId, ...expected } = parseOrThrow(agarRequestEligibilityQuerySchema, params);
    return this.work(user, 'tier.request', ip, async (tx) => {
      const raw = await one(tx, sql`select public.agar_request_context(${scope(user, expected)},${stable}::uuid) as value`);
      const context = parseResponse(privateContextSchema, raw, 'AGAR internal eligibility');
      if (context.status !== 'profile_not_verified' && context.profileId) {
        const current = await lockShownRevisions(tx, context.profileId, user.organizationId);
        if (current.products !== expectedRevisionId || current.main !== expectedMainRevisionId)
          throw problem(user, 409, 'agar_request_revision_changed');
      }
      return parseResponse(agarRequestEligibilitySchema, {
        reviewer: expected, profileId: context.profileId, productLineIdentityId: stable,
        status: context.status, eligibilityToken: context.facts === undefined ? null : this.token(context.facts, expectedMainRevisionId),
      }, 'manufacturer AGAR eligibility');
    });
  }

  async submit(user: AuthUser, product: unknown, body: unknown, key: unknown, ip: string | null) {
    const stable = parseOrThrow(id, product);
    const { eligibilityToken, ...expected } = parseOrThrow(agarRequestSubmitSchema, body);
    const operation = parseOrThrow(id, key);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['imbc:agar-request:v1', user.id, user.organizationId, stable, eligibilityToken])).digest('hex');
    return this.work(user, 'tier.request', ip, async (tx) => {
      const actor = scope(user, expected);
      const remembered = await one(tx, sql`select public.agar_request_replay(
        ${actor},${stable}::uuid,${operation}::uuid,${fingerprint}::text) as value`);
      if (remembered !== null) return parseResponse(agarRequestReceiptSchema, remembered, 'manufacturer AGAR replay');
      const context = parseResponse(privateContextSchema, await one(tx, sql`select public.agar_request_context(
        ${actor},${stable}::uuid) as value`), 'AGAR internal eligibility');
      if (context.status === 'already_recorded') throw problem(user, 409, 'agar_request_already_recorded');
      if (!context.facts) throw problem(user, 409, 'agar_request_evidence_changed');
      const current = await lockShownRevisions(tx, context.facts.profileId, user.organizationId);
      if (!current.main || current.products !== context.facts.sectionRevisionId ||
        !timingSafeEqual(Buffer.from(eligibilityToken, 'hex'), Buffer.from(this.token(context.facts, current.main), 'hex')))
        throw problem(user, 409, 'agar_request_evidence_changed');
      return parseResponse(agarRequestReceiptSchema, await one(tx, sql`select public.agar_request_submit(
        ${actor},${stable}::uuid,${operation}::uuid,${fingerprint}::text,${JSON.stringify(context.facts)}::jsonb,${ip}::inet) as value`),
      'manufacturer AGAR receipt');
    });
  }

  async applicability(user: AuthUser, profile: unknown, product: unknown, params: unknown, ip: string | null) {
    const profileId = parseOrThrow(id, profile);
    const productLineIdentityId = parseOrThrow(id, product);
    const { q, after, size, ...expected } = parseOrThrow(agarApplicabilityQuerySchema, params);
    return this.work(user, 'imbc_records.edit', ip, async (tx) => {
      const data = parseResponse(applicabilityDataSchema, await one(tx, sql`select public.agar_applicability_read(
        ${scope(user, expected)},${profileId}::uuid,${productLineIdentityId}::uuid,${q ?? null}::text,${after ?? null}::uuid,${size ?? 30}::int) as value`),
      'AGAR applicability');
      // The 0056 reader has already checked the expert's current Class F grant under the policy lock.
      const groups = [...new Set(data.candidates.map((candidate) => candidate.commodityGroupId))];
      const dictionary = groups.length === 0 ? [] : (await tx.execute<{
        id: string; code: string; kk: string | null; ru: string | null; en: string | null;
      }>(sql`
        select e.id,e.code,kk.name as kk,ru.name as ru,en.name as en
         from dictionary_entry e join dictionary d on d.id=e.dictionary_id and d.code='commodity_group'
         left join dictionary_entry_translation kk on kk.dictionary_entry_id=e.id and kk.language='kk'
         left join dictionary_entry_translation ru on ru.dictionary_entry_id=e.id and ru.language='ru'
         left join dictionary_entry_translation en on en.dictionary_entry_id=e.id and en.language='en'
         where e.id=any(${sql.param(groups)}::uuid[])
      `)).rows;
      const byId = new Map(dictionary.map((group) => [group.id, group]));
      return parseResponse(agarApplicabilityReadSchema, {
        reviewer: expected, profileId, productLineIdentityId, ...data,
        candidates: data.candidates.map((candidate) => {
          const group = byId.get(candidate.commodityGroupId);
          return { ...candidate, commodityGroupCode: group?.code,
            commodityGroupNames: group && { kk: group.kk, ru: group.ru, en: group.en } };
        }),
      }, 'SME AGAR applicability');
    });
  }

  async decide(user: AuthUser, profile: unknown, product: unknown, body: unknown, ip: string | null) {
    const profileId = parseOrThrow(id, profile);
    const productLineIdentityId = parseOrThrow(id, product);
    const { decision, expectedProductLineId, technicalProductId, expectedApprovalId, ...expected } =
      parseOrThrow(agarApplicabilityDecisionSchema, body);
    return this.work(user, 'imbc_records.edit', ip, async (tx) => {
      const data = parseResponse(decisionDataSchema, await one(tx, sql`select public.agar_applicability_decide(
        ${scope(user, expected)},${profileId}::uuid,${productLineIdentityId}::uuid,${expectedProductLineId}::uuid,
        ${technicalProductId}::uuid,${expectedApprovalId}::uuid,${decision}::text,${ip}::inet) as value`),
      'AGAR applicability receipt');
      return { reviewer: expected, profileId, productLineIdentityId, ...data };
    });
  }

  async inbox(user: AuthUser, params: unknown, ip: string | null) {
    const { after, size, ...expected } = parseOrThrow(agarRequestInboxQuerySchema, params);
    return this.work(user, 'imbc_records.read', ip, async (tx) => {
      const data = parseResponse(inboxDataSchema, await one(tx, sql`select public.agar_request_inbox(
        ${scope(user, expected)},${after ?? null}::uuid,${size ?? 30}::int) as value`), 'SME AGAR inbox');
      return { reviewer: expected, ...data };
    });
  }
}
