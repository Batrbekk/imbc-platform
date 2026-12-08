import { reportPersonnelChecks } from './portal-diligence-projection.js';
import { sql, type SQL } from 'drizzle-orm';
import { smeDiligenceJournalSchema, smeDiligenceRunDetailSchema, type SmeDiligenceFilters } from '@imbc/contracts';
import type { Database } from '../../database/database.module.js';
import { notFound } from '../../common/actor-transaction.js';
export const rows = sql`with entries as (
 select j.id,j.profile_id,j.bin,j.company_name,j.expert_name,j.basis,j.started_at,j.state,j.failure,j.report_id,r.checked_on,r.projection->>'risk' risk,
 case when j.task_id is null then 'imbc' else 'operator' end initiator,t.thread_id
 from sme_diligence_run j left join portal_diligence_report r on r.id=j.report_id left join portal_diligence_task t on t.id=j.task_id
 union all
 select r.id,r.profile_id,r.bin,r.projection#>>'{overview,companyName}',null,null,r.published_at,'succeeded',null,r.id,r.checked_on,r.projection->>'risk',
 case when t.id is not null then 'operator' end,t.thread_id
 from portal_diligence_report r left join portal_diligence_task t on t.report_id=r.id where not exists(select 1 from sme_diligence_run j where j.report_id=r.id)
)`;
const row = sql`jsonb_build_object('id',e.id,'profileId',e.profile_id,'bin',e.bin,'companyName',e.company_name,'expertName',e.expert_name,'initiator',e.initiator,'state',e.state,'risk',e.risk,'reportId',e.report_id,'checkedAt',e.checked_on,'startedAt',e.started_at,'failure',e.failure)`;
export async function journalView(tx: Database, f: SmeDiligenceFilters) {
  const where: SQL[] = [];
  if(f.profileId) where.push(sql`e.profile_id=${f.profileId}::uuid`);
  if(f.state) where.push(sql`e.state='succeeded'`);
  if (f.q) where.push(sql`(strpos(lower(coalesce(e.company_name,'')),lower(${f.q}))>0 or strpos(e.bin,${f.q})>0)`);
  if (f.risk) {
    const v = Array.isArray(f.risk) ? f.risk : [f.risk];
    where.push(
      sql`e.risk in (${sql.join(
        v.map((k) => sql`${k}`),
        sql`,`,
      )})`,
    );
  }
  if (f.initiator) {
    const v = Array.isArray(f.initiator) ? f.initiator : [f.initiator];
    where.push(
      sql`e.initiator in (${sql.join(
        v.map((k) => sql`${k}`),
        sql`,`,
      )})`,
    );
  }
  const day = sql`coalesce(checked_on,(started_at at time zone 'Asia/Almaty')::date)`;
  if (f.from) where.push(sql`${day}>=${f.from}::date`);
  if (f.to) where.push(sql`${day}<=${f.to}::date`);
  const order =
    f.sort === 'name'
      ? sql`lower(company_name) asc nulls last,id`
      : f.sort === 'oldest'
        ? sql`${day},started_at,id`
        : sql`${day} desc,started_at desc,id desc`;
  const v = (
    await tx.execute<{
      v: unknown;
    }>(sql`${rows},matched as(select * from entries e where ${where.length ? sql.join(where, sql` and `) : sql`true`}), page as(select e.*,row_number() over(order by ${order}) rn from matched e order by ${order} limit ${f.limit} offset ${f.offset})
 select jsonb_build_object('limit',${f.limit}::int,'offset',${f.offset}::int,'total',(select count(*) from matched),'items',coalesce((select jsonb_agg(${row} order by rn) from page e),'[]'::jsonb),'summary',(select jsonb_build_object('reports',count(*) filter(where state='succeeded'),'lowRisk',count(*) filter(where risk='green'),'otherRisk',count(*) filter(where risk in ('amber','red')),'pendingRequests',(select count(*) from portal_diligence_task where completed_at is null)) from entries)) v`)
  ).rows[0]!.v;
  return smeDiligenceJournalSchema.parse(v);
}
export async function journalDetail(tx: Database, id: string, withStaffChecks = false) {
  const v = (
    await tx.execute<{ v: unknown }>(
      sql`${rows} select ${row}||jsonb_build_object('basis',e.basis,'threadId',e.thread_id,'report',case when r.id is not null then r.projection||jsonb_build_object('id',r.id,'checkedAt',r.checked_on) end) v from entries e left join portal_diligence_report r on r.id=e.report_id where e.id=${id}::uuid`,
    )
  ).rows[0]?.v;
  if (!v) throw notFound();
  const detail = smeDiligenceRunDetailSchema.parse(v);
  if (withStaffChecks && detail.report && detail.profileId) {
    detail.report.staffChecks = await reportPersonnelChecks(tx, detail.report.id, detail.profileId, detail.bin);
  }
  return detail;
}
