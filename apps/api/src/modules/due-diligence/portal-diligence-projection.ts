import { portalDiligenceReportSchema, type PortalDiligenceReport } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import { ProblemException } from '../../common/problem.js';
import type { Database } from '../../database/database.module.js';
import { diligenceDefinition } from './catalog.js';
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown) => (typeof v === 'string' ? v : null);
const conflict = () =>
  new ProblemException(409, 'source_conflict', 'Значение уже получено из подтверждённого источника');
type Tax = PortalDiligenceReport['taxPayments'][number];
type Amounts = NonNullable<PortalDiligenceReport['contracts']>;
function fill(v: string | null, next: string | null) {
  if (next === null) return v;
  if (v !== null && v !== next) throw conflict();
  return next;
}
/** «Сведения о компании» of the report: what Adata returned for the company in its Main facts (MAN-06/07). */
export type DiligenceCompanyFacts = {
  director: string | null;
  founders: string[];
  registeredOn: string | null;
  legalForm: string | null;
};
const fact = (v: unknown, max: number) => {
  const t = typeof v === 'string' ? v.trim() : '';
  return t && t.length <= max ? t : null;
};
/** A value that does not fit the report contract is left out, never shortened or guessed (owner 06.12.2026: skip). */
export function companyFacts(legal: unknown): DiligenceCompanyFacts {
  const x = object(legal),
    on = fact(x.stateRegisteredOn, 10);
  return {
    director: fact(x.directorFullName, 512),
    founders: (Array.isArray(x.founders) ? x.founders : [])
      .map((v) => fact(v, 512))
      .filter((v): v is string => v !== null)
      .slice(0, 200),
    registeredOn: on && /^\d{4}-\d{2}-\d{2}$/.test(on) && !Number.isNaN(Date.parse(on)) ? on : null,
    legalForm: fact(x.legalForm, 240),
  };
}
/**
 * The Adata Main facts of the profile for this BIN: the receipt of the same Adata read as the due-diligence source
 * when there is one (IMBC-07: one read prefills and checks), otherwise the latest received one. No provider call.
 */
export async function diligenceCompanyFacts(
  tx: Database,
  profileId: string,
  bin: string,
  attemptId: string | null,
): Promise<DiligenceCompanyFacts> {
  const row = (
    await tx.execute<{ legal: unknown }>(
      sql`select m.legal from adata_main_snapshot m where m.profile_id=${profileId} and m.bin=${bin} order by (m.attempt_id is not distinct from ${attemptId}::uuid) desc,m.observed_at desc,m.id desc limit 1`,
    )
  ).rows[0];
  return companyFacts(row?.legal);
}
/**
 * Explicit allowlist. Never forward unknown provider fields, file links, narrative, internal notes or numeric proxies.
 * People: only the director and the founders of «Сведения о компании», from the Adata Main facts (owner 06.12.2026).
 * Values come only from the source; nothing is typed by hand (owner 06.12.2026).
 */
