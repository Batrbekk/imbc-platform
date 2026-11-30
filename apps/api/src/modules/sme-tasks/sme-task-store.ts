import { sql, type SQL } from 'drizzle-orm';
import {
  smeTaskDetailSchema,
  smeTaskPageSchema,
  smeOverviewSchema,
  type SmeTaskKind,
  type SmeTaskListQuery,
} from '@imbc/contracts';
import type { AuthUser } from '../auth/auth.types.js';
import type { Database } from '../../database/database.module.js';
import { notFound } from '../../common/actor-transaction.js';
import { ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';

const ref = {
  initial_profile: 'assignment_id',
  profile_changes: 'assignment_id',
  site_inspection: 'survey_request_id',
  agar_assessment: 'agar_record_id',
  due_diligence: 'diligence_task_id',
} as const;
export const eventRef = (kind: SmeTaskKind) => sql.identifier(ref[kind]);
export const conflict = () => new ProblemException(409, 'sme_task_changed', 'Задача изменилась — обновите её.');
export const forbidden = () => new ProblemException(403, 'forbidden', 'Действие недоступно.');
const person = (alias: string) => {
  const t = sql.identifier(alias);
  return sql`case when ${t}.id is not null then jsonb_build_object('id',${t}.id,'name',nullif(${t}.full_name,'')) else null end`;
};
const predicate = (parts: SQL[]) => (parts.length ? sql.join(parts, sql` and `) : sql`true`);
/** A completed assessment ends this request, not subsequent independent work on the same programme record. */
export function assessmentFinished(operation: string, requestedAt: SQL) {
  const op = sql.identifier(operation);
  return sql`${op}.action='agar_cdp.updated' and (${op}.after_record->>'updated_at')::timestamptz>=${requestedAt} and (${op}.after_record->>'status' in ('technical_assessment_done','report_issued','recommendations_in_progress','recommendation_issued','discontinued') or exists(select 1 from audit_entries assessment where assessment.id=${op}.audit_entry_id and assessment.diff->>'assessmentStatus' in ('under_assessment','recommendations_issued','in_implementation','ceased')))`;
}
/** The canonical submission/request is itself the task. Events only supply non-profile ownership, history and survey receipts. */
function sources(a: AuthUser) {
  return sql`src as (
  select ra.id,case when ra.submission_mode='verified_changes' then 'profile_changes' else 'initial_profile' end kind,ra.profile_id,ra.received_at created_at,ra.closed_at,
    case when ra.close_reason='manufacturer_unlock' then 'cancelled' when ra.closed_at is not null then case when exists(select 1 from audit_entries au where au.action='review.submit_result' and au.object_type='review_assignment' and au.object_id=ra.id::text and au.diff->>'status'='returned') then 'returned' else 'completed' end end terminal,
    null::uuid thread_id,null::uuid product_id,ra.expert_id owner_id,ev.revision from review_assignment ra
    left join lateral(select revision from sme_task_event e where e.assignment_id=ra.id order by revision desc limit 1) ev on true
  union all
  select s.id,'site_inspection',s.profile_id,s.requested_at,case when ev.survey_result_id is not null then ev.occurred_at end,
    case when ev.survey_result_id is not null then 'completed' end,null,null,ev.owner_id,ev.revision from site_survey_request s
    left join lateral(select * from sme_task_event e where e.survey_request_id=s.id order by revision desc limit 1) ev on true
  union all
  select r.id,'agar_assessment',r.profile_id,proof.requested_at,done.at,
    case when done.status='discontinued' then 'cancelled' when done.at is not null then 'completed' end,null,proof.product_id,coalesce(ev.owner_id,done.actor),ev.revision
    from sme_task_agar_sources(${a.id},${a.organizationId}) proof join agar_cdp_record r on r.id=proof.record_id and r.kind='agar'
    left join lateral(select * from sme_task_event e where e.agar_record_id=r.id order by revision desc limit 1) ev on true
    left join lateral(select (op.after_record->>'updated_at')::timestamptz at, op.after_record->>'status' status,op.actor_id actor from agar_cdp_operation op
     where op.record_id=r.id and ${assessmentFinished('op', sql`proof.requested_at`)}
     order by (op.after_record->>'updated_at')::timestamptz,op.id limit 1) done on true
  union all
  select d.id,'due_diligence',d.profile_id,d.requested_at,d.completed_at,case when d.completed_at is not null then 'completed' end,d.thread_id,null,coalesce(d.resolved_by,ev.owner_id),ev.revision
    from portal_diligence_task d left join lateral(select * from sme_task_event e where e.diligence_task_id=d.id order by revision desc limit 1)ev on true
 ), ready as (select s.*,o.name company,o.bin,case when s.terminal is not null then s.terminal when s.owner_id is null then 'free' else 'in_progress' end status,${person('u')} owner from src s join manufacturer_profile p on p.id=s.profile_id join organizations o on o.id=p.organization_id left join user_accounts u on u.id=s.owner_id),
 tasks as (select ready.*,jsonb_build_object('id',id,'kind',kind,'profileId',profile_id,'company',company,'bin',bin,'createdAt',created_at,'closedAt',closed_at,'owner',owner,'status',status,'revision',coalesce(revision,0)::text,'threadId',case when ${a.role}='expert' then thread_id end,'productId',case when ${a.role}='expert' then product_id end) item from ready)`;
}
type SummaryRow = { id: string; kind: SmeTaskKind; profileId: string; productId: string | null; summary?: unknown };
/**
 * Сводка третьей строки задачи (прототип `task-views.js` `summary`): правки — число разделов, которые требуют проверки;
 * обследование — адрес названной площадки; AGAR — продукция из опубликованной редакции. Отдельные запросы по странице.
 */
async function withSummaries<T extends SummaryRow>(tx: Database, items: T[]): Promise<T[]> {
  const ids = (kind: SmeTaskKind) => items.filter((item) => item.kind === kind).map((item) => item.id);
  const changes = ids('profile_changes'),
    surveys = ids('site_inspection'),
    agar = items.filter((item) => item.kind === 'agar_assessment' && item.productId);
  const counts = new Map(
    changes.length
      ? (
          await tx.execute<{ id: string; n: number }>(sql`select review_assignment_id as id,count(*) filter(where review_required)::int as n
            from review_assignment_section where review_assignment_id=any(${sql.param(changes)}::uuid[]) group by review_assignment_id`)
        ).rows.map((row) => [row.id, row.n])
      : [],
  );
  const sited =
    surveys.length &&
    (await tx.execute<{ ok: boolean }>(sql`select to_regclass('public.sme_inspection_site') is not null as ok`)).rows[0]?.ok;
  const sites = new Map(
    sited
      ? (
          await tx.execute<{ id: string; site: string | null }>(sql`select s.request_id as id,
            nullif(concat_ws(', ',nullif(trim(ps.city),''),nullif(trim(ps.address),'')),'') as site
            from sme_inspection_site s join production_site ps on ps.id=s.production_site_id
            where s.kind='requested' and s.request_id=any(${sql.param(surveys)}::uuid[])`)
        ).rows.map((row) => [row.id, row.site])
      : [],
  );
  const products = agar.length
    ? (
        await tx.execute<{ profileId: string; identityId: string; nameRu: string | null; nameEn: string | null }>(sql`
          select ps.profile_id as "profileId",pl.identity_id as "identityId",pl.name_ru as "nameRu",pl.name_en as "nameEn"
          from profile_section ps join product_line pl on pl.section_revision_id=ps.verified_revision_id and pl.organization_id=ps.organization_id
          where ps.kind='products' and ps.profile_id=any(${sql.param(agar.map((item) => item.profileId))}::uuid[])
            and pl.identity_id=any(${sql.param(agar.map((item) => item.productId!))}::uuid[])`)
      ).rows
    : [];
  return items.map((item) => {
    const product = item.kind === 'agar_assessment'
      ? products.find((row) => row.profileId === item.profileId && row.identityId === item.productId)
      : undefined;
    return {
      ...item,
      summary: {
        changedSections: item.kind === 'profile_changes' ? (counts.get(item.id) ?? null) : null,
        site: item.kind === 'site_inspection' ? (sites.get(item.id) ?? null) : null,
        product: product ? { nameRu: product.nameRu, nameEn: product.nameEn } : null,
      },
    };
  });
}
export async function taskList(tx: Database, a: AuthUser, q: SmeTaskListQuery) {
  const where: SQL[] = [];
  if (q.kind) where.push(sql`kind=${q.kind}`);
  if (q.owner) where.push(q.owner === 'free' ? sql`owner_id is null` : sql`owner_id=${q.owner}::uuid`);
  if (q.q) where.push(sql`position(lower(${q.q}) in lower(concat_ws(' ',company,bin,id::text)))>0`);
  const open = sql`closed_at is null`,
    mine = sql`${open} and owner_id=${a.id}::uuid`,
    free = sql`${open} and owner_id is null`,
    done = sql`closed_at is not null`;
  const scope = { mine, free, done, in_progress: sql`closed_at is null and owner_id is not null`, all: sql`true` }[
      q.tab
    ],
    ord = {
      newest: sql`created_at desc,id desc,kind`,
      oldest: sql`created_at,id,kind`,
      company: sql`lower(company),created_at desc,id,kind`,
    }[q.sort];
  const result = (
    await tx.execute(sql`with ${sources(a)}, f as materialized(select * from tasks where ${predicate(where)}), page as(select item,row_number() over(order by ${ord}) rn from f where ${scope} order by rn limit ${q.limit} offset ${q.offset})
 select jsonb_build_object('items',(select coalesce(jsonb_agg(item order by rn),'[]') from page),'total',count(*) filter(where ${scope}),'limit',${q.limit}::int,'offset',${q.offset}::int,
 'tabs',jsonb_build_object('all',count(*),'free',count(*)filter(where ${free}),'mine',count(*)filter(where ${mine}),'done',count(*)filter(where ${done}),'in_progress',count(*)filter(where closed_at is null and owner_id is not null)),
 'assignees',(select coalesce(jsonb_agg(person order by person->>'name',person->>'id'),'[]') from (select ${person('u')}||jsonb_build_object('open',(select count(*) from tasks where owner_id=u.id and closed_at is null)) person from user_accounts u join organizations o on o.id=u.organization_id where u.role='expert' and u.state='active' and o.type='imbc' and u.organization_id=${a.organizationId}::uuid) active),
 'owners',(select coalesce(jsonb_agg(v order by v->>'name',v->>'id'),'[]') from (select distinct owner v from tasks where owner is not null union select ${person('u')} from user_accounts u join organizations o on o.id=u.organization_id where u.state='active' and u.role='expert' and o.type='imbc') people)) v from f`)
  ).rows[0]!.v as { items: SummaryRow[] };
  return parseResponse(smeTaskPageSchema, { ...result, items: await withSummaries(tx, result.items) }, 'список задач');
}
export async function taskDetail(tx: Database, a: AuthUser, kind: SmeTaskKind, id: string) {
  const column = eventRef(kind);
  const excludePlanned=kind==='site_inspection'&&a.role==='expert'&&(await tx.execute<{ok:boolean}>(sql`select to_regclass('public.sme_planned_inspection_site') is not null as ok`)).rows[0]?.ok
    ? sql`and not exists(select 1 from sme_planned_inspection_site planned where planned.result_id=s.id)`:sql``;
  const value = (
    await tx.execute(sql`with ${sources(a)} select jsonb_build_object('task',t.item,
 'history',(select coalesce(jsonb_agg(jsonb_build_object('revision',e.revision::text,'at',e.occurred_at,'action',e.action,'actor',${person('au')},'owner',${person('ow')},'previousOwner',${person('prev')},'comment',e.comment) order by e.revision desc),'[]') from sme_task_event e join user_accounts au on au.id=e.actor_id left join user_accounts ow on ow.id=e.owner_id left join user_accounts prev on prev.id=e.previous_owner_id where e.${column}=t.id),
 'surveyResults',case when ${a.role}='expert' and t.kind='site_inspection' and t.status='in_progress' and t.owner_id=${a.id}::uuid then (select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'visitOn',s.visit_started_on,'result',s.result) order by s.recorded_at desc,s.id),'[]') from site_survey_record s where s.profile_id=t.profile_id and s.source='expert' and s.recorded_at>=t.created_at and s.visit_started_on>=(t.created_at at time zone 'Asia/Almaty')::date ${excludePlanned} and not exists(select 1 from sme_task_event other where other.survey_result_id=s.id)) else '[]'::jsonb end) v from tasks t where t.id=${id}::uuid and t.kind=${kind}`)
  ).rows[0]?.v;
  if (!value) throw notFound();
  const detail=parseResponse(smeTaskDetailSchema,value,'задача');
  if (kind==='site_inspection' && detail.surveyResults.length) {
    // Before 0087 an unsited legacy request could be associated with a separate verified record.
    // Once a site is named, only the atomic field result can prove the same site/revision.
    const installed=(await tx.execute<{ok:boolean}>(sql`select to_regclass('public.sme_inspection_site') is not null as ok`)).rows[0]?.ok;
    if(installed && (await tx.execute(sql`select 1 from sme_inspection_site where request_id=${id}::uuid and kind='requested'`)).rows.length) return {...detail,surveyResults:[]};

  }
  return detail;
}
export async function taskOverview(tx: Database, a: AuthUser) {
  const value = (
    await tx.execute(sql`with ${sources(a)}, open_tasks as materialized(select * from tasks where closed_at is null),
 actionable as (select item,row_number() over(order by (owner_id is not null) desc,created_at,id,kind) rn from open_tasks where owner_id is null or owner_id=${a.id}::uuid order by rn limit 4),
 mail as materialized(select * from portal_inquiry_rows(${a.id},${a.organizationId},null)), incoming as materialized(select * from mail where item->>'direction'='incoming' and item->>'status'='open'),
 recent as (select coalesce(d.id,i.id) id,i.id thread,i.item->>'subject' subject,coalesce(d.company,i.item->>'counterpartyName') company,coalesce((i.item->>'updatedAt')::timestamptz,i.created_time) at,case when d.id is not null then 'due_diligence' else 'inquiry' end kind from incoming i left join open_tasks d on d.thread_id=i.id
 union all select d.id,d.thread_id,m.item->>'subject',d.company,coalesce((m.item->>'updatedAt')::timestamptz,d.created_at),'due_diligence' from open_tasks d join mail m on m.id=d.thread_id where d.kind='due_diligence' and not exists(select 1 from incoming i where i.id=d.thread_id)),
 recent4 as (select * from recent order by at desc,id limit 4),
 roster as materialized(select a.program_year,a.status from agar_program_participant a join catalog_visible c on c.profile_id=a.profile_id and catalog_projection_current(c.profile_id) where a.program_year<=extract(year from current_timestamp at time zone 'Asia/Almaty')),
 yr as(select coalesce(max(program_year),extract(year from current_timestamp at time zone 'Asia/Almaty')::int) as year from roster)
 select jsonb_build_object('free',count(*)filter(where owner_id is null),'mine',count(*)filter(where owner_id=${a.id}::uuid),'pendingDiligence',count(*)filter(where kind='due_diligence'),'unanswered',(select count(*) from incoming),'upcoming',(select coalesce(jsonb_agg(item order by rn),'[]') from actionable),
 'recent',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'threadId',thread,'subject',subject,'company',company,'date',at,'kind',kind) order by at desc,id),'[]') from recent4),
 'agar',(select jsonb_build_object('year',y.year,'total',count(r.status),'rosterLoaded',count(r.status)>0,'counts',jsonb_build_object('under_assessment',count(*)filter(where r.status='under_assessment'),'recommendations_issued',count(*)filter(where r.status='recommendations_issued'),'in_implementation',count(*)filter(where r.status='in_implementation'),'ceased',count(*)filter(where r.status='ceased'))) from yr y left join roster r on r.program_year=y.year group by y.year)) v from open_tasks`)
  ).rows[0]!.v as { upcoming: SummaryRow[] };
  return parseResponse(smeOverviewSchema, { ...value, upcoming: await withSummaries(tx, value.upcoming) }, 'обзор задач');
}
