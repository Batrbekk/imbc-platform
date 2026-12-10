import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type pg from 'pg';
import { z } from 'zod';
import {
  portalNewsAdminQuery,
  portalNewsDigest,
  portalNewsDigestWrite,
  portalNewsQuery,
  portalNewsEditorialEntry,
  portalNewsEditorialList,
  portalNewsEntry,
  portalNewsList,
  portalNewsWrite,
  type PortalNewsQuery,
} from '@imbc/contracts';
import { policyForTransaction } from '../../common/policy.js';
import { actorTransaction, ActorDenied, isUuid, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { parseOrThrow, ProblemException } from '../../common/problem.js';
import { parseResponse } from '../../common/response.js';
import { PG_POOL, type Database } from '../../database/database.module.js';
import type { AuthUser } from '../auth/auth.types.js';
const conflict = () => new ProblemException(409, 'conflict', 'Редакция изменилась или ключ уже использован');
const actorOrg = { operator: 'operator', observer: 'observer', director: 'imbc', administrator: 'imbc' } as const;
const id = (v: string) => {
  if (!isUuid(v)) throw notFound();
  return v;
};
const token = z.uuid();
const release = z.strictObject({ version: z.int().positive(), state: z.enum(['hidden', 'published']) });
const edit = z.strictObject({ version: z.int().positive(), item: portalNewsWrite });
const remove = z.strictObject({ version: z.int().positive() });
const localeName = (lang: string) =>
  sql`coalesce(nullif(case when ${lang}::text='en' then c.name_en else c.name_ru end,''),c.name_ru)`;
export const current = sql`n.archived_at is null and n.state='published' and(n.profile_id is null or(c.profile_id is not null and catalog_projection_current(c.profile_id)))
 and(n.trigger_type<>'project' or exists(select 1 from lps_entry lp join lps_company lc on lc.id=lp.lps_company_id and lc.deleted_at is null where 'project:'||lp.id::text=n.event_key and lp.deleted_at is null and lp.manufacturer_profile_id is not distinct from n.profile_id))
 and(n.trigger_type<>'site' or c.site_surveyed)`;
/**
 * P2-10 (QA 02.12.2026): every automatic «project» item had the same heading of 0068 («Опубликован проект локализации»),
 * so several events could not be told apart in the feed. While the heading is still that automatic one (not edited
 * in the editorial), the reader gets «Новый проект по локализации: <компания> — <объект>» of the project of the event.
 * Company and object are the fields every news reader (operator, observer, director) already reads in the projects
 * (lps_observer_open_project, LPS-09). Read time only: stored items and the editorial copy are not changed.
 */
const PROJECT_AUTO_HEADING = { kk: 'Жергіліктендіру жобасы жарияланды', ru: 'Опубликован проект локализации', en: 'Localization project published' };
// P2-02 (0124): the kk heading of 0068/0123 before «Жергіліктендіру»; an item stored with it is still the automatic heading.
const PROJECT_AUTO_HEADING_0068 = { ...PROJECT_AUTO_HEADING, kk: 'Оқшаулау жобасы жарияланды' };
const PROJECT_HEADING = { kk: 'Жаңа жергіліктендіру жобасы', ru: 'Новый проект по локализации', en: 'New localization project' };
const projectTitle = (l: string) => sql`(select ${JSON.stringify(PROJECT_HEADING)}::jsonb->>${l}||': '||lc.name||' — '||
 left(regexp_replace(btrim(lp.scope_description),'[[:space:]]+',' ','g'),120)
 from lps_entry lp join lps_company lc on lc.id=lp.lps_company_id where 'project:'||lp.id::text=n.event_key)`;
const publicTitle = (l: string) => sql`case when n.source='auto' and n.trigger_type='project'
 and n.title_i18n in(${JSON.stringify(PROJECT_AUTO_HEADING)}::jsonb,${JSON.stringify(PROJECT_AUTO_HEADING_0068)}::jsonb) then coalesce(${projectTitle(l)},n.title_i18n->>${l}) else n.title_i18n->>${l} end`;
export const publicItem = (
  l: string,
) => sql`jsonb_build_object('id',n.id,'category',n.category,'trigger',n.trigger_type,'source',n.source,'company',
 case when n.profile_id is not null then jsonb_build_object('id',n.profile_id,'name',${localeName(l)}) end,'target',n.target_section,'title',${publicTitle(l)},'body',n.body_i18n->>${l},'publishedAt',n.published_at)`;
const editorial = sql`jsonb_build_object('id',n.id,'category',n.category,'trigger',n.trigger_type,'source',n.source,'state',n.state,'profileId',n.profile_id,
 'companyName',c.name_ru,'target',n.target_section,'title',n.title_i18n,'body',n.body_i18n,'publishedAt',n.published_at,'updatedAt',n.updated_at,'version',n.version)`;
export const join = sql`from portal_news_item n left join catalog_visible c on c.profile_id=n.profile_id`;
const categoryCopy = {
  en: { audits: 'Site surveys', products: 'Products', company: 'Company information' },
  ru: { audits: 'Обследования', products: 'Продукция', company: 'Сведения о компании' },
  kk: { audits: 'Тексерулер', products: 'Өнім', company: 'Компания туралы мәліметтер' },
};
const predicates = (q: PortalNewsQuery) => {
  const a: SQL[] = [sql`true`];
  if (q.q)
    a.push(
      sql`(position(lower(${q.q}) in lower(concat_ws(' ',item->>'title',item->>'body',item#>>'{company,name}',${JSON.stringify(categoryCopy[q.language])}::jsonb->>(item->>'category'))))>0)`,
    );
  if (q.category.length) a.push(sql`item->>'category'=ANY(${sql.param(q.category)}::text[])`);
  if (q.trigger.length) a.push(sql`item->>'trigger'=ANY(${sql.param(q.trigger)}::text[])`);
  if (q.company.length) a.push(sql`(item#>>'{company,id}')::uuid=ANY(${sql.param(q.company)}::uuid[])`);
  if (q.from) a.push(sql`(published_at at time zone 'Asia/Almaty')::date>=${q.from}::date`);
  if (q.to) a.push(sql`(published_at at time zone 'Asia/Almaty')::date<=${q.to}::date`);
  return sql.join(a, sql` AND `);
};
@Injectable()
export class PortalNewsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  private run<T>(a: AuthUser, manage: boolean, path: string, ip: string | null, work: (tx: Database) => Promise<T>) {
    const act = manage ? 'news.manage' : 'news.read';
    return actorTransaction(
      this.pool,
      this.audit,
      a,
      { action: act, dataClass: manage ? 'e_administration' : 'a_register', route: path, ip },
      async (tx) => {
        const db = (
          await tx.execute<{ role: string; org: string; type: string }>(
            sql`select u.role,u.organization_id org,o.type from user_accounts u join organizations o on o.id=u.organization_id where u.id=${a.id} and u.state='active' for share of o`,
          )
        ).rows[0];
        if (
          !db ||
          db.org !== a.organizationId ||
          db.role !== a.role ||
          db.type !== a.organizationType ||
          !(a.role in actorOrg) ||
          actorOrg[a.role as keyof typeof actorOrg] !== db.type ||
          (manage ? a.role !== 'administrator' : !['operator', 'observer', 'director'].includes(a.role))
        )
          throw new ActorDenied();
        return work(tx);
      },
    );
  }
  async list(a: AuthUser, input: unknown, ip: string | null, includeTriggerFacet = false) {
    const q = parseOrThrow(portalNewsQuery, input);
    const seek = q.cursor?.split('~');
    return this.run(a, false, '/v1/news', ip, async (tx) => {
      const { rows } = await tx.execute<{
        v: unknown;
      }>(sql`with all_items as materialized(select ${publicItem(q.language)} item,n.published_at,n.id ${join} where ${current}),
   filtered as materialized(select * from all_items where ${predicates(q)}), windowed as materialized(select * from filtered ${seek ? sql`where(published_at,id)<(${seek[0]}::timestamptz,${seek[1]}::uuid)` : sql``} order by published_at desc,id desc limit ${q.limit + 1} offset ${q.offset}), page as(select * from windowed order by published_at desc,id desc limit ${q.limit})
   select jsonb_build_object('items',(select coalesce(jsonb_agg(item order by published_at desc,id desc),'[]')from page),'total',(select count(*)from filtered),
   'offset',${q.offset}::int,'limit',${q.limit}::int,'nextCursor',case when (select count(*) from windowed)>${q.limit} then (select to_char(published_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')||'~'||id::text from page order by published_at,id limit 1) end,'companies',(select coalesce(jsonb_agg(v order by v->>'name',v->>'id'),'[]')from(select distinct item->'company' v from all_items where item->'company'<>'null')v),
   'categories',(select coalesce(jsonb_agg(v order by v),'[]')from(select distinct item->>'category' v from all_items)v)
   ${includeTriggerFacet ? sql`, 'triggers',(select coalesce(jsonb_agg(v order by v),'[]')from(select distinct item->>'trigger' v from all_items)v)` : sql``})v`);
      return parseResponse(portalNewsList, rows[0]?.v, 'news');
    });
  }
  /**
   * OP-07: the regular news page requires no email consent;
   * the digest is the news of the previous calendar week or month (Asia/Almaty) shown on the news page. Email delivery requires its own opt-in.
   */
  digest(a: AuthUser, ip: string | null) {
    return this.run(a, false, '/v1/news/digest', ip, (tx) => this.readDigest(tx, a));
  }
  setDigest(a: AuthUser, raw: unknown, ip: string | null) {
    const input = parseOrThrow(portalNewsDigestWrite, raw);
    return this.run(a, false, '/v1/news/digest', ip, async (tx) => {
      const prev = (
        await tx.execute<{ version: number; enabled: boolean; frequency: string; email_enabled: boolean }>(
          sql`select version,enabled,frequency,email_since is not null email_enabled from portal_news_digest where user_id=${a.id} and org_id=${a.organizationId} and role=${a.role} for update`,
        )
      ).rows[0];
      if ((prev?.version ?? 0) !== input.expectedVersion) throw conflict();
      if (input.emailEnabled && a.role !== 'operator') throw new ActorDenied();
      const email = a.role === 'operator' && input.enabled && input.frequency !== 'immediate' && (input.emailEnabled ?? prev?.email_enabled ?? false);
      if (prev && prev.email_enabled === email && prev.enabled === input.enabled && prev.frequency === input.frequency) return this.readDigest(tx, a);
      const written = prev
        ? await tx.execute(
            sql`update portal_news_digest set email_since=case when ${email} then case when frequency=${input.frequency} then coalesce(email_since,now()) else now() end end,enabled=${input.enabled},frequency=${input.frequency},version=version+1,updated_at=clock_timestamp() where user_id=${a.id} and org_id=${a.organizationId} and role=${a.role}`,
          )
        : await tx.execute(
            sql`insert into portal_news_digest(user_id,org_id,role,enabled,frequency,email_since) values(${a.id},${a.organizationId},${a.role},${input.enabled},${input.frequency},case when ${email} then now() end) on conflict do nothing`,
          );
      if (!written.rowCount) throw conflict();
      await this.audit.record(
        {
          userId: a.id,
          organizationId: a.organizationId,
          action: 'news.digest_changed',
          objectType: 'news',
          objectId: a.id,
          ip,
          diff: { emailEnabled: email, enabled: input.enabled, frequency: input.frequency },
        },
        tx,
      );
      return this.readDigest(tx, a);
    });
  }
  private async readDigest(tx: Database, a: AuthUser) {
    const row = (
      await tx.execute<{ v: unknown }>(sql`with s as(select d.email_since is not null email_enabled,coalesce(d.enabled,true) enabled,coalesce(d.frequency,'weekly') frequency,coalesce(d.version,0) version
       from (values(1)) seed(n) left join portal_news_digest d on d.user_id=${a.id} and d.org_id=${a.organizationId} and d.role=${a.role}),
       today as(select (clock_timestamp() at time zone 'Asia/Almaty')::date d)
       select jsonb_build_object('emailEnabled',s.email_enabled,'enabled',s.enabled,'frequency',s.frequency,'version',s.version,'period',case
        when s.enabled and s.frequency='weekly' then jsonb_build_object('from',(date_trunc('week',t.d)::date-7)::text,'to',(date_trunc('week',t.d)::date-1)::text)
        when s.enabled and s.frequency='monthly' then jsonb_build_object('from',(date_trunc('month',t.d)-interval '1 month')::date::text,'to',(date_trunc('month',t.d)::date-1)::text)
       end) v from s,today t`)
    ).rows[0];
    return parseResponse(portalNewsDigest, row?.v, 'news digest');
  }
  async detail(a: AuthUser, wanted: string, language: unknown, ip: string | null, includeProject=false) {
    id(wanted);
    const l = parseOrThrow(z.enum(['kk', 'ru', 'en']).default('kk'), language);
    return this.run(a, false, '/v1/news/:id', ip, async (tx) => {
      const project=includeProject && a.role==='operator' && (await policyForTransaction(tx)).can(a.role,'lps.read','g_lps')==='all'
        ? sql`||case when n.trigger_type='project' then jsonb_build_object('projectId',substring(n.event_key from 9)) else '{}'::jsonb end` : sql``;

      const row = (
        await tx.execute<{ v: unknown }>(sql`select ${publicItem(l)} ${project} v ${join} where n.id=${wanted} and ${current}`)
      ).rows[0];
      if (!row) throw notFound();
      return parseResponse(portalNewsEntry, row.v, 'news item');
    });
  }
  async companies(a: AuthUser, search: unknown, ip: string | null) {
    const q = parseOrThrow(z.string().trim().max(256).optional().default(''), search);
    return this.run(
      a,
      true,
      '/v1/admin/news/companies',
      ip,
      async (tx) =>
        (
          await tx.execute<{ id: string; name: string }>(
            sql`select profile_id id,name_ru name from catalog_visible where catalog_projection_current(profile_id) and position(lower(${q}) in lower(concat_ws(' ',name_ru,name_en)))>0 order by lower(name_ru),profile_id limit 30`,
          )
        ).rows,
    );
  }
  async adminList(a: AuthUser, input: unknown, ip: string | null) {
    const q = parseOrThrow(portalNewsAdminQuery, input);
    return this.run(a, true, '/v1/admin/news', ip, async (tx) => {
      const { rows } = await tx.execute<{
        v: unknown;
      }>(sql`with s as materialized(select ${editorial} item,n.updated_at,n.id ${join} where n.archived_at is null
   and position(lower(${q.q}) in lower(concat_ws(' ',n.title_i18n->>${q.language},n.body_i18n->>${q.language},c.name_ru,c.name_en,n.trigger_type)))>0
   and (cardinality(${sql.param(q.source)}::text[])=0 or n.source::text=any(${sql.param(q.source)}::text[]))
   and (cardinality(${sql.param(q.state)}::text[])=0 or n.state::text=any(${sql.param(q.state)}::text[]))),
   p as(select * from s order by updated_at desc,id desc limit ${q.limit} offset ${q.offset}) select jsonb_build_object('items',(select coalesce(jsonb_agg(item order by updated_at desc,id desc),'[]')from p),'total',(select count(*)from s),'offset',${q.offset}::int,'limit',${q.limit}::int)v`);
      return parseResponse(portalNewsEditorialList, rows[0]?.v, 'editorial news');
    });
  }
  async write(
    a: AuthUser,
    kind: 'create' | 'edit' | 'visibility' | 'remove',
    wanted: string | null,
    input: unknown,
    k: unknown,
    ip: string | null,
  ) {
    if (wanted) id(wanted);
    const key = parseOrThrow(token, k);
    const p =
      kind === 'create'
        ? parseOrThrow(portalNewsWrite, input)
        : kind === 'edit'
          ? parseOrThrow(edit, input)
          : kind === 'visibility'
            ? parseOrThrow(release, input)
            : parseOrThrow(remove, input);
    return this.run(a, true, '/v1/admin/news', ip, async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended('news:'||${a.id}::text||':'||${key}::text,0))`,
      );
      const fp = (
        await tx.execute<{ s: string }>(
          sql`select request_record_hash(${JSON.stringify({ kind, id: wanted, input: p })}::jsonb)s`,
        )
      ).rows[0]!.s;
      const replay = (
        await tx.execute<{ sha: string; v: unknown }>(
          sql`select input_sha sha,receipt v from portal_news_command where actor=${a.id} and key=${key}`,
        )
      ).rows[0];
      if (replay) {
        if (replay.sha !== fp) throw conflict();
        return replay.v;
      }
      const item = kind === 'create' ? portalNewsWrite.parse(p) : kind === 'edit' ? edit.parse(p).item : null;
      if (
        item?.profileId &&
        !(
          await tx.execute(
            sql`select 1 from catalog_visible where profile_id=${item.profileId} and catalog_projection_current(profile_id)`,
          )
        ).rowCount
      )
        throw notFound();
      let pk = wanted;
      let contentChanges: {titleChanged?:boolean; bodyChanged?:boolean} = {};
      let auditBefore: {state:string; category:string; version:number; archived:boolean} | null = null;
      if (item && kind === 'create') {
        pk = (
          await tx.execute<{
            id: string;
          }>(sql`insert into portal_news_item(category,profile_id,target_section,title_i18n,body_i18n,state,published_by,published_at)
    values(${item.category},${item.profileId},${item.target},${JSON.stringify(item.title)}::jsonb,${JSON.stringify(item.body)}::jsonb,${item.state},
    case when ${item.state}='published' then ${a.id}::uuid end,case when ${item.state}='published' then clock_timestamp() end)returning id`)
        ).rows[0]!.id;
      } else {
        const existing = (
          await tx.execute<{
            version: number;
            source: string;
            state: string;
            category: string;
            target: string | null;
            title_changed: boolean; body_changed: boolean;
            profile: string | null;
          }>(
            sql`select version,source,state,category,target_section target,profile_id profile,
              ${item ? sql`title_i18n IS DISTINCT FROM ${JSON.stringify(item.title)}::jsonb` : sql`false`} title_changed,
              ${item ? sql`body_i18n IS DISTINCT FROM ${JSON.stringify(item.body)}::jsonb` : sql`false`} body_changed
              from portal_news_item where id=${pk} and archived_at is null for no key update`,
          )
        ).rows[0];
        if (!existing) throw notFound();
        contentChanges = {...(existing.title_changed ? {titleChanged:true} : {}), ...(existing.body_changed ? {bodyChanged:true} : {})};
        auditBefore = {state:existing.state,category:existing.category,version:existing.version,archived:false};
        if (!('version' in p) || existing.version !== p.version) throw conflict();
        if (
          item &&
          existing.source === 'auto' &&
          (item.category !== existing.category ||
            item.target !== existing.target ||
            item.profileId !== existing.profile)
        )
          throw conflict();
        const state = item?.state ?? (kind === 'visibility' ? release.parse(p).state : existing.state);
        const update = item
          ? sql`title_i18n=${JSON.stringify(item.title)}::jsonb,body_i18n=${JSON.stringify(item.body)}::jsonb,
     ${existing.source === 'manual' ? sql`category=${item.category},profile_id=${item.profileId},target_section=${item.target},` : sql``}`
          : sql``;
        await tx.execute(sql`update portal_news_item set ${update} archived_at=case when ${kind}='remove' then clock_timestamp() else archived_at end,
     published_at=case when state<>'published' and ${state}='published' then clock_timestamp() else published_at end,
     published_by=case when state<>'published' and ${state}='published' then ${a.id}::uuid else published_by end,state=${state},version=version+1,updated_at=clock_timestamp() where id=${pk}`);
      }
      const receipt =
        kind === 'remove'
          ? { id: pk, removed: true }
          : parseResponse(
              portalNewsEditorialEntry,
              (await tx.execute<{ v: unknown }>(sql`select ${editorial} v ${join} where n.id=${pk}`)).rows[0]?.v,
              'editorial news write',
            );
      await tx.execute(
        sql`insert into portal_news_command(actor,key,input_sha,item_id,receipt)values(${a.id},${key},${fp},${pk},${JSON.stringify(receipt)}::jsonb)`,
      );
      await this.audit.record(
        {
          action: 'news.' + kind,
          userId: a.id,
          organizationId: a.organizationId,
          objectType: 'news',
          objectId: pk!,
          outcome: 'ok',
          ip,
          diff: { operation: kind, state: 'state' in receipt ? receipt.state : null, before:auditBefore,
            after: 'state' in receipt ? {state:receipt.state,category:receipt.category,version:receipt.version,archived:false,...contentChanges}
              : auditBefore ? {...auditBefore,version:auditBefore.version+1,archived:true} : null },
        },
        tx,
      );
      return receipt;
    });
  }
}
