import { sql, type SQL } from 'drizzle-orm';
import { workRowSchema, workListSchema, staffWorkPageSchema, staffWorkPageSize, type WorkCreate } from '@imbc/contracts';
import { ActorDenied, notFound } from '../../common/actor-transaction.js';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';

export const invalid = () => new ProblemException(400, 'validation', 'Проверьте поля записи');
export const conflict = () => new ProblemException(409, 'work_conflict', 'Запись изменилась. Обновите данные.');
export const only = <T extends Record<string, unknown>>(tx: Database, q: SQL) =>
  tx.execute<T>(q).then((r) => r.rows[0]);
const utc = (c: SQL) => sql`to_char(${c} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const row = (actor: AuthUser) =>
  sql`jsonb_build_object('id',e.id,'kind',e.kind,'authorName',u.full_name,'own',e.author_user_id=${actor.id},'date',e.event_date,'version',e.version,'cooperation',e.cooperation_value,'engagementStage',e.engagement_stage,'text',e.body,'createdAt',${utc(sql`e.created_at`)},'updatedAt',${utc(sql`e.updated_at`)},'attachments',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'mimeType',f.media_type,'sizeBytes',f.size_bytes) order by f.created_at,f.id) from operator_relation_files f where f.entry_id=e.id and f.removed_at is null),'[]'::jsonb))`;
export async function listWork(tx: Database, a: AuthUser, p: string) {
  const facts = await only<{ items: unknown[]; confirmed: boolean | null; pending: boolean | null; review: unknown }>(
    tx,
    sql`select coalesce((select jsonb_agg(${row(a)} order by e.event_date desc,e.created_at desc,e.id desc) from operator_company_relations r join operator_relation_entries e on e.relation_id=r.id join user_accounts u on u.id=e.author_user_id where r.profile_id=${p} and r.operator_organization_id=${a.organizationId} and e.deleted_at is null),'[]'::jsonb) items, case when exists(select 1 from import_cooperation_fact f where f.profile_id=${p} and f.operator_organization_id=${a.organizationId} and f.confirmed) then true else m.confirmed end confirmed,m.decision='waiting' pending,case when m.id is not null then jsonb_build_object('requested',m.requested,'confirmed',m.confirmed,'decision',m.decision) end review from (values(1)) seed(n) left join works_with_mark m on m.profile_id=${p} and m.operator_organization_id=${a.organizationId}`,
  );
  const items = (facts?.items ?? []).map((i) => workRowSchema.parse(i)),
    counts = { cooperation: 0, visit: 0, note: 0 };
  for (const e of items) counts[e.kind]++;
  // OPR-19/20: project only an organisation code and its current mark. Never join authors, comments or files.
  // Both ends of the relationship must belong to the immutable major-operator registry.
  const peers = await tx.execute(sql`
    select peer.code as operator,
      coalesce(latest.engagement_stage, case when latest.cooperation_value or
        (latest.cooperation_value is null and (m.confirmed or exists(select 1 from import_cooperation_fact f where f.profile_id=${p} and f.operator_organization_id=peer.organization_id and f.confirmed)))
        then 'legacy_engaged' else 'none' end) as stage
    from canonical_major_operator viewer
    join organizations vo on vo.id=viewer.organization_id and vo.type='operator' and vo.is_major_operator
    join canonical_major_operator peer on peer.organization_id<>viewer.organization_id
    join organizations po on po.id=peer.organization_id and po.type='operator' and po.is_major_operator
    left join lateral (
      select e.cooperation_value,e.engagement_stage from operator_company_relations r
      join operator_relation_entries e on e.relation_id=r.id
      where r.profile_id=${p} and r.operator_organization_id=peer.organization_id
        and e.kind='cooperation' and e.deleted_at is null
      order by e.event_date desc,e.created_at desc,e.id desc limit 1
    ) latest on true
    left join works_with_mark m on m.profile_id=${p} and m.operator_organization_id=peer.organization_id
    where viewer.organization_id=${a.organizationId} order by peer.code`);
  const latest = items.find(i => i.kind === 'cooperation');
  return workListSchema.parse({
    items,
    counts,
    cooperation: latest?.cooperation ?? facts?.confirmed ?? null,
    engagementStage: latest?.engagementStage ?? null,
    peerMarks: peers.rows,
    legacyPending: facts?.pending ?? false,
    review: facts?.review ?? null,
  });
}
export async function listStaffWork(tx: Database, profileId: string, kind: 'note' | 'visit', offset: number) {
  const result = await tx.execute(sql`
    select e.id,e.kind,u.full_name "authorName",o.name "organizationName",e.event_date::text date,e.body text,
    case when e.kind='visit' then coalesce((
      select jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'mimeType',f.media_type,'sizeBytes',f.size_bytes)
        order by f.created_at,f.id)
      from operator_relation_files f where f.entry_id=e.id and f.removed_at is null
    ),'[]'::jsonb) else '[]'::jsonb end attachments,
    v.decision::text "legacyDecision"
    from operator_company_relations r
    join operator_relation_entries e on e.relation_id=r.id
    join user_accounts u on u.id=e.author_user_id
    join organizations o on o.id=r.operator_organization_id and o.type='operator'
    left join operator_visit_mark v on e.migrated_from='operator_visit_mark' and v.id=e.migrated_from_id
    where r.profile_id=${profileId} and e.kind=${kind} and e.deleted_at is null
    order by e.event_date desc,e.created_at desc,e.id desc limit ${staffWorkPageSize + 1} offset ${offset}
  `);
  // IMBC-04: the decision on a visit moved from the earlier page is read live from that mark, for IMBC readers only.
  const items = result.rows.slice(0, staffWorkPageSize).map(({ legacyDecision, ...row }) =>
    legacyDecision === null || legacyDecision === undefined ? row : { ...row, legacyDecision });
  return staffWorkPageSchema.parse({ items, hasMore: result.rows.length > staffWorkPageSize });
}
export async function relation(tx: Database, a: AuthUser, p: string, ensure: boolean) {
  if (ensure)
    await tx.execute(
      sql`insert into operator_company_relations(operator_organization_id,profile_id) values(${a.organizationId},${p}) on conflict do nothing`,
    );
  const r = await only<{ id: string }>(
    tx,
    sql`select id from operator_company_relations where operator_organization_id=${a.organizationId} and profile_id=${p}`,
  );
  if (!r) throw notFound();
  return r.id;
}
export async function writeEntry(
  tx: Database,
  a: AuthUser,
  p: string,
  id: string | null,
  version: number | null,
  b: WorkCreate | null,
) {
  const rel = await relation(tx, a, p, id === null);
  if (id) {
    const prev = await only<{ author: string; version: number; kind: string }>(
      tx,
      sql`select author_user_id as author,version,kind from operator_relation_entries where id=${id} and relation_id=${rel} and deleted_at is null for no key update`,
    );
    if (!prev) throw notFound();
    if (prev.author !== a.id) throw new ActorDenied();
    if (prev.version !== version) throw conflict();
    if (b && b.kind !== prev.kind) throw invalid();
    if (!b) {
      await tx.execute(
        sql`update operator_relation_entries set deleted_at=clock_timestamp(),version=version+1 where id=${id}`,
      );
      return { id, deleted: true as const };
    }
  }
  if (!b) throw invalid();
  const today = (await only<{ day: string }>(
    tx,
    sql`select (clock_timestamp() at time zone 'Asia/Almaty')::date::text as day`,
  ))!.day;
  if (b.kind === 'visit' && b.date > today) throw invalid();
  const date = b.kind === 'visit' ? b.date : today,
    stage = b.kind === 'cooperation' && typeof b.cooperation === 'string' ? b.cooperation : null,
    val = b.kind !== 'cooperation' ? null : typeof b.cooperation === 'boolean' ? b.cooperation : b.cooperation !== 'none';
  if (id)
    await tx.execute(
      sql`update operator_relation_entries set event_date=case when kind='visit' then ${date}::date else event_date end,cooperation_value=${val},engagement_stage=case when ${stage}::text is null and ${val}::boolean is true then nullif(engagement_stage,'none') else ${stage} end,body=${b.text},updated_at=clock_timestamp(),version=version+1 where id=${id}`,
    );
  else
    id = (await only<{ id: string }>(
      tx,
      sql`insert into operator_relation_entries(relation_id,operator_organization_id,kind,author_user_id,event_date,cooperation_value,engagement_stage,body) values(${rel},${a.organizationId},${b.kind},${a.id},${date},${val},${stage},${b.text}) returning id`,
    ))!.id;
  const ids = b.attachmentIds;
  if (ids.length) {
    const eligible = await tx.execute(
      sql`update operator_relation_files set entry_id=${id} where relation_id=${rel} and uploader=${a.id} and removed_at is null and (entry_id is null or entry_id=${id}) and id=any(${sql.param(ids)}::uuid[]) returning id`,
    );
    if (eligible.rows.length !== ids.length) throw notFound();
  }
  await tx.execute(
    sql`update operator_relation_files set removed_at=clock_timestamp() where entry_id=${id} and removed_at is null and not(id=any(${sql.param(ids)}::uuid[]))`,
  );
  const r = (await only<{ v: unknown }>(
    tx,
    sql`select ${row(a)} v from operator_relation_entries e join user_accounts u on u.id=e.author_user_id where e.id=${id}`,
  ))!;
  return workRowSchema.parse(r.v);
}
