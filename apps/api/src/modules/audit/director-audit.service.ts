import {
  AUDIT_EXPORT_MAX_ROWS,
  type DirectorAuditFilters,
  type DirectorAuditPage,
  type DirectorAuditEvent,
  directorAuditPageSchema,
  directorAuditDetailSchema,
} from '@imbc/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { DB, type Database } from '../../database/database.module.js';
import { AuditService } from '../../common/audit.service.js';
import { ProblemException } from '../../common/problem.js';
import type { PolicyEngine } from '../../common/policy.js';
import type { AuthUser } from '../auth/auth.types.js';
import { catalogSnapshot } from '../catalog/catalog-reader.js';
import { catalogAuthorityStream } from '../catalog/catalog-authority-stream.js';
import { canReadInternalProfileLink } from '../lps/lps-profile-visibility.js';
import { toEvent, publicRow, changes, objectName, adminOperationDiff, auditDiff, deniedRequest, type PublicRow } from './director-audit-projection.js';
const route = '/api/v1/audit/director/events';
/** AUD-03: the director and, by delta v1.4, the administrator read the full journal. Returns whether it is the administrator. */
function guard(actor: AuthUser, policy?: PolicyEngine): boolean {
  if (
    (actor.role !== 'director' && actor.role !== 'administrator') ||
    actor.organizationType !== 'imbc' ||
    policy?.can(actor.role, 'audit.read', 'e_administration') !== 'all'
  )
    throw new ProblemException(403, 'forbidden', 'Нет доступа к журналу.');
  return actor.role === 'administrator';
}
/**
 * Pack 1, item 9 (designer 06.12.2026): a one-off technical record of the data migration is not a business event of the
 * director's journal (rows, counts, event types and CSV agree). The administrator's journal keeps it.
 */
const DIRECTOR_HIDDEN_ACTIONS = ['migration.import_retyped'];
function where(f: DirectorAuditFilters, admin: boolean, actorId: string): SQL {
  const w = [sql`true`];
  if (!admin) w.push(sql`action<>all(${sql.param(DIRECTOR_HIDDEN_ACTIONS)}::text[])`);
  for (const [vals, col] of [
    [f.roles, sql`coalesce(actor_role,'unknown')`],
    [f.actions, sql`action`],
    [f.categories, sql`category`],
    [f.kinds, sql`kind`],
    [f.results, sql`result`],
  ] as const)
    if (vals.length) w.push(sql`${col}=any(${sql.param(vals)}::text[])`);
  if (f.userId) w.push(sql`user_id=${f.userId}::uuid`);
  if (f.organizationId) w.push(sql`organization_id=${f.organizationId}::uuid`);
  if (f.objectType) w.push(sql`object_type=${f.objectType}`);
  if (f.objectId) w.push(sql`object_id=${f.objectId}`);
  if (f.from) w.push(sql`at>=(${f.from}::date::timestamp at time zone 'Asia/Almaty')`);
  if (f.to) w.push(sql`at<((${f.to}::date+1)::timestamp at time zone 'Asia/Almaty')`);
  for (const term of f.q.split(/\s+/u).filter(Boolean))
    w.push(
      sql`position(lower(${term}) in lower(concat_ws(' ',actor_name,organization_name,actor_role,user_id,organization_id,action,category,kind,result,object_type,object_id,search_ip,${objectName(admin ? actorId : undefined)})))>0`,
    );
  // Filter only the reader's projection: rows, counts, facets and CSV membership disclose the same fields.
  return sql`with public_events as (${publicRow(admin)}), scoped as (select p.* from public_events p where ${sql.join(w, sql` and `)})`;
}
const orders = {
  recent: sql`at desc,id desc`,
  oldest: sql`at,id`,
  person: sql`lower(actor_name) nulls last,user_id nulls last,at desc,id desc`,
  object: sql`object_type,object_id nulls last,at desc,id desc`,
};
async function page(tx: Database, w: SQL, sort: DirectorAuditFilters['sort'], offset: number, limit: number, admin: boolean, actorId: string) {
  // AUD-03: the director reads the whole journal, so the object's display name is given to both readers.
  const rows = sql`${w}, picked as (select * from scoped order by ${orders[sort]} limit ${limit} offset ${offset})
      select p.*,${objectName(admin ? actorId : undefined)} as object_name from picked p order by ${orders[sort]}`;
  return (await tx.execute<PublicRow>(rows)).rows.map((r) => toEvent(r, admin));
}
function cell(v: string | null): string {
  const s = v ?? '';
  const safe = /^[\s\uFEFF]*[=+@-]/u.test(s) || /^[\t\r\n]/.test(s) ? "'" + s : s;
  return '"' + safe.replaceAll('"', '""') + '"';
}
const header =
  'event_id occurred_at action category result user_id user_name actor_role organization_id organization_name identity_source object_type object_id'.split(
    ' ',
  );
