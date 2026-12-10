import { IMBC_ASSESSMENT_BANDS, IMBC_ASSESSMENT_BOUNDARY, type CatalogFilter, type ImbcAssessmentBand, type Locale, type Role } from '@imbc/contracts';
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import { selectedTierSql } from '../profiles/profile-tier.js';
import { projectionGuard } from './projection-guard.js';
import { tier3LineSql } from './catalog-tier3-lines.js';

/** Neither row membership nor filtered totals may reveal Tier 3 or the AGAR roster to a reader without its policy. */
export function assertOverviewFiltersAllowed(f: CatalogFilter, products: boolean, publicAgar = products, unpublished = false, profileStatus = false, diligence = false, assessment = false) {
  if ((!products && f.productTier3 !== undefined) || (!publicAgar && f.agarYear !== undefined) || (!unpublished && f.register === 'unpublished') ||
    // «Оценка IMBC» (B12): отбор по диапазону раскрывает оценку компании — только `imbc_assessment.filter` (GEN-08).
    (!assessment && f.assessment?.length) ||
    // «Проверка Adata» (delta v1.4): каталог и его разовая выгрузка; Pull API и сводки обзора фильтр не принимают.
    (!diligence && f.adata !== undefined) ||
    // REV-04: статус анкеты фильтруют только роли IMBC, читающие все профили (GEN-08).
    (!profileStatus && f.profileStatus?.length))
    throw new ProblemException(403, 'forbidden', 'Нет прав на это действие');
}

/**
 * P1-07: a saved selection (subscription create/edit) is checked by the same rule as the catalogue search and its export:
 * Tier 3 and the AGAR roster need `tier.read_products`, «Проверка Adata» is open to catalogue readers (delta v1.4,
 * 30.11.2026); staff-only filters never reach a subscription. Every delivery re-checks it in `prepareExport`.
 */
export async function assertSavedSelectionAllowed(tx: Database, role: Role, filters: Omit<CatalogFilter, 'page' | 'pageSize'>) {
  const { policyForTransaction } = await import('../../common/policy.js');
  const products = !!(await policyForTransaction(tx)).can(role, 'tier.read_products', 'a_register');
  assertOverviewFiltersAllowed({ ...filters, page: 1, pageSize: 25 }, products, products, false, false, true);
}

/**
 * «Оценка IMBC» (B12 от 03.12.2026): попадает ли процент в диапазон — по правилу границ из контрактов
 * (IMBC_ASSESSMENT_BOUNDARY), одному для счётчиков «Обзора», отбора и подписей интерфейса.
 */
export function assessmentBandSql(percent: SQLWrapper, key: ImbcAssessmentBand): SQL {
  const band = IMBC_ASSESSMENT_BANDS.find((value) => value.key === key)!;
  return IMBC_ASSESSMENT_BOUNDARY === 'lower'
    ? sql`(${percent}>=${band.from} and ${band.to === 100 ? sql`${percent}<=100` : sql`${percent}<${band.to}`})`
    : sql`(${band.from === 0 ? sql`${percent}>=0` : sql`${percent}>${band.from}`} and ${percent}<=${band.to})`;
}
/** Текущая оценка профиля (вид imbc_assessment_current, 0122) в одном из диапазонов. */
export const hasAssessmentBand = (profile: SQLWrapper, keys: readonly ImbcAssessmentBand[]) => sql`exists(
  select 1 from imbc_assessment_current assessment where assessment.profile_id=${profile}
    and (${sql.join(keys.map((key) => assessmentBandSql(sql`assessment.percent`, key)), sql` or `)}))`;

/** A company with multiple published regions contributes zero to the unknown group. */
export const lacksPublishedRegion=(profile:SQLWrapper)=>sql`not exists(select from catalog_profile_facet rf where rf.profile_id=${profile} and rf.facet='region')`;

/** Current qualification is both in the public projection and in the exact verified producer graph. */
// «Tier 3: N» на обзоре (прототип metrics.tier3) — продукция Tier 3 или уровень компании Tier 3, выбранный экспертом.
export const hasCurrentTier3 = (profile: SQLWrapper, projectionCache = true) => sql<boolean>`(
  ${projectionGuard(profile, projectionCache)} and ${hasExpectedTier3Product(profile)})`;
/** The Tier 3 product half of `hasCurrentTier3`, for a profile already checked by `catalog_projection_current` in this snapshot. */
const hasExpectedTier3Product = (profile: SQLWrapper) => sql<boolean>`exists (
    select 1 from catalog_tier3_product t
    join lateral agar_cdp_expected_tier3(t.profile_id) e on e.product_line_identity_id=t.product_line_identity_id
    where t.profile_id=${profile}
  )`;

/** Presence uses only published profiles; additional catalogue filters must not turn a loaded year into a missing one. */
export async function requestedAgarRoster(tx: Database, year: number) {
  const { rows } = await tx.execute<{loaded: boolean}>(sql`
    select exists (select 1 from agar_program_participant a
      join catalog_visible c on c.profile_id=a.profile_id and catalog_projection_current_cached(c.profile_id)
      where a.program_year=${year}) as loaded`);
  return { year, loaded: rows[0]!.loaded };
}

/**
 * `matched` selects the request's profiles from `catalog_visible`. Callers pass the set they have already checked with
 * `catalog_projection_current` in the same repeatable-read snapshot (`dashboardV2`), so the guard is not evaluated again
 * for every row here (OPR-31…34: one evaluation per profile and request).
 */
