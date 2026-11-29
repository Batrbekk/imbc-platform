import {
  portalInquiryListQuerySchema,portalInquiryRecipientQuerySchema,portalInquiryRecipientsSchema,
  portalInquiryBadgeSchema,
  portalInquiryListSchema,
  portalInquiryDetailSchema,
  portalInquiryCreateSchema,
  portalInquiryAppendSchema,
  portalInquiryReadSchema,
  portalInquiryReadAllSchema,
  portalInquiryReadReceiptSchema,
  portalInquiryBulkReadReceiptSchema,
  portalInquiryIdempotencySchema,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';
import { sql } from 'drizzle-orm';
import { QUEUE } from '../../infra/infra.module.js';
import { queueThreadNotice } from './thread-notice.js';
import { isUuid, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
import { OperatorRequestsService } from './operator-requests.service.js';
import { inquiryTransaction } from './thread-access.js';
import { inquiryStore } from './thread-store.js';
const base = '/v1/inquiries';
function inquiryId(value: string) {
  if (!isUuid(value)) throw notFound();
  return value.toLowerCase();
}

/** OP-05 / OPR-20: all surfaces use the same validated, role-specific SQL projection. */
@Injectable()
export class PortalInquiriesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    private readonly legacy: OperatorRequestsService,
    @Inject(QUEUE) private readonly boss: PgBoss,
  ) {}
  list(actor: AuthUser, query: unknown, ip: string | null) {
    const filters = parseOrThrow(portalInquiryListQuerySchema, query);
    return inquiryTransaction(this.pool, this.audit, actor, 'inquiry.read', base, ip, async (tx) =>
      parseResponse(portalInquiryListSchema, await inquiryStore.list(tx, actor, filters), 'inquiry list'),
    );
  }
  recipients(actor:AuthUser,query:unknown,ip:string|null){
    const q=parseOrThrow(portalInquiryRecipientQuerySchema,query);
    return inquiryTransaction(this.pool,this.audit,actor,'inquiry.write',base+'/recipients',ip,async tx=>
      parseResponse(portalInquiryRecipientsSchema,await inquiryStore.recipients(tx,actor,q),'inquiry recipients'));
  }
  badge(actor: AuthUser, ip: string | null) {
    return inquiryTransaction(this.pool, this.audit, actor, 'inquiry.read', base + '/badge', ip, async (tx) => {
      const result = await tx.execute<{ unreadRepliedCount: number }>(
        sql`select portal_inquiry_badge(${actor.id},${actor.organizationId}) as "unreadRepliedCount"`,
      );
      return parseResponse(portalInquiryBadgeSchema, result.rows[0], 'inquiry badge');
    });
  }
  detail(actor: AuthUser, id: string, ip: string | null) {
    id = inquiryId(id);
    return inquiryTransaction(this.pool, this.audit, actor, 'inquiry.read', base + '/:id', ip, async (tx) =>
      parseResponse(portalInquiryDetailSchema, await inquiryStore.detail(tx, actor, id), 'inquiry'),
    );
  }
  create(actor: AuthUser, body: unknown, operation: unknown, ip: string | null) {
    const input = parseOrThrow(portalInquiryCreateSchema, body),
      key = parseOrThrow(portalInquiryIdempotencySchema, operation);
    return inquiryTransaction(this.pool, this.audit, actor, 'inquiry.write', base, ip, async (tx, queue) =>
      parseResponse(
        portalInquiryDetailSchema,
        await inquiryStore.create(tx, actor, input, key, (event) =>
          queueThreadNotice(tx, queue, this.boss, actor, event),
        ),
        'created inquiry',
      ),
    );
  }
  append(actor: AuthUser, id: string, body: unknown, operation: unknown, ip: string | null) {
    id = inquiryId(id);
    const input = parseOrThrow(portalInquiryAppendSchema, body),
      key = parseOrThrow(portalInquiryIdempotencySchema, operation);
    return inquiryTransaction(
      this.pool,
      this.audit,
      actor,
      'inquiry.write',
      base + '/:id/messages',
      ip,
      async (tx, queue) => {
        const result = await inquiryStore.append(
          tx,
          actor,
          id,
          input,
          key,
          (legacy) =>
            this.legacy.answerInTransaction(
              tx,
              queue,
              actor,
              legacy.kind,
              legacy.id,
              { reply: input.body, expectedUpdatedAt: legacy.updatedAt },
              key,
              ip,
            ),
          (event) => queueThreadNotice(tx, queue, this.boss, actor, event),
        );
        return parseResponse(portalInquiryDetailSchema, result, 'appended inquiry');
      },
    );
  }
  markRead(actor: AuthUser, id: string, body: unknown, ip: string | null) {
    id = inquiryId(id);
    const input = parseOrThrow(portalInquiryReadSchema, body);
    return inquiryTransaction(this.pool, this.audit, actor, 'inquiry.read', base + '/:id/read', ip, async (tx) =>
      parseResponse(
        portalInquiryReadReceiptSchema,
        await inquiryStore.markRead(tx, actor, id, input),
        'personal inquiry read receipt',
      ),
    );
  }
  readAll(actor: AuthUser, body: unknown, ip: string | null) {
    const { asOf } = parseOrThrow(portalInquiryReadAllSchema, body);
    return inquiryTransaction(this.pool, this.audit, actor, 'inquiry.read', base + '/read-all', ip, async (tx) =>
      parseResponse(
        portalInquiryBulkReadReceiptSchema,
        await inquiryStore.readAll(tx, actor, asOf),
        'personal inquiry bulk read receipt',
      ),
    );
  }
}
