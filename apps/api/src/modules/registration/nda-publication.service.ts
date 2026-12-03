import {editionInstalled,localizedNdaText} from './portal-nda-store.js';
import {
  ndaPublicationReceiptSchema,
  ndaVersionDetailSchema,
  ndaVersionPageSchema,
  publishNdaVersionInputSchema,
  type NdaAdminScope,
  type PublishNdaVersionInput,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { desc, eq, lt, sql } from 'drizzle-orm';
import type pg from 'pg';
import { ActorDenied, actorTransaction } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { sqlState } from '../../database/lock-waits.js';
import { ndaPublicationOperation, ndaVersion, userAccounts } from '../../database/schema/index.js';
import type { AuthUser } from '../auth/auth.types.js';

type NdaRole = 'administrator' | 'director';
const pageSize = 50;
const summary = {
  id: ndaVersion.id,
  versionNumber: ndaVersion.versionNumber,
  previousVersionNumber: ndaPublicationOperation.previousVersionNumber,
  publishedAt: ndaVersion.publishedAt,
  publishedBy: ndaVersion.publishedBy,
  // P2-19 (ADM-10): the publisher's name for the «Автор» of a version published before the portal editions.
  publishedByName: sql<string | null>`nullif(btrim(${userAccounts.fullName}),'')`,
  isCurrent: ndaVersion.isCurrent,
};

@Injectable()
export class NdaPublicationService {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool, private readonly audit: AuditService) {}

  run<T>(actor: AuthUser, ip: string | null, work: (tx: Database) => Promise<T>, expected?: NdaAdminScope, role: NdaRole = 'administrator') {
    const admin = role === 'administrator';
    const action = admin ? 'forecast.manage' : 'forecast.read';
    const route = admin ? '/api/v1/admin/nda/versions' : '/api/v1/imbc/nda/versions';
    return actorTransaction(this.pool, this.audit, actor, { action, dataClass: 'f_forecast', route, ip }, async (tx) => {
      if (actor.role !== role || actor.organizationType !== 'imbc') throw new ActorDenied();
      if (expected && (expected.accountId !== actor.id || expected.organizationId !== actor.organizationId))
        throw new ProblemException(409, 'nda_admin_changed', 'Сеанс изменился.');
      const allowed = (await tx.execute(sql`
        select 1 from user_accounts a join organizations o on o.id=a.organization_id
        where a.id=${actor.id} and a.organization_id=${actor.organizationId} and a.state='active'
          and a.role=${role} and o.type='imbc' for share of o`)).rows[0];
      if (!allowed || (await policyForTransaction(tx)).can(role, action, 'f_forecast') !== 'all')
        throw new ActorDenied();
      if (!(await tx.execute<{ enabled: boolean }>(sql`
        select to_regprocedure('public.publish_nda_version(uuid,uuid,integer,text)') is not null as enabled
      `)).rows[0]?.enabled)
        throw new ProblemException(503, 'nda_publication_unavailable', 'Публикация NDA пока недоступна.');
      try {
        return await work(tx);
      } catch (error) {
        if (sqlState(error) === '42501') throw new ActorDenied();
        throw error;
      }
    });
  }

  list(actor: AuthUser, beforeVersion: number | undefined, ip: string | null, expected?: NdaAdminScope, role?: NdaRole) {
    return this.run(actor, ip, async (tx) => {
      const rows = await tx.select(summary).from(ndaVersion)
        .leftJoin(ndaPublicationOperation, eq(ndaPublicationOperation.ndaVersionId, ndaVersion.id))
        .leftJoin(userAccounts, eq(userAccounts.id, ndaVersion.publishedBy))
        .where(beforeVersion === undefined ? undefined : lt(ndaVersion.versionNumber, beforeVersion))
        .orderBy(desc(ndaVersion.versionNumber)).limit(pageSize + 1);
      const items = rows.slice(0, pageSize).map((row) => ({ ...row, publishedAt: row.publishedAt.toISOString() }));
      return parseResponse(ndaVersionPageSchema, {
        items, nextBeforeVersion: rows.length > pageSize ? items.at(-1)!.versionNumber : null,
      }, 'версии NDA');
    }, expected, role);
  }

  detail(actor: AuthUser, version: number, ip: string | null, expected?: NdaAdminScope, role?: NdaRole) {
    return this.run(actor, ip, async (tx) => {
      const [row] = await tx.select({ ...summary, body: ndaVersion.body }).from(ndaVersion)
        .leftJoin(ndaPublicationOperation, eq(ndaPublicationOperation.ndaVersionId, ndaVersion.id))
        .leftJoin(userAccounts, eq(userAccounts.id, ndaVersion.publishedBy))
        .where(eq(ndaVersion.versionNumber, version));
      if (!row) throw new ProblemException(404, 'not_found', 'Версия NDA не найдена.');
      return parseResponse(ndaVersionDetailSchema, { ...row, body: await localizedNdaText(tx,row.id,actor.locale,row.body), publishedAt: row.publishedAt.toISOString() }, 'версия NDA');
    }, expected, role);
  }

  async publish(actor: AuthUser, input: PublishNdaVersionInput, ip: string | null, expected?: NdaAdminScope) {
    const { operationKey, previousVersionNumber, body } = publishNdaVersionInputSchema.parse(input);
    try {
      return await this.run(actor, ip, async (tx) => {
        if (await editionInstalled(tx)) throw new ProblemException(422,'nda_translations_required','Опубликуйте редакцию с переводом на трёх языках.');
        const [row] = (await tx.execute<{
          id: string; versionNumber: number; previousVersionNumber: number | null;
          publishedAt: Date | string; publishedBy: string; created: boolean;
        }>(sql`
          select id,version_number as "versionNumber",previous_version_number as "previousVersionNumber",
            published_at as "publishedAt",published_by as "publishedBy",created
          from public.publish_nda_version(${actor.id}::uuid,${operationKey}::uuid,${previousVersionNumber}::integer,${body}::text)
        `)).rows;
        if (!row) throw new Error('NDA publication returned no receipt');
        if (row.created) {
          await this.audit.record({
            userId: actor.id, organizationId: actor.organizationId, action: 'nda.published',
            objectType: 'nda_version', objectId: row.id, ip,
            diff: { version: row.versionNumber, previousVersion: row.previousVersionNumber },
          }, tx);
        }
        const { created: _created, ...facts } = row;
        return parseResponse(ndaPublicationReceiptSchema, {
          ...facts, publishedAt: new Date(facts.publishedAt).toISOString(),
        }, 'публикация NDA');
      }, expected);
    } catch (error) {
      switch (sqlState(error)) {
        case 'PNA01': throw new ProblemException(409, 'nda_version_changed', 'Текущая версия NDA изменилась.');
        case 'PNA02': throw new ProblemException(409, 'operation_key_conflict', 'Этот ключ операции уже использован.');
        case 'PNA03': throw new ProblemException(409, 'nda_version_limit', 'Новая версия NDA недоступна.');
        case '22023': throw new ProblemException(400, 'validation', 'Проверьте текст NDA и предыдущую версию.');
        default: throw error;
      }
    }
  }
}
