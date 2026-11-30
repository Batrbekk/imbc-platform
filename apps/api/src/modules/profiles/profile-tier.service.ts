import {
  profileTierChangeInputSchema,
  profileTierChangeResultSchema,
  type ProfileTier,
  type ProfileTierChangeResult,
} from '@imbc/contracts';
import { Body, Controller, Inject, Injectable, Param, Put, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import type pg from 'pg';
import { ActorDenied, actorTransaction, isUuid, notFound } from '../../common/actor-transaction.js';
import { auditIp } from '../../common/audit-ip.js';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { auditEntries } from '../../database/schema/index.js';
import type { AuthContext, AuthUser } from '../auth/auth.types.js';
import { Auth, CanInClass } from '../auth/guards.js';
import { siteSurveyedPredicate } from '../site-survey/survey-state.js';
import { effectiveTier } from './profile-tier.js';

const ROUTE = '/v1/profiles/:profileId/tier';

export type TierSelectionSource = 'initial_review' | 'manual';

/**
 * Записывает выбор эксперта (решение владельца 30.11.2026) в транзакции вызывающего действия и пишет аудит
 * `tier.edit` со старым и новым значением (AUD-01): выбор эксперта до и после и действующий уровень до и после
 * (с учётом обследования, IMBC-20). Профиль заблокирован вызывающим (`for no key update`).
 */
export async function writeTierSelection(
  tx: Database,
  input: {
    profileId: string;
    organizationId: string;
    tier: ProfileTier;
    actor: AuthUser;
    source: TierSelectionSource;
    ip: string | null;
    assignmentId?: string;
    changedAt?: Date;
  },
): Promise<ProfileTierChangeResult> {
  const changedAt = input.changedAt ?? new Date();
  const before = (
    await tx.execute<{ selected: ProfileTier | null; surveyed: boolean }>(sql`
      select (select s.tier::text from profile_tier_selection s where s.profile_id=${input.profileId}::uuid) as selected,
        ${siteSurveyedPredicate(sql`${input.profileId}::uuid`, sql`${input.organizationId}::uuid`)} as surveyed`)
  ).rows[0]!;
  await tx.execute(sql`
    insert into profile_tier_selection(profile_id,organization_id,tier,source,chosen_by,chosen_at)
    values (${input.profileId}::uuid,${input.organizationId}::uuid,${input.tier}::profile_tier,${input.source},${input.actor.id}::uuid,${changedAt})
    on conflict (profile_id) do update set tier=excluded.tier,source=excluded.source,chosen_by=excluded.chosen_by,chosen_at=excluded.chosen_at`);
  const tierBefore = effectiveTier(before.selected, before.surveyed);
  const tierAfter = effectiveTier(input.tier, before.surveyed);
  await tx.insert(auditEntries).values({
    userId: input.actor.id,
    organizationId: input.organizationId,
    action: 'tier.edit',
    objectType: 'manufacturer_profile',
    objectId: input.profileId,
    ip: input.ip,
    diff: {
      source: input.source,
      ...(input.assignmentId ? { assignmentId: input.assignmentId } : {}),
      selectedBefore: before.selected,
      selectedAfter: input.tier,
      tierBefore,
      tierAfter,
      siteSurveyed: before.surveyed,
    },
  });
  return {
    profileId: input.profileId,
    tier: tierAfter,
    selected: input.tier,
    siteSurveyed: before.surveyed,
    changedAt: changedAt.toISOString(),
  };
}

/**
 * «Изменить Tier» опубликованной компании (прототип `sme.js manageStatus`). Только эксперт IMBC с правом
 * `tier.edit` в классе c_imbc (GEN-08, матрица прав); профиль — проверенный (status verified), иначе 409.
 * Отказ пишется в аудит (`auditActorDenial`).
 */
@Injectable()
export class ProfileTierService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}

  change(actor: AuthUser, profileId: string, body: unknown, ip: string | null = null): Promise<ProfileTierChangeResult> {
    const { tier } = parseOrThrow(profileTierChangeInputSchema, body);
    return actorTransaction(this.pool, this.audit, actor, { route: ROUTE, ip, action: 'tier.edit', dataClass: 'c_imbc' }, async (tx) => {
      const persisted = (
        await tx.execute<{ role: string; organizationId: string; type: string }>(sql`
          select a.role,a.organization_id as "organizationId",o.type from user_accounts a
          join organizations o on o.id=a.organization_id where a.id=${actor.id} and a.state='active'`)
      ).rows[0];
      if (!persisted || persisted.role !== 'expert' || persisted.type !== 'imbc' || persisted.organizationId !== actor.organizationId)
        throw new ActorDenied();
      if (!isUuid(profileId)) throw notFound();
      const profile = (
        await tx.execute<{ organizationId: string; status: string }>(sql`
          select p.organization_id as "organizationId",p.status from manufacturer_profile p
          join organizations o on o.id=p.organization_id and o.type='manufacturer'
          where p.id=${profileId}::uuid for no key update of p`)
      ).rows[0];
      if (!profile) throw notFound();
      // Archiving takes the same profile lock. Read its committed state after acquiring that lock.
      const archived = await tx.execute(sql`select 1 from public.admin_registry_state where profile_id=${profileId}::uuid and archived`);
      if (archived.rows.length) throw notFound();
      if (profile.status !== 'verified')
        throw new ProblemException(409, 'profile_not_verified', 'Уровень Tier задаётся у проверенного профиля.');
      return parseResponse(
        profileTierChangeResultSchema,
        await writeTierSelection(tx, { profileId, organizationId: profile.organizationId, tier, actor, source: 'manual', ip }),
        'уровень Tier',
      );
    });
  }
}

@ApiTags('profiles')
@Controller('v1/profiles/:profileId/tier')
export class ProfileTierController {
  constructor(private readonly tiers: ProfileTierService) {}
  @Put()
  @CanInClass('tier.edit', 'c_imbc')
  change(@Auth() auth: AuthContext, @Param('profileId') profileId: string, @Body() body: unknown, @Req() req: Request) {
    return this.tiers.change(auth.user, profileId, body, auditIp(req));
  }
}