export function sanitizeDiligenceReport(
  src: {
    id: string;
    bin: string;
    companyName: string;
    checkedAt: string;
    risk: string;
    evidence: unknown;
    evaluation: unknown;
  },
  facts?: DiligenceCompanyFacts,
) {
  const years = new Map<number, Tax>(),
    hits = new Map<string, PortalDiligenceReport['registries'][number]>();
  let regime: string | null = null,
    contracts: Amounts | null = null;
  const tax = (y: number, a: string | null, p: string | null, b: string | null) => {
    const prev = years.get(y);
    years.set(y, {
      year: y,
      tax: fill(prev?.tax ?? null, a),
      payroll: fill(prev?.payroll ?? null, p),
      total: fill(prev?.total ?? null, b),
    });
  };
  const deal = (n: string | null, a: string | null) => {
    if (n !== null || a !== null)
      contracts = { count: fill(contracts?.count ?? null, n), total: fill(contracts?.total ?? null, a) };
  };
  for (const v of Array.isArray(src.evidence) ? src.evidence : []) {
    const x = object(v);
    if (x.subjectIndex !== 0) continue;
    if (x.group === 'company_tax' && x.kind === 'tax_payment' && typeof x.year === 'number')
      tax(x.year, text(x.tax), text(x.payroll), text(x.total));
    if (x.group === 'company_tax' && x.kind === 'tax_regime') regime = fill(regime, text(x.value));
    if (x.group === 'company_procurement' && x.kind === 'contracts') deal(text(x.count), text(x.sum));
  }
  const checked = object(src.evaluation).checks;
  for (const v of Array.isArray(checked) ? checked : []) {
    const x = object(v),
      d = typeof x.catalogId === 'string' ? diligenceDefinition(x.catalogId) : null;
    if (
      !d ||
      !['company_enterprise', 'company_finance', 'company_procurement'].includes(d.group) ||
      d.group !== x.group ||
      !['clear', 'finding', 'shown_only', 'no_answer'].includes(String(x.mark))
    )
      continue;
    const mark = x.mark as PortalDiligenceReport['registries'][number]['mark'];
    // IMBC-14: a shown-only line needs a person unless the scoring marked it as information only.
    const attention = mark === 'shown_only' ? x.attention !== false : undefined;
    const prev = hits.get(d.id);
    const rank = { no_answer: 0, shown_only: 1, clear: 2, finding: 3 };
    if (
      !prev ||
      rank[mark] > rank[prev.mark] ||
      (mark === 'shown_only' && prev.mark === 'shown_only' && attention && !prev.attention)
    )
      hits.set(d.id, { code: d.id, label: d.title, mark, ...(attention === undefined ? {} : { attention }) });
  }
  return portalDiligenceReportSchema.parse({
    id: src.id,
    checkedAt: src.checkedAt,
    risk: src.risk,
    // `reliabilityIndex` is omitted: Adata `trustworthy-index` is not called (owner 06.12.2026), and the stored
    // projection shape (portal_dd_report_shape) accepts no extra top-level key without an expand migration.
    overview: {
      bin: src.bin,
      companyName: src.companyName,
      taxRegime: regime,
      ...(facts
        ? {
            director: facts.director,
            founders: facts.founders,
            registeredOn: facts.registeredOn,
            legalForm: facts.legalForm,
          }
        : {}),
    },
    registries: [...hits.values()].sort((a, b) => a.code.localeCompare(b.code)),
    taxPayments: [...years.values()].sort((a, b) => b.year - a.year),
    contracts,
  });
}

/** Personnel checks belong to the Class C staff view, not the shared immutable publication. */
export function personnelChecks(evaluation: unknown) {
  const checks = object(evaluation).checks;
  if (!Array.isArray(checks)) return [];
  return checks.flatMap(v => {
    const x = object(v), d = typeof x.catalogId === 'string' && diligenceDefinition(x.catalogId);
    if (!d || !['director', 'founder', 'beneficiary'].includes(String(x.group)) ||
        d.group !== (x.group === 'beneficiary' ? 'founder' : x.group) ||
        !Number.isSafeInteger(x.position) || Number(x.position) < 0 ||
        !['finding', 'clear', 'shown_only', 'no_answer'].includes(String(x.mark))) return [];
    return [{code: String(x.group) + '.' + d.id.split('.')[1] + ':' + x.position, label: d.title,
      mark: x.mark as PortalDiligenceReport['registries'][number]['mark'],
      ...(x.mark === 'shown_only' ? {attention: x.attention !== false} : {})}];
  });
}

/** Resolve only the receipt behind this publication, never the latest check for the company. */
export async function reportPersonnelChecks(tx: Database, reportId: string, profileId: string, bin: string) {
  const {rows} = await tx.execute<{evaluation: unknown}>(sql`
    select s.evaluation from portal_diligence_report r
    join manufacturer_profile p on p.id=r.profile_id
    join organizations o on o.id=p.organization_id and o.bin=r.bin
    left join sme_diligence_run j on j.report_id=r.id
    left join due_diligence_record d on j.id is null and d.profile_id=p.id and d.organization_id=o.id and d.updated_at=r.source_at
    left join lateral (
      select distinct a.diff#>>'{after,record,source_snapshot_id}' as snapshot
      from diligence_operation op join audit_entries a on a.id=op.audit_entry_id
      where j.id is null and d.profile_id is null and op.profile_id=p.id and op.organization_id=o.id
        and (a.diff#>>'{after,record,updated_at}')::timestamptz=r.source_at
        and a.diff#>>'{after,record,profile_id}'=p.id::text and a.diff#>>'{after,record,organization_id}'=o.id::text
    ) history on true
    join diligence_source_snapshot s on s.profile_id=p.id and s.organization_id=o.id and s.normalized_state='received'
      and ((j.profile_id=p.id and j.bin=r.bin and j.attempt_id=s.attempt_id and s.completed_at=r.source_at) or s.id=d.source_snapshot_id or s.id::text=history.snapshot)
    where r.id=${reportId} and r.profile_id=${profileId} and r.bin=${bin}`);
  return rows.length === 1 ? personnelChecks(rows[0]!.evaluation) : [];
}
