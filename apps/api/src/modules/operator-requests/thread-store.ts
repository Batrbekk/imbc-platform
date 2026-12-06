import { sql, type SQL } from 'drizzle-orm';
import type {
  PortalInquiryAppend,
  PortalInquiryAttachment,
  PortalInquiryCreate,
  PortalInquiryDetail,
  PortalInquiryList,
  PortalInquiryListQuery,
  PortalInquiryRead,
} from '@imbc/contracts';
import type { Database } from '../../database/database.module.js';
import { sqlState } from '../../database/lock-waits.js';
import { ProblemException } from '../../common/problem.js';
import type { AuthUser } from '../auth/auth.types.js';

export interface InquiryStoredAttachment extends PortalInquiryAttachment {
  storageKey: string;
  sha256: string;
}
export type InquiryNativeEvent = (event: { threadId: string; messageId: string }) => Promise<void>;
export type InquiryLegacyAnswer = (candidate: {
  kind: 'imbc_request' | 'operator_request';
  id: string;
  updatedAt: string;
}) => Promise<unknown>;

async function value<T>(tx: Database, query: SQL): Promise<T> {
  try {
    return (await tx.execute<{ v: T }>(query)).rows[0]!.v;
  } catch (error) {
    const code = sqlState(error);
    if (code === 'PI404') throw new ProblemException(404, 'not_found', 'Не найдено');
    if (code === 'PI403') throw new ProblemException(403, 'forbidden', 'Нет доступа');
    if (code === 'PI409') throw new ProblemException(409, 'conflict', 'Данные изменились или ключ уже использован');
    if (code === 'PI400') throw new ProblemException(400, 'validation', 'Недопустимые данные запроса');
    throw error;
  }
}
const and = (parts: SQL[]) => (parts.length ? sql.join(parts, sql` and `) : sql`true`);
const options = (field: string, values: string[]) => sql`item->>${field} = ANY(${sql.param(values)}::text[])`;
async function list(tx: Database, a: AuthUser, q: PortalInquiryListQuery): Promise<PortalInquiryList> {
  const base: SQL[] = [],
    refined: SQL[] = [];
  if (q.q)
    base.push(
      sql`position(lower(${q.q}) in lower(concat_ws(' ',item->>'displayId',item->>'subject',item->>'counterpartyName',item->>'authorName',item#>>'{staffDirect,operator}',item#>>'{staffDirect,manufacturer}',item->>'sectionKind',item#>>'{profile,organizationName}',first_body)))>0`,
    );
  if (q.counterparty.length) base.push(options('counterparty', q.counterparty));
  if (q.author.length) base.push(options('authorName', q.author));
  // SME-07: «Тип / Контрагент». A direct dialogue belongs to both parties; a DD request is not an ordinary operator thread.
  if (q.type.length)
    base.push(
      sql`(${sql.join(
        q.type.map((type) =>
          type === 'diligence'
            ? sql`dd`
            : sql`(item->>'direction'='direct' or (not dd and item->>'counterparty'=${type === 'operators' ? 'operator' : 'manufacturer'}))`,
        ),
        sql` or `,
      )})`,
    );
  if (q.from) base.push(sql`(created_time at time zone 'Asia/Almaty')::date>=${q.from}::date`);
  if (q.to) base.push(sql`(created_time at time zone 'Asia/Almaty')::date<=${q.to}::date`);
  // A-38: «Ожидает ответа» also selects a legacy request closed without a reply (the same rule as the KPI below).
  if (q.status.length)
    refined.push(options('status', q.status.includes('open') && !q.status.includes('closed_without_reply') ? [...q.status, 'closed_without_reply'] : q.status));
  if (q.anonymous) refined.push(sql`(item->>'anonymous')::boolean`);
  const dir = q.direction === 'all' ? sql`true` : sql`item->>'direction'=${q.direction}`;
  const sort = {
    id: sql`number`,
    date: sql`created_time`,
    author: sql`lower(item->>'authorName')`,
    recipient: sql`lower(item->>'counterpartyName')`,
    status: sql`item->>'status'`,
    subject: sql`lower(item->>'subject')`,
  }[q.sort];
  const order = q.order === 'desc' ? sql`desc` : sql`asc`;
  // IMBC-18: the director receives the SME projection (SQL maps the role), including its DD flag and direct tab.
  const staff = a.role === 'expert' || a.role === 'director' ? sql`true` : sql`false`;
  return value(
    tx,
    sql`with receipt as materialized(select portal_inquiry_snapshot(${a.id},${a.organizationId},pg_current_snapshot()) stamp),
    scoped as materialized(select r.*,exists(select 1 from portal_diligence_task d where d.thread_id=r.id) dd from portal_inquiry_rows(${a.id},${a.organizationId},null) r),
    base as materialized(select * from scoped where ${and(base)}), f as materialized(select * from base where ${and(refined)}),
    page as(select case when ${staff} then item||jsonb_build_object('diligence',dd) else item end item,row_number() over(order by ${sort} ${order} nulls last,id ${order}) ord from f where ${dir} order by ord offset ${q.offset} limit ${q.limit})
    select jsonb_build_object('items',(select coalesce(jsonb_agg(item order by ord),'[]'::jsonb) from page),'total',(select count(*) from f where ${dir}),
    'offset',${q.offset}::int,'limit',${q.limit}::int,'tabs',(select jsonb_build_object('all',count(*),'incoming',count(*)filter(where item->>'direction'='incoming'),'outgoing',count(*)filter(where item->>'direction'='outgoing')) || CASE WHEN ${staff} THEN jsonb_build_object('direct',count(*)filter(where item->>'direction'='direct')) ELSE '{}'::jsonb END from f),
    -- A-38 (OP-11, MAK-18): two user states only; a legacy request closed without a reply has no reply — «Ожидает ответа».
    'kpis',(select jsonb_build_object('all',count(*),'waiting',count(*)filter(where item->>'status' in ('open','closed_without_reply')),'replied',count(*)filter(where item->>'status'='received_reply'),'private',count(*)filter(where (item->>'anonymous')::boolean)) from base where ${dir}),
    'unreadCount',(select count(*) from scoped where not (item->>'isRead')::boolean),
    'unreadRepliedCount',(select count(*) from scoped where not (item->>'isRead')::boolean and item->>'status'='received_reply'),
    'authors',(select coalesce(jsonb_agg(name order by name),'[]'::jsonb) from (select distinct item->>'authorName' name from scoped where item->>'authorName' is not null) names),
    'asOf',(select stamp from receipt)) v`,
  );
}
async function detail(tx: Database, a: AuthUser, id: string): Promise<PortalInquiryDetail> {
  const result = await value<PortalInquiryDetail | null>(
    tx,
    sql`select (select jsonb_build_object('thread',item,'messages',portal_inquiry_messages_for(${a.id},${a.organizationId},${id}),
    'canReply',portal_inquiry_can_reply(${a.id},${a.organizationId},${id})) from portal_inquiry_rows(${a.id},${a.organizationId},${id})) v`,
  );
  if (!result) throw new ProblemException(404, 'not_found', 'Не найдено');
  return result;
}
export const inquiryStore = {
  recipients:(tx:Database,a:AuthUser,q:{kind:'operator'|'manufacturer';q:string})=>value<{items:{id:string;name:string}[]}>(tx,sql`select portal_inquiry_recipients(${a.id},${a.organizationId},${q.kind},${q.q}) v`),
  list,
  detail,
  async create(tx: Database, a: AuthUser, p: PortalInquiryCreate, key: string, afterNative?: InquiryNativeEvent) {
    const result = await value<{ id: string; event?: Parameters<InquiryNativeEvent>[0] }>(
      tx,
      sql`select portal_inquiry_create(${a.id},${a.organizationId},${key},${JSON.stringify(p)}::jsonb)v`,
    );
    if (result.event && afterNative) await afterNative(result.event);
    return detail(tx, a, result.id);
  },
  async append(
    tx: Database,
    a: AuthUser,
    id: string,
    p: PortalInquiryAppend,
    key: string,
    legacyAnswer?: InquiryLegacyAnswer,
    afterNative?: InquiryNativeEvent,
  ) {
    const args = sql`${a.id},${a.organizationId},${id},${key},${JSON.stringify(p)}::jsonb`;
    const prep = await value<{ replay?: true; legacy?: Parameters<InquiryLegacyAnswer>[0] }>(
      tx,
      sql`select portal_inquiry_prepare(${args})v`,
    );
    if (!prep.replay) {
      if (prep.legacy) {
        if (!legacyAnswer) throw new ProblemException(409, 'conflict', 'Ответ требует обработки исходного обращения');
        await legacyAnswer(prep.legacy);
      }
      const event = await value<Parameters<InquiryNativeEvent>[0] | null>(
        tx,
        sql`select portal_inquiry_append(${args})v`,
      );
      if (event && afterNative) await afterNative(event);
    }
    return detail(tx, a, id);
  },
  async markRead(tx: Database, a: AuthUser, id: string, p: PortalInquiryRead) {
    await value(tx, sql`select portal_inquiry_mark(${a.id},${a.organizationId},${id},${p.version},${p.isRead})v`);
    return p;
  },
  async readAll(tx: Database, a: AuthUser, asOf: string) {
    return {
      updated: await value<number>(
        tx,
        sql`select portal_inquiry_mark_all(${a.id},${a.organizationId},${asOf}::timestamptz)v`,
      ),
    };
  },
  async registerAttachment(tx: Database, a: AuthUser, f: InquiryStoredAttachment): Promise<PortalInquiryAttachment> {
    await value(
      tx,
      sql`select portal_inquiry_register_file(${a.id},${a.organizationId},${f.id},${f.name},${f.mimeType},${f.sizeBytes},${f.storageKey},${f.sha256})v`,
    );
    return { id: f.id, name: f.name, mimeType: f.mimeType, sizeBytes: f.sizeBytes };
  },
  /** P1-03: removes the author's own upload that no message has taken; returns its object key (or 404). */
  async discardAttachment(tx: Database, a: AuthUser, f: string): Promise<string> {
    return value(tx, sql`select portal_inquiry_discard_file(${a.id},${a.organizationId},${f})v`);
  },
  async getAttachment(tx: Database, a: AuthUser, id: string, fileId: string): Promise<InquiryStoredAttachment> {
    return value(tx, sql`select portal_inquiry_file(${a.id},${a.organizationId},${id},${fileId})v`);
  },
};