// Owner's remarks 03.12.2026, item 7: a retired dictionary value is not a type of the overview (its chart and choices);
// its positions still count in the product and group totals.
/**
 * `roster`: `'omit'` — the caller already holds the filter-independent AGAR summary (the web takes it from the nationwide
 * answer, header `x-imbc-overview-roster: omit`); an SQL predicate — the exact current catalogue of this snapshot
 * (the unfiltered `matched` set), so the roster needs no projection guard of its own; `undefined` — the guard runs
 * once per distinct participant profile (`offset 0` keeps the planner from pushing it below the `distinct`).
 */
export async function overviewFacts(tx: Database, matched: SQL, f: CatalogFilter, locale: Locale, canReadProducts: boolean, canReadAgar = canReadProducts, roster?: 'omit' | SQL, hideTier3Lines = false) {
  const [production] = (await tx.execute<{ products: number; groups: unknown; types: unknown; tier3Manufacturers?: number; assessment: unknown }>(sql`
    with matched as materialized (
      select profile_id, organization_id from catalog_visible where ${matched}
    ), lines as materialized (
      select m.profile_id, e.code, g.code as "group", coalesce(primary_label.name, russian_label.name, e.code) as label,
        e.retired_at is not null as retired
      from matched m
      join profile_section s on s.profile_id=m.profile_id and s.organization_id=m.organization_id and s.kind='products'
      join section_revision r on r.id=s.verified_revision_id and r.profile_section_id=s.id
        and r.organization_id=s.organization_id and r.state='verified'
      join product_line l on l.section_revision_id=r.id and l.organization_id=r.organization_id
      join product_line_identity i on i.id=l.identity_id and i.profile_id=m.profile_id and i.organization_id=m.organization_id
      left join dictionary_entry e on e.id=l.commodity_type_id
      left join dictionary_entry g on g.id=e.parent_entry_id and g.code in ('A','B','C','D','E')
      left join dictionary_entry_translation primary_label on primary_label.dictionary_entry_id=e.id and primary_label.language=${locale}
      left join dictionary_entry_translation russian_label on russian_label.dictionary_entry_id=e.id and russian_label.language='ru'
      where true
        ${hideTier3Lines ? sql`and not ${tier3LineSql(sql`m.profile_id`, sql`i.id`)}` : sql``}
        ${f.group?.length ? sql`and (g.code=any(${sql.param(f.group)}::text[]) ${f.group.includes('none')?sql`or g.id is null`:sql``})` : sql``}
        ${f.type?.length ? sql`and e.code=any(${sql.param(f.type)}::text[])` : sql``}

    )
    select (select count(*)::int from lines) as products,
      (select coalesce(jsonb_agg(g order by g."group"),'[]'::jsonb)
        from(select "group",count(*)::int as count from lines where "group" is not null group by "group") g) as groups,
      (select coalesce(jsonb_agg(t order by t.count desc,t.code),'[]'::jsonb)
        from(select code,"group",label,count(distinct profile_id)::int as count from lines where code is not null and not retired group by code,"group",label) t) as types
      ${canReadProducts? sql`,(select count(*)::int from matched m where ${hasExpectedTier3Product(sql`m.profile_id`)} or ${selectedTierSql(sql`m.profile_id`)}='tier_3') as "tier3Manufacturers"`:sql``},
      -- «Оценка IMBC» (B12): только число заводов выборки в каждом диапазоне; сами проценты в ответ не попадают.
      (select jsonb_build_object('assessed',count(*)::int,'bands',jsonb_build_object(
          ${sql.join(IMBC_ASSESSMENT_BANDS.map(({ key }) => sql`${key}::text,count(*) filter (where ${assessmentBandSql(sql`a.percent`, key)})::int`), sql`,`)}))
        from matched m join imbc_assessment_current a on a.profile_id=m.profile_id) as assessment
    `)).rows;
  if (!production) throw new Error('Missing overview aggregate');
  const { tier3Manufacturers, assessment, ...facts } = production;
  if (!canReadAgar || roster === 'omit') return { production: facts, assessment, ...(canReadProducts ? {tier3Manufacturers} : {}) };
  // This denominator is the visible annual roster, independent of the temporary dashboard filters.
  // Draft/withdrawn profiles must not affect the year, the public aggregate or the catalogue drill-down.
  const [agar] = (await tx.execute(sql`
    with candidates as materialized (
      select a.program_year,a.status,a.profile_id from agar_program_participant a
      join catalog_visible c on c.profile_id=a.profile_id
      where ${f.agarYear !== undefined ? sql`a.program_year=${f.agarYear}`
        : sql`a.program_year<=extract(year from current_timestamp at time zone 'Asia/Almaty')::integer`}
        ${roster ? sql`and ${roster}` : sql``}
    ), current_profiles as materialized (
      ${roster ? sql`select distinct profile_id from candidates`
        : sql`select profile_id from (select distinct profile_id from candidates offset 0) d where catalog_projection_current_cached(d.profile_id)`}
    ), visible as materialized (
      select c.program_year,c.status from candidates c join current_profiles p on p.profile_id=c.profile_id
    ), cohort as (
      select coalesce(${f.agarYear ?? null}::int,max(program_year),extract(year from current_timestamp at time zone 'Asia/Almaty')::integer) as year
      from visible
    )
    select y.year,count(v.status)::int as total,
      jsonb_build_object('under_assessment',count(*) filter (where v.status='under_assessment'),
        'recommendations_issued',count(*) filter (where v.status='recommendations_issued'),
        'in_implementation',count(*) filter (where v.status='in_implementation'),
        'ceased',count(*) filter (where v.status='ceased')) as counts
    from cohort y left join visible v on v.program_year=y.year group by y.year
  `)).rows;
  return { production: facts, assessment, ...(canReadProducts ? {tier3Manufacturers} : {}), agar };
}
