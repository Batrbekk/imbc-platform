/**
 * Реестр участников программы AGAR/CDP (IMBC-23/24, OP-01; комментарий Специалиста IMBC от 03.12.2026): годовой
 * состав `agar_program_participant` по всем компаниям, а не по одной карточке. Только чтение по существующему праву
 * `imbc_records.read` (SME и ГД IMBC, `c_imbc`, область «все»; GEN-08) — те же проверки, что у записей AGAR/CDP
 * компании (agar-cdp-scope.ts). Новых действий политики нет (NFR-06). Метка источника состава не читается: у роли
 * приложения на неё нет права (0063); дата изменения — столбец `updated_at` (0120).
 */
import { Inject, Injectable } from '@nestjs/common';
import { agarRosterPageSchema, agarRosterQuerySchema, type AgarRosterPage } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { ActorDenied, actorTransaction } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import { parseOrThrow } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';

export const AGAR_ROSTER_ROUTE = '/v1/imbc/agar-participants';
/** Текст поиска — подстрока названия или начало БИН, без шаблонов LIKE из ввода. */
const literal = (value: string) => value.replace(/[\\%_]/g, (c) => '\\' + c);

type Row = {
  year: number;
  years: number[];
  counts: AgarRosterPage['counts'];
  summaryTotal: number;
  total: number;
  items: (Omit<AgarRosterPage['items'][number], 'updatedAt'> & { updatedAt: string })[];
};

@Injectable()
export class AgarRosterService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}

  participants(actor: AuthUser, query: unknown, ip: string | null): Promise<AgarRosterPage> {
    const f = parseOrThrow(agarRosterQuerySchema, query);
    return actorTransaction(
      this.pool,
      this.audit,
      actor,
      { action: 'imbc_records.read', dataClass: 'c_imbc', route: AGAR_ROSTER_ROUTE, ip },
      async (tx) => {
        // Как runAgarAction: действующая учётная запись IMBC, роль SME или ГД, право на все записи класса C.
        const actual = (
          await tx.execute<{ role: AuthUser['role']; organizationId: string; type: string }>(sql`
          select a.role,a.organization_id as "organizationId",o.type from user_accounts a
          join organizations o on o.id=a.organization_id where a.id=${actor.id} and a.state='active' for share of o`)
        ).rows[0];
        if (
          !actual ||
          actual.role !== actor.role ||
          actual.organizationId !== actor.organizationId ||
          actual.type !== 'imbc' ||
          !['expert', 'director'].includes(actual.role) ||
          (await policyForTransaction(tx)).can(actual.role, 'imbc_records.read', 'c_imbc') !== 'all'
        )
          throw new ActorDenied('Нет прав на записи AGAR/CDP.');
        const search = f.q ? literal(f.q) : null;
        const row = (
          await tx.execute<Row>(sql`
          with current_year as (select extract(year from current_timestamp at time zone 'Asia/Almaty')::int as y),
          chosen as (
            -- Тот же год, что у блока AGAR на «Обзоре»: последний загруженный не позже текущего.
            select coalesce(${f.year ?? null}::int,
              (select max(program_year)::int from agar_program_participant, current_year where program_year<=y),
              (select y from current_year)) as year
          ),
          cohort as materialized (
            select a.profile_id,a.program_year::int as year,a.status,a.updated_at,o.name as "organizationName",o.bin
            from agar_program_participant a
            join chosen on a.program_year=chosen.year
            join manufacturer_profile p on p.id=a.profile_id
            join organizations o on o.id=p.organization_id
            where ${search === null ? sql`true` : sql`(o.name ilike '%'||${search}||'%' or o.bin like ${search}||'%')`}
          ),
          selected as materialized (
            select * from cohort where ${f.status ? sql`status=${f.status}` : sql`true`}
          ),
          page as (
            select s.*,
              (select count(*)::int from agar_cdp_record r where r.profile_id=s.profile_id) as records,
              exists(select 1 from catalog_visible c where c.profile_id=s.profile_id
                and catalog_projection_current(c.profile_id)) as catalogued
            from selected s order by s."organizationName",s.profile_id limit ${f.limit} offset ${f.offset}
          )
          select (select year from chosen) as year,
            coalesce((select jsonb_agg(y order by y desc) from (select distinct program_year::int as y from agar_program_participant) d),'[]'::jsonb) as years,
            jsonb_build_object(
              'under_assessment',(select count(*)::int from cohort where status='under_assessment'),
              'recommendations_issued',(select count(*)::int from cohort where status='recommendations_issued'),
              'in_implementation',(select count(*)::int from cohort where status='in_implementation'),
              'ceased',(select count(*)::int from cohort where status='ceased')) as counts,
            (select count(*)::int from cohort) as "summaryTotal",
            (select count(*)::int from selected) as total,
            coalesce((select jsonb_agg(jsonb_build_object('profileId',profile_id,'organizationName',"organizationName",'bin',bin,
              'year',year,'status',status,'records',records,'catalogued',catalogued,
              'updatedAt',to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
              order by "organizationName",profile_id) from page),'[]'::jsonb) as items`)
        ).rows[0]!;
        return parseResponse(agarRosterPageSchema, { ...row, offset: f.offset, limit: f.limit }, 'AGAR roster');
      },
    );
  }
}
