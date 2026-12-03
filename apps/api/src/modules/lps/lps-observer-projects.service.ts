import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type pg from 'pg';
import {
  lpsObserverProjectListSchema,
  lpsObserverProjectQuerySchema,
  lpsObserverProjectOverviewQuerySchema,
  lpsObserverProjectOverviewSchema,
  lpsObserverProjectSchema,
  lpsUuidSchema,
  type LpsObserverProjectOverviewQuery,
  type LpsObserverProject,
  type LpsPotential,
} from '@imbc/contracts';
import { PG_POOL, type Database } from '../../database/database.module.js';
import { actorTransaction, ActorDenied, notFound } from '../../common/actor-transaction.js';
import { AuditService } from '../../common/audit.service.js';
import { policyForTransaction } from '../../common/policy.js';
import type { AuthUser } from '../auth/auth.types.js';
import { lpsOperatorOrder, lpsOperatorReferences, publicOperatorReference } from './lps-operator-query.js';
import { LPS_AUDIT_ROUTES, type LpsAuditRoute } from './lps-audit-routes.js';
type Context = { actor: AuthUser; ip: string | null };
const selected = (q: LpsObserverProjectOverviewQuery) => {
  const clauses: SQL[] = [];
  if (q.q) {
    const pattern = '%' + q.q.replace(/[\\%_]/g, '\\$&') + '%';
    clauses.push(sql`(e.company_name ilike ${pattern} or e.scope_description ilike ${pattern})`);
  }
  if (q.statusIds.length) clauses.push(sql`e.status_id=any(${sql.param(q.statusIds)}::uuid[])`);
  if (q.potentials.length) clauses.push(sql`e.localization_potential=any(${sql.param(q.potentials)}::text[])`);
  for (const [keys, field] of [
    [q.regionIds, sql`e.regions`],
    [q.commodityTypeIds, sql`e.commodity_types`],
  ] as const) {
    if (keys.length)
      clauses.push(
        sql`(${field} && ${sql.param(keys.filter((k) => k !== 'unknown'))}::uuid[] or (${keys.includes('unknown')} and cardinality(${field})=0))`,
      );
  }
  return clauses.length ? sql.join(clauses, sql` and `) : sql`true`;
};
type Raw = {
  id: string;
  company_name: string;
  scope_description: string;
  status_id: string;
  regions: string[];
  commodity_types: string[];
  localization_potential: LpsPotential | null;
  planned_launch: string | null;
  manufacturer_profile_id: string | null;
};
const columns = sql`e.id,e.company_name,e.scope_description,e.status_id,e.regions,e.commodity_types,e.localization_potential,e.planned_launch,e.manufacturer_profile_id`;
async function project(tx: Database, rows: Raw[], locale: string): Promise<LpsObserverProject[]> {
  const refs = await lpsOperatorReferences(
    tx,
    [...new Set(rows.flatMap((r) => [r.status_id, ...r.regions, ...r.commodity_types]))],
    locale,
  );
  const names = (ids: string[]) =>
    ids
      .map((id) => refs.get(id)!)
      .sort((a, b) => a.referenceOrder - b.referenceOrder)
      .map(publicOperatorReference);
  return rows.map((r) =>
    lpsObserverProjectSchema.parse({
      id: r.id,
      companyName: r.company_name,
      scopeDescription: r.scope_description,
      status: publicOperatorReference(refs.get(r.status_id)!),
      regions: names(r.regions),
      commodityTypes: names(r.commodity_types),
      potential: r.localization_potential,
      plannedLaunch: r.planned_launch,
      manufacturerProfileId: r.manufacturer_profile_id,
    }),
  );
}
@Injectable()
export class LpsObserverProjectsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  private run<T>(c: Context, route: LpsAuditRoute, op: (tx: Database) => Promise<T>) {
    return actorTransaction(
      this.pool,
      this.audit,
      c.actor,
      { action: 'lps.read_open_projects', dataClass: 'g_lps', route, ip: c.ip },
      async (tx) => {
        const actor = (
          await tx.execute<{ id: string }>(
            sql`select u.id from user_accounts u join organizations o on o.id=u.organization_id where u.id=${c.actor.id} and u.organization_id=${c.actor.organizationId} and u.role='observer' and u.state='active' and o.type='observer' for share of o`,
          )
        ).rows[0];
        if (
          !actor ||
          c.actor.role !== 'observer' ||
          c.actor.organizationType !== 'observer' ||
          (await policyForTransaction(tx)).can('observer', 'lps.read_open_projects', 'g_lps') !== 'all'
        )
          throw new ActorDenied();
        // Same order as the staff writers: dictionary labels and project edits cannot change between the page and its references.
        await tx.execute(sql`select pg_advisory_xact_lock_shared(2146711107,3)`);
        await tx.execute(sql`select pg_advisory_xact_lock_shared(2146711110,0)`);
        return op(tx);
      },
    );
  }
  list(c: Context, input: unknown) {
    const q = lpsObserverProjectQuerySchema.parse(input);
    return this.run(c, LPS_AUDIT_ROUTES.observerProjects, async (tx) => {
      const where = selected(q);
      const page = (
        await tx.execute<Raw>(
          sql`select ${columns} from lps_observer_open_project e cross join lateral(select e.company_name name) c where ${where} order by ${lpsOperatorOrder({ ...q, commodityGroupIds: [] })} limit ${q.limit} offset ${q.offset}`,
        )
      ).rows;
      const total = (
        await tx.execute<{ n: number }>(sql`select count(*)::int n from lps_observer_open_project e where ${where}`)
      ).rows[0]!.n;
      return lpsObserverProjectListSchema.parse({
        items: await project(tx, page, q.locale),
        total,
        limit: q.limit,
        offset: q.offset,
      });
    });
  }
  detail(c: Context, input: unknown, locale: string) {
    const id = lpsUuidSchema.parse(input);
    return this.run(c, LPS_AUDIT_ROUTES.observerProject, async (tx) => {
      const rows = (await tx.execute<Raw>(sql`select ${columns} from lps_observer_open_project e where e.id=${id}`))
        .rows;
      if (!rows.length) throw notFound();
      return (await project(tx, rows, locale))[0]!;
    });
  }
  overview(c: Context, input: unknown) {
    const q = lpsObserverProjectOverviewQuerySchema.parse(input);
    return this.run(c, LPS_AUDIT_ROUTES.observerProjectOverview, async (tx) => {
      const matrix = { ...q, statusIds: [], potentials: [] },
        cohort = selected(matrix),
        typeScope = selected({ ...matrix, commodityTypeIds: [] });
      const values = (
        await tx.execute<{ kind: string; id: string | null; potential: LpsPotential | null; count: number }>(sql`
   with matched as materialized(select status_id,localization_potential,regions from lps_observer_open_project e where ${cohort}),
   types as(select commodity_types from lps_observer_open_project e where ${typeScope})
   select 'all' kind,null::uuid id,null::text potential,count(*)::int count from matched
   union all select 'status',status_id,null,count(*)::int from matched group by status_id
   union all select 'matrix',status_id,localization_potential,count(*)::int from matched group by status_id,localization_potential
   union all select 'region',loc.id,null,count(*)::int from matched m left join lateral unnest(m.regions) loc(id) on true group by loc.id
   union all select 'type',t.id,null,count(*)::int from types m left join lateral unnest(m.commodity_types) t(id) on true group by t.id`)
      ).rows;
      const refs = await lpsOperatorReferences(tx, [...new Set(values.flatMap((x) => (x.id ? [x.id] : [])))], q.locale);
      const rank = (id: string | null) => (id ? refs.get(id)!.referenceOrder : Infinity);
      const bucket = (kind: string) =>
        values
          .filter((x) => x.kind === kind)
          .sort((a, b) => rank(a.id) - rank(b.id))
          .map((x) => ({ reference: x.id ? publicOperatorReference(refs.get(x.id)!) : null, count: x.count }));
      const priority = (value: LpsPotential | null) => (value === null ? 3 : ['high', 'medium', 'low'].indexOf(value));
      // Owner decision 03.12.2026: the «Инвестиции, USD» and «Новые рабочие места» totals, as the operator gets them.
      // Rows and filters are the open projection's own (the same as the list and the «Всего» tile); only the two sums
      // of the record leave SQL, never a per-project value. The open projection itself stays without financial fields.
      const [sums] = (
        await tx.execute<{ investmentUsd: string | null; newJobs: string | null }>(sql`
   select sum(x.investment_usd)::text "investmentUsd", sum(x.new_jobs)::text "newJobs"
   from lps_observer_open_project e join lps_entry x on x.id=e.id and x.deleted_at is null where ${selected(q)}`)
      ).rows;
      return lpsObserverProjectOverviewSchema.parse({
        totalEntries: values.find((x) => x.kind === 'all')!.count,
        statuses: bucket('status'),
        regions: bucket('region'),
        commodityTypes: bucket('type'),
        potentialByStatus: values
          .filter((x) => x.kind === 'matrix')
          .sort((a, b) => rank(a.id) - rank(b.id) || priority(a.potential) - priority(b.potential))
          .map((x) => ({ statusId: x.id, potential: x.potential, count: x.count })),
        portfolio: {
          investmentUsd: sums?.investmentUsd ?? null,
          newJobs: sums?.newJobs == null ? null : Number(sums.newJobs),
        },
      });
    });
  }
}
