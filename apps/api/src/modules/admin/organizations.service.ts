import {
  type AdminOrganizationResult, type EditOrganizationInput, type OrganizationDetail, organizationDetailSchema,
  adminOrganizationResultSchema,
  type CreateOrganizationInput,
  createOrganizationSchema,
  type DeleteOrganizationResult,
  deleteOrganizationResultSchema,
  type ImbcMailboxResult,
  imbcMailboxResultSchema,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, ne, sql } from 'drizzle-orm';
import { liveOrganization } from '../../common/organization-deletion.js';
import { auditActorDenial, busy, isUuid, lockActor, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { DB, type Database } from '../../database/database.module.js';
import { boundLockWaits, lockWaitExceeded } from '../../database/lock-waits.js';
import { databaseErrorSummary, uniqueViolation } from '../../database/pg-errors.js';
import { adminOrganizationDeletion, adminOrganizationNote, organizations, userAccounts } from '../../database/schema/index.js';
import type { AuthUser } from '../auth/auth.types.js';

const identityManaged = () => new ProblemException(409,'organization_identity_managed','Системную организацию менять нельзя');
const notCanonicalMajor = () => new ProblemException(409, 'major_operator_not_canonical', 'Основными операторами могут быть только NCOC, TCO и KPO');

/** Колонки организации в ответе: без БИН и ящика (ADM-06). */
const ORGANIZATION_COLUMNS = {
  id: organizations.id,
  name: organizations.name,
  type: organizations.type,
  isMajorOperator: organizations.isMajorOperator,
};

// Перенесены в common/actor-transaction.ts (этап 2): прежние имена остаются для модулей и тестов этапа 1.
export { auditActorDenial, busy, isUuid, lockActor, notFound } from '../../common/actor-transaction.js';

/** Маршруты администратора, как их пишет в аудит отказ SessionGuard (`req.route.path`). */
export const ADMIN_ROUTES = {
  createOrganization: '/api/v1/admin/organizations',
  organization: '/api/v1/admin/organizations/:id',
  majorOperator: '/api/v1/admin/organizations/:id/major-operator',
  imbcMailbox: '/api/v1/admin/imbc-mailbox',
  invite: '/api/v1/admin/accounts',
  resend: '/api/v1/admin/accounts/:id/invitation',
  block: '/api/v1/admin/accounts/:id/block',
  unblock: '/api/v1/admin/accounts/:id/unblock',
  role: '/api/v1/admin/accounts/:id/role',
  email: '/api/v1/admin/accounts/:id/email',
  passwordReset: '/api/v1/admin/accounts/:id/password-reset',
} as const;

/**
 * Организации операторов и наблюдателей, отметка major operator и ящик IMBC (ADM-03, GEN-05, раздел 8.2).
 * Каждое изменение — запись аудита в той же транзакции (AUD-01); повтор без изменения записи не создаёт.
 * IP запроса — только колонка `audit_entries.ip`.
 */
@Injectable()
export class OrganizationsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /** Транзакция действия: ограниченное ожидание блокировок, исполнитель под блокировкой, отказ — в аудит. */
  private async transaction<T>(
    actor: AuthUser,
    route: string,
    ip: string | null,
    run: (tx: Database) => Promise<T>,
    major?: { action: string; targetId: string | null },
  ): Promise<T> {
    return auditActorDenial(this.audit, actor, route, ip, async () => {
      try {
        return await this.db.transaction(async (raw) => {
          const tx = raw as unknown as Database;
          await boundLockWaits(tx);
          await lockActor(tx, actor.id);
          if ((await tx.execute(sql`select to_regclass('public.major_operator_set_guard') as present`)).rows[0]?.present)
            await tx.execute(sql`select lock_major_operator_set()`);
          return run(tx);
        });
      } catch (error) {
        const constraint = databaseErrorSummary(error)?.constraint;
        const refusal = constraint === 'major_operator_not_canonical' ? notCanonicalMajor()
          : constraint === 'major_operator_limit'
            ? new ProblemException(409, 'major_operator_limit', 'Основных операторов может быть не больше трёх')
            : error;
        if (major && refusal instanceof ProblemException &&
          ['major_operator_not_canonical', 'major_operator_limit', 'not_operator'].includes(refusal.code)) {
          await this.audit.record({
            userId: actor.id, organizationId: actor.organizationId, action: major.action,
            objectType: 'organization', objectId: major.targetId, outcome: 'denied', ip, isAccountEvent: true,
          }).catch(() => undefined);
          throw refusal;
        }
        if (databaseErrorSummary(error)?.constraint === 'canonical_major_operator_alias')
          throw new ProblemException(409, 'organization_exists', 'Название относится к существующему основному оператору');
        if (refusal !== error) throw refusal;
        if (lockWaitExceeded(error)) throw busy();
        throw error;
      }
    });
  }

  private async canonicalMajorMember(tx: Database, id?: string): Promise<boolean | null> {
    const present = (await tx.execute(sql`select to_regclass('public.canonical_major_operator') is not null as present`)).rows[0]?.present;
    if (!present) return null;
    if (!id) return false;
    return (await tx.execute(sql`select exists(select 1 from canonical_major_operator where organization_id=${id}) as member`)).rows[0]?.member === true;
  }

  private async lockedDetail(tx: Database,id: string,mode: "share"|"update"="update"):Promise<OrganizationDetail> {
    // Parent lock also serializes first-note creation and the compare-and-swap with another administrator.
    const [org] = await tx.select(ORGANIZATION_COLUMNS).from(organizations)
      .where(and(eq(organizations.id,id),await liveOrganization(tx,sql`${organizations.id}`))).for(mode);
    if(!org) throw notFound();
    const [meta] = await tx.select({note:adminOrganizationNote.note}).from(adminOrganizationNote).where(eq(adminOrganizationNote.organizationId,id));
    const [count] = await tx.select({value:sql<number>`count(*)::int`}).from(userAccounts).where(eq(userAccounts.organizationId,id));
    const canEdit = org.type==='operator' || org.type==='observer';
    return parseResponse(organizationDetailSchema,{...org,note:meta?.note??'',members:count!.value,canEdit,
      canRename:canEdit && !(await this.canonicalMajorMember(tx,id))},'организация');
  }

  async detail(actor:AuthUser,id:string,ip:string|null):Promise<OrganizationDetail> {
    if(!isUuid(id)) throw notFound();
    return this.transaction(actor,ADMIN_ROUTES.organization,ip,tx=>this.lockedDetail(tx,id,"share"));
  }

  async update(actor:AuthUser,id:string,input:EditOrganizationInput,ip:string|null):Promise<OrganizationDetail> {
    if(!isUuid(id)) throw notFound();
    try {
      return await this.transaction(actor,ADMIN_ROUTES.organization,ip,async tx=>{
        const before=await this.lockedDetail(tx,id);
        if(!before.canEdit || (!before.canRename && input.name!==before.name))
          throw new ProblemException(409,'organization_identity_managed','Название системной организации менять нельзя');
        if(before.name!==input.expected.name || before.note!==input.expected.note)
          throw new ProblemException(409,'organization_changed','Организация изменилась. Обновите карточку.');
        if(before.name===input.name && before.note===input.note) return before;
        if(before.name!==input.name) await tx.update(organizations).set({name:input.name}).where(eq(organizations.id,id));
        if(before.note!==input.note) {
          if(input.note) await tx.insert(adminOrganizationNote).values({organizationId:id,note:input.note})
            .onConflictDoUpdate({target:adminOrganizationNote.organizationId,set:{note:input.note}});
          else await tx.delete(adminOrganizationNote).where(eq(adminOrganizationNote.organizationId,id));
        }
        await this.audit.record({userId:actor.id,organizationId:actor.organizationId,action:'organization.updated',
          objectType:'organization',objectId:id,diff:{oldName:before.name,newName:input.name,noteChanged:before.note!==input.note},
          isAccountEvent:true,ip},tx);
        return {...before,name:input.name,note:input.note};
      });
    } catch(error) {
      if(uniqueViolation(error)==='organizations_name_uq') throw new ProblemException(409,'organization_exists','Организация с таким названием уже есть');
      throw error;
    }
  }

  /** Новая организация оператора или наблюдателя (ADM-03); то же имя того же типа — 409 (`organizations_name_uq`). */
  async create(
    actor: AuthUser,
    input: CreateOrganizationInput,
    ip: string | null = null,
  ): Promise<AdminOrganizationResult> {
    // Тип и отметку проверяет и сервис: ограничения БД — последняя линия, а не первая (ADM-03, GEN-05).
    input = parseOrThrow(createOrganizationSchema, input);
    try {
      const organization = await this.transaction(actor, ADMIN_ROUTES.createOrganization, ip, async (tx) => {
        if (input.isMajorOperator && await this.canonicalMajorMember(tx) === false) throw notCanonicalMajor();
        const [row] = await tx
          .insert(organizations)
          .values({ type: input.type, name: input.name, isMajorOperator: input.isMajorOperator })
          .returning(ORGANIZATION_COLUMNS);
        if(input.note) await tx.insert(adminOrganizationNote).values({organizationId:row!.id,note:input.note});
        await this.audit.record(
          {
            userId: actor.id,
            organizationId: actor.organizationId,
            action: 'organization.created',
            objectType: 'organization',
            objectId: row!.id,
            diff: { name: row!.name, type: row!.type, isMajorOperator: row!.isMajorOperator },
            isAccountEvent: true,
            ip,
          },
          tx,
        );
        return row!;
      }, input.isMajorOperator ? { action: 'organization.created', targetId: null } : undefined);
      return parseResponse(adminOrganizationResultSchema, { organization }, 'организация');
    } catch (error) {
      if (uniqueViolation(error) === 'organizations_name_uq')
        throw new ProblemException(409, 'organization_exists', 'Организация с таким названием уже есть');
      throw error;
    }
  }

  /**
   * Отметка major operator (ADM-03, GEN-05) — только у организации оператора; строка — `for no key update`
   * (приглашения в эту организацию, берущие KEY SHARE по внешнему ключу, не ждут).
   */
  async setMajorOperator(
    actor: AuthUser,
    id: string,
    value: boolean,
    ip: string | null = null,
  ): Promise<AdminOrganizationResult> {
    if (!isUuid(id)) throw notFound();
    const organization = await this.transaction(actor, ADMIN_ROUTES.majorOperator, ip, async (tx) => {
      const [row] = await tx
        .select(ORGANIZATION_COLUMNS)
        .from(organizations)
        .where(and(eq(organizations.id, id), await liveOrganization(tx, sql`${organizations.id}`)))
        .for('no key update');
      if (!row) throw notFound();
      if (row.type !== 'operator')
        throw new ProblemException(409, 'not_operator', 'Отметка major operator — только у организации оператора');
      if (value && await this.canonicalMajorMember(tx, id) === false) throw notCanonicalMajor();
      if (row.isMajorOperator === value) return row;
      const [updated] = await tx
        .update(organizations)
        .set({ isMajorOperator: value })
        .where(eq(organizations.id, id))
        .returning(ORGANIZATION_COLUMNS);
      await this.audit.record(
        {
          userId: actor.id,
          organizationId: actor.organizationId,
          action: 'organization.major_operator_changed',
          objectType: 'organization',
          objectId: id,
          diff: { from: row.isMajorOperator, to: value },
          isAccountEvent: true,
          ip,
        },
        tx,
      );
      return updated!;
    }, { action: 'organization.major_operator_changed', targetId: id });
    return parseResponse(adminOrganizationResultSchema, { organization }, 'организация');
  }

  /**
   * Удаление организации оператора или наблюдателя (ADM-03; DBML 28.11 `organizations`: «Удаление допускается без
   * активных участников, отзывает ключи и сохраняет историю»). Действующей считается любая учётная запись, кроме
   * заблокированной: приглашённая и неактивная могут войти снова. Строка организации остаётся, удаление — запись
   * `admin_organization_deletion` (учётные записи, ключи, записи и журнал не удаляются), ключи Pull API отзываются, каждое событие — в аудит.
   * Строка берётся `for update`: приглашение (KEY SHARE внешнего ключа и проверка в транзакции), разблокировка
   * и чтение Pull API (`for share`) ждут решения и видят удалённую организацию.
   */
  async delete(actor: AuthUser, id: string, ip: string | null = null): Promise<DeleteOrganizationResult> {
    if (!isUuid(id)) throw notFound();
    const organization = await this.transaction(actor, ADMIN_ROUTES.organization, ip, async (tx) => {
      const [org] = await tx
        .select(ORGANIZATION_COLUMNS)
        .from(organizations)
        .where(eq(organizations.id, id))
        .for('update');
      if (!org) throw notFound();
      const [gone] = await tx.select({ id: adminOrganizationDeletion.organizationId }).from(adminOrganizationDeletion)
        .where(eq(adminOrganizationDeletion.organizationId, id));
      if (gone) throw notFound();
      if ((org.type !== 'operator' && org.type !== 'observer') || org.isMajorOperator || await this.canonicalMajorMember(tx, id))
        throw identityManaged();
      const [members] = await tx.select({ value: sql<number>`count(*)::int` }).from(userAccounts)
        .where(and(eq(userAccounts.organizationId, id), ne(userAccounts.state, 'blocked')));
      if (members!.value > 0)
        throw new ProblemException(409, 'organization_has_accounts', 'В организации есть действующие учётные записи');
      const keys = (await tx.execute<{ id: string }>(sql`update api_access set revoked_at=current_timestamp,revoked_by=${actor.id}
        where organization_id=${id} and revoked_at is null returning id`)).rows;
      for (const key of keys)
        await this.audit.record({ userId: actor.id, organizationId: id, action: 'pull_api.revoked', objectType: 'api_access',
          objectId: key.id, diff: { reason: 'organization_deleted' }, ip }, tx);
      const [deleted] = await tx.insert(adminOrganizationDeletion).values({ organizationId: id, deletedBy: actor.id })
        .returning({ deletedAt: adminOrganizationDeletion.deletedAt });
      await this.audit.record({
        userId: actor.id, organizationId: actor.organizationId, action: 'organization.deleted', objectType: 'organization',
        objectId: id, diff: { name: org.name, type: org.type, revokedKeys: keys.length }, isAccountEvent: true, ip,
      }, tx);
      return { id, deletedAt: deleted!.deletedAt.toISOString(), revokedKeys: keys.length };
    });
    return parseResponse(deleteOrganizationResultSchema, { organization }, 'удалённая организация');
  }

  /** Ящик IMBC для писем платформы (раздел 8.2) — у единственной организации IMBC; null снимает. */
  async setImbcMailbox(actor: AuthUser, email: string | null, ip: string | null = null): Promise<ImbcMailboxResult> {
    const imbcMailbox = await this.transaction(actor, ADMIN_ROUTES.imbcMailbox, ip, async (tx) => {
      const [imbc] = await tx
        .select({ id: organizations.id, mailbox: organizations.notificationMailbox })
        .from(organizations)
        .where(eq(organizations.type, 'imbc'))
        .for('no key update');
      if (!imbc) throw notFound();
      if (imbc.mailbox === email) return email;
      await tx.update(organizations).set({ notificationMailbox: email }).where(eq(organizations.id, imbc.id));
      await this.audit.record(
        {
          userId: actor.id,
          organizationId: actor.organizationId,
          action: 'organization.mailbox_changed',
          objectType: 'organization',
          objectId: imbc.id,
          diff: { from: imbc.mailbox, to: email },
          isAccountEvent: true,
          ip,
        },
        tx,
      );
      return email;
    });
    return parseResponse(imbcMailboxResultSchema, { imbcMailbox }, 'ящик IMBC');
  }
}