// AUD-03 (delta v1.4): both files carry the object name; the administrator's also the event type. QA-17: export the recorded IP only to the administrator.
const directorHeader = [...header, 'object_name'];
const adminHeader = [...header, 'event_kind', 'object_name', 'ip'];
function csvLine(e: DirectorAuditEvent, admin = false) {
  return (
    [
      e.id,
      e.at,
      e.action,
      e.category,
      e.result,
      e.actor.userId,
      e.actor.name,
      e.actor.role,
      e.actor.organizationId,
      e.actor.organizationName,
      e.actor.identitySource,
      e.object.type,
      e.object.id,
      ...(admin ? [e.kind ?? null, e.object.name ?? null, e.ip ?? null] : [e.object.name ?? null]),
    ]
      .map(cell)
      .join(',') + '\r\n'
  );
}
const tooLarge = () => new ProblemException(413, 'audit_export_too_large', 'Сузьте период или фильтры экспорта.');
@Injectable()
export class DirectorAuditService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}
  list(actor: AuthUser, f: DirectorAuditFilters & { limit: number; offset: number }) {
    return catalogSnapshot(this.db, this.audit, actor, 'audit.read', route, async (tx, a) => {
      const admin = guard(actor, a?.policy);
      const w = where(f, admin, actor.id);
      const stats = (
        await tx.execute<{ summary: DirectorAuditPage['summary']; facets: DirectorAuditPage['facets'] }>(sql`${w}
    select jsonb_build_object('entries',count(*),'denied',count(*) filter(where result='denied'),'success',count(*)filter(where result='success'),'failed',count(*)filter(where result='failed'),'users',count(distinct user_id),'organizations',count(distinct organization_id)) summary,
    jsonb_build_object('roles',coalesce(array_agg(distinct coalesce(actor_role,'unknown') order by coalesce(actor_role,'unknown')),'{}'),
      'actions',coalesce(array_agg(distinct action order by action),'{}'),'categories',coalesce(array_agg(distinct category order by category),'{}'),'results',coalesce(array_agg(distinct result order by result),'{}')) facets from scoped`)
      ).rows[0]!;
      return directorAuditPageSchema.parse({
        items: await page(tx, w, f.sort, f.offset, f.limit, admin, actor.id),
        total: stats.summary.entries,
        limit: f.limit,
        offset: f.offset,
        ...stats,
      });
    });
  }
  detail(actor: AuthUser, id: string) {
    return catalogSnapshot(this.db, this.audit, actor, 'audit.read', route + '/:id', async (tx, a) => {
      const admin = guard(actor, a?.policy);
      const r = (
        await tx.execute<PublicRow>(
          // P1-08 (wave 2): the event card shows the IP to both readers (the list and the CSV keep the reader's projection).
          sql`with public_events as (${publicRow(true, admin)}) select p.*,raw.diff,${objectName(admin ? actor.id : undefined)} as object_name from public_events p join audit_entries raw on raw.id=p.id where p.id=${id}::uuid
            ${admin ? sql`` : sql`and p.action<>all(${sql.param(DIRECTOR_HIDDEN_ACTIONS)}::text[])`}`,
        )
      ).rows[0];
      if (!r) throw new ProblemException(404, 'not_found', 'Событие не найдено.');
      // P1-08: an operation recorded as its new state only (LPS edit, subscription operations) gets the derived sides.
      const derived = r.action === 'lps.edit' || r.action.startsWith('export_subscription.');
      // P1-08 (owner's decision 05.12.2026): the director's card has the applicable «До» / «После» of the administrator's
      // sanitised projection (named business fields only); what a refused call tried stays the administrator's.
      const operation = admin && r.result === 'success' ? adminOperationDiff(r.action, r.diff) : null;
      return directorAuditDetailSchema.parse({
        ...toEvent(r, true),
        changes: changes(r.category, derived ? auditDiff(r.action, r.diff) : r.diff),
        ...(admin && r.action === 'access.denied'
          ? deniedRequest(r.stored_action)
          : operation ?? auditDiff(r.action, r.diff,
              r.object_type === 'lps_entry' && !!a && canReadInternalProfileLink(a.policy, actor.role))),
      });
    });
  }
  export(actor: AuthUser, f: DirectorAuditFilters, signal: AbortSignal) {
    return catalogAuthorityStream(
      this.db,
      this.audit,
      actor,
      'audit.read',
      route + '/export',
      async (tx, a) => {
        const admin = guard(actor, a.policy);
        const w = where(f, admin, actor.id);
        const count = (await tx.execute<{ n: number }>(sql`${w} select count(*)::int n from scoped`)).rows[0]!.n;
        if (count > AUDIT_EXPORT_MAX_ROWS) throw tooLarge();
        const chunks = [Buffer.from('\uFEFF' + (admin ? adminHeader : directorHeader).map(cell).join(',') + '\r\n')];
        let size = chunks[0]!.length;
        for (let offset = 0; offset < count; offset += 500) {
          if (signal.aborted) throw new ProblemException(503, 'request_aborted', 'Запрос прерван.');
          const chunk = Buffer.from((await page(tx, w, f.sort, offset, 500, admin, actor.id)).map((e) => csvLine(e, admin)).join(''));
          size += chunk.length;
          if (size > 16 * 1024 * 1024) throw tooLarge();
          chunks.push(chunk);
        }
        await this.audit.record(
          {
            userId: actor.id,
            organizationId: actor.organizationId,
            action: 'audit.export',
            objectType: 'audit_log',
            diff: { rowCount: count },
          },
          tx,
        );
        return { body: Buffer.concat(chunks, size), count };
      },
      signal,
    );
  }
}
