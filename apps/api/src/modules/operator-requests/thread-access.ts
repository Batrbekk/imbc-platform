import { catalogDownloadContext, policyDefaultClass } from '@imbc/contracts';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import type pg from 'pg';
import { ActorDenied, actorTransaction, type QueueDb } from '../../common/actor-transaction.js';
import type { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';

type InquiryAction = 'inquiry.read' | 'inquiry.write';

/** OP-05 / GEN-08: a draft opened under one account must never be sent as another after re-login. */
@Injectable()
export class InquiryContextGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    if (!req.auth) throw new ProblemException(401, 'unauthenticated', 'Требуется вход');
    const expected = req.headers['x-imbc-inquiry-context'];
    if (expected !== undefined && (typeof expected !== 'string' || expected !== catalogDownloadContext(req.auth.user)))
      throw new ProblemException(409, 'inquiry_context_changed', 'Сменился пользователь. Откройте переписку заново.');
    return true;
  }
}

/** OPR-20 / GEN-08: bind both role and organization to current SQL state before reading any thread or file.
 * IMBC-18: the IMBC General Director reads as the SME; SQL refuses every write of that role (migration 0110). */
export function inquiryTransaction<T>(
  pool: pg.Pool,
  audit: AuditService,
  actor: AuthUser,
  action: InquiryAction,
  route: string,
  ip: string | null,
  work: (tx: Database, queue: QueueDb) => Promise<T>,
): Promise<T> {
  return actorTransaction(
    pool,
    audit,
    actor,
    { action, dataClass: policyDefaultClass(actor.role, action), route, ip },
    async (tx, queue) => {
      const row = (
        await tx.execute<{ role: string; org: string; type: string }>(sql`select u.role,u.organization_id as org,o.type
   from user_accounts u join organizations o on o.id=u.organization_id where u.id=${actor.id} and u.state='active' for share of o`)
      ).rows[0];
      const expectedType =
        actor.role === 'operator'
          ? 'operator'
          : actor.role === 'manufacturer'
            ? 'manufacturer'
            : actor.role === 'expert' || actor.role === 'director'
              ? 'imbc'
              : null;
      if (
        !row ||
        !expectedType ||
        row.role !== actor.role ||
        row.org !== actor.organizationId ||
        row.type !== actor.organizationType ||
        row.type !== expectedType
      )
        throw new ActorDenied();
      return work(tx, queue);
    },
  );
}
