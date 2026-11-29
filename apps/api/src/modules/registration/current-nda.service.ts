import * as schema from '../../database/schema/index.js';
import {drizzle} from 'drizzle-orm/node-postgres';
import {editionInstalled,localizedNdaText,ndaLocale} from './portal-nda-store.js';
import { isIP } from 'node:net';
import {
  acceptCurrentNdaInputSchema,
  currentNdaStateSchema,
  initialNdaStateSchema,
  type InitialNdaDecision,
  type AcceptCurrentNdaInput,
  type CurrentNdaExpectation,
  type CurrentNdaState,
} from '@imbc/contracts';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type pg from 'pg';
import { actorTransaction } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { databaseErrorSummary } from '../../database/pg-errors.js';
import { manufacturerProfile, ndaVersion, organizations, userAccounts } from '../../database/schema/index.js';
import type { AuthUser } from '../auth/auth.types.js';
import { accountNdaLinksInsert, currentAccountNdaEvidence, recordAccountNdaAcceptance } from './nda-evidence.js';

class NdaScopeDenied extends ProblemException {
  constructor(readonly trustedOrganizationId: string | null) {
    super(403, 'forbidden', 'Согласие доступно только изготовителю этой организации.');
  }
}
const logger = new Logger('CurrentNda');
@Injectable()
export class CurrentNdaService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  private async run<T>(
    actor: AuthUser, ip: string | null, run: (tx: Database) => Promise<T>, route = '/api/v1/nda/current',
  ) {
    try {
      return await actorTransaction(
        this.pool,
        this.audit,
        actor,
        { action: 'profile.read', route, ip },
        async (tx) => {
          const [account] = await tx
            .select({ org: userAccounts.organizationId, role: userAccounts.role, type: organizations.type })
            .from(userAccounts)
            .innerJoin(organizations, eq(organizations.id, userAccounts.organizationId))
            .where(eq(userAccounts.id, actor.id))
            .for('share', { of: organizations });
          if (
            !account ||
            account.role !== 'manufacturer' ||
            account.type !== 'manufacturer' ||
            account.org !== actor.organizationId
          )
            throw new NdaScopeDenied(account?.org ?? null);
          return run(tx);
        },
      );
    } catch (error) {
      if (error instanceof NdaScopeDenied)
        try {
          await this.audit.record({
            userId: actor.id,
            organizationId: error.trustedOrganizationId ?? actor.organizationId,
            action: 'profile.read',
            objectType: 'route',
            objectId: route,
            outcome: 'denied',
            ip,
          });
        } catch (auditError) {
          logger.error(
            databaseErrorSummary(auditError) ?? { name: auditError instanceof Error ? auditError.name : 'unknown' },
            'NDA scope denial audit failed',
          );
        }
      throw error;
    }
  }
  private requireExpectedIdentity(actor: AuthUser, expected?: CurrentNdaExpectation) {
    if (expected?.expectedAccountId !== undefined && (
      expected.expectedAccountId.toLowerCase() !== actor.id ||
      expected.expectedOrganizationId?.toLowerCase() !== actor.organizationId
    ))
      throw new ProblemException(409, 'nda_account_changed', 'Сеанс изменился. Обновите данные соглашения.');
  }
  private async current(tx: Database) {
    await tx.select({ id: ndaVersion.id }).from(ndaVersion).where(eq(ndaVersion.isCurrent, true)).for('share');
    // Fresh read after any row-lock wait sees a newly published current version.
    const [current] = await tx.select().from(ndaVersion).where(eq(ndaVersion.isCurrent, true)).for('share');
    if (!current || !current.body.trim())
      throw new ProblemException(503, 'nda_unavailable', 'Текущая версия NDA недоступна.');
    return current;
  }
  private async dto(tx: Database, actor: AuthUser, current: typeof ndaVersion.$inferSelect): Promise<CurrentNdaState> {
    const evidence = await currentAccountNdaEvidence(tx, {
      accountId: actor.id,
      organizationId: actor.organizationId,
      ndaVersionId: current.id,
    });
    return parseResponse(
      currentNdaStateSchema,
      {
        nda: { version: current.versionNumber, body: await localizedNdaText(tx,current.id,actor.locale,current.body) },
        accepted: evidence !== null,
        acceptedAt: evidence?.acceptedAt.toISOString() ?? null,
        profileLinked: evidence?.profileLinked ?? false,
      },
      'согласие с текущей NDA',
    );
  }
  async read(actor: AuthUser, ip: string | null = null, expected?: CurrentNdaExpectation) {
    return this.run(actor, ip, async (tx) => {
      this.requireExpectedIdentity(actor, expected);
      return this.dto(tx, actor, await this.current(tx));
    });
  }
  private initialState(actor: AuthUser, state: CurrentNdaState) {
    return parseResponse(initialNdaStateSchema, {
      ...state, accountId: actor.id, organizationId: actor.organizationId,
    }, 'первое согласие с NDA');
  }
  async readInitial(actor: AuthUser, ip: string | null) {
    if(actor.role!=='manufacturer')return this.staffInitial(actor,ip);
    return this.run(actor, ip,
      async (tx) => this.initialState(actor, await this.dto(tx, actor, await this.current(tx))), '/api/v1/nda/initial');
  }
  async acceptInitial(actor: AuthUser, decision: InitialNdaDecision, ip: string | null) {
    if(actor.role!=='manufacturer')return this.staffInitial(actor,ip,decision);
    return this.initialState(actor, await this.acceptConsent(actor, decision.versionNumber, ip, decision));
  }
  private async staffInitial(actor:AuthUser,ip:string|null,decision?:InitialNdaDecision) {
    if(decision)this.requireExpectedIdentity(actor,{expectedAccountId:decision.accountId,expectedOrganizationId:decision.organizationId});
    return drizzle(this.pool,{schema,casing:'snake_case'}).transaction(async tx=>{
      if(!await editionInstalled(tx))throw new NdaScopeDenied(actor.organizationId);
      const live=(await tx.execute(sql`select 1 from user_accounts a join organizations o on o.id=a.organization_id where
        a.id=${actor.id}::uuid and a.state='active' and a.role=${actor.role} and o.id=${actor.organizationId}::uuid and o.type=${actor.organizationType} for share of a,o`)).rows[0];
      if(!live)throw new NdaScopeDenied(actor.organizationId);
      await tx.execute(sql`select pg_advisory_xact_lock_shared(19761118,45)`);
      const doc=(await tx.execute<{id:string;version:number;body:string}>(sql`select v.id,v.version_number as version,d.texts->>${ndaLocale(actor.locale)} as body
        from nda_version v join portal_nda_document d on d.nda_version_id=v.id and d.require_reacceptance where v.is_current`)).rows[0];
      if(!doc)throw new ProblemException(403,'nda_renewal_unavailable','Повторное согласие не требуется.');
      if(decision){
        if(decision.versionNumber!==doc.version)throw new ProblemException(409,'nda_version_changed','Прочитайте новую редакцию.');
        if(decision.intent==='link_existing'){
          const found=(await tx.execute(sql`select id from portal_nda_staff_acceptance where account_id=${actor.id}::uuid and organization_id=${actor.organizationId}::uuid and nda_version_id=${doc.id}::uuid`)).rows[0];
          if(!found)throw new ProblemException(409,'nda_acceptance_required','Подтвердите согласие.');
        } else {
        if(!ip||!isIP(ip)||ip.includes('%'))throw new ProblemException(400,'nda_evidence_invalid','Недоступен адрес принятия.');
        const receipt=(await tx.execute<{receipt_id:string;created:boolean}>(sql`select * from portal_nda_staff_accept(${actor.id}::uuid,
          ${actor.organizationId}::uuid,${doc.version}::int,${ip}::inet,${ndaLocale(actor.locale)})`)).rows[0]!;
        if(receipt.created)await this.audit.record({userId:actor.id,organizationId:actor.organizationId,action:'nda.accepted',objectType:'account_nda_acceptance',objectId:receipt.receipt_id,ip,isAccountEvent:true,diff:{version:doc.version}},tx);
      }
      }
      const accepted=(await tx.execute<{t:string}>(sql`select to_char(accepted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') t
        from portal_nda_staff_acceptance where account_id=${actor.id}::uuid and organization_id=${actor.organizationId}::uuid and nda_version_id=${doc.id}::uuid`)).rows[0]?.t??null;
      return this.initialState(actor,{nda:{version:doc.version,body:doc.body},accepted:!!accepted,acceptedAt:accepted,profileLinked:false});
    });
  }
  async accept(actor: AuthUser, input: AcceptCurrentNdaInput, ip: string | null): Promise<CurrentNdaState> {
    const normalized = acceptCurrentNdaInputSchema.parse(input);
    return this.acceptConsent(actor, normalized.versionNumber, ip, undefined, normalized);
  }
  private async acceptConsent(
    actor: AuthUser, versionNumber: number, ip: string | null, decision?: InitialNdaDecision,
    expected?: CurrentNdaExpectation,
  ) {
    if (!ip || !isIP(ip) || ip.includes('%'))
      throw new ProblemException(400, 'nda_evidence_invalid', 'Адрес принятия согласия недоступен.');
    return this.run(actor, ip, async (tx) => {
      this.requireExpectedIdentity(actor, decision
        ? { expectedAccountId: decision.accountId, expectedOrganizationId: decision.organizationId }
        : expected);
      const current = await this.current(tx);
      if (current.versionNumber !== versionNumber)
        throw new ProblemException(409, 'nda_version_changed', 'Прочитайте новую версию NDA.');
      const evidenceScope = {
        accountId: actor.id,
        organizationId: actor.organizationId,
        ndaVersionId: current.id,
      };
      const linkExisting = decision?.intent === 'link_existing';
      if (linkExisting && !(await currentAccountNdaEvidence(tx, evidenceScope)))
        throw new ProblemException(409, 'nda_acceptance_required', 'Подтвердите согласие с текущей версией NDA.');
      const saved = linkExisting ? null : await recordAccountNdaAcceptance(tx, { ...evidenceScope, acceptedAt: new Date(), ip });
      const [profile] = await tx
        .select({ id: manufacturerProfile.id })
        .from(manufacturerProfile)
        .where(eq(manufacturerProfile.organizationId, actor.organizationId))
        .for('no key update');
      if (profile) {
        const { rows } = await tx.execute<{ id: string }>(accountNdaLinksInsert(profile.id, actor.id));
        for (const link of rows)
          await this.audit.record(
            {
              userId: actor.id,
              organizationId: actor.organizationId,
              action: 'nda.linked',
              objectType: 'nda_acceptance',
              objectId: link.id,
            },
            tx,
          );
      }
      if (saved?.created)
        await this.audit.record(
          {
            userId: actor.id,
            organizationId: actor.organizationId,
            action: 'nda.accepted',
            objectType: 'account_nda_acceptance',
            objectId: saved.acceptance.id,
            diff: { version: current.versionNumber },
            ip,
            isAccountEvent: true,
          },
          tx,
        );
      return this.dto(tx, actor, current);
    }, decision ? '/api/v1/nda/initial' : '/api/v1/nda/current');
  }
}
