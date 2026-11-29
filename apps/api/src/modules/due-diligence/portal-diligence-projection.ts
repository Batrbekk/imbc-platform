import {
  portalDiligenceReportSchema,
  type PortalDiligenceReport,
  type PortalDiligencePublication,
} from '@imbc/contracts';
import { ProblemException } from '../../common/problem.js';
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
/** Explicit allowlist. Never forward unknown provider fields, people, file links, narrative, internal notes or numeric proxies. */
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
  manual: PortalDiligencePublication['manual'],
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
    const prev = hits.get(d.id);
    const rank = { no_answer: 0, shown_only: 1, clear: 2, finding: 3 };
    if (!prev || rank[mark] > rank[prev.mark]) hits.set(d.id, { code: d.id, label: d.title, mark });
  }
  const manualFields: string[] = [];
  if (manual?.taxRegime) {
    if (regime === null) manualFields.push('taxRegime');
    regime = fill(regime, manual.taxRegime);
  }
  for (const r of manual?.taxPayments ?? []) {
    for (const key of ['tax', 'payroll', 'total'] as const)
      if (years.get(r.year)?.[key] == null && r[key] !== undefined) manualFields.push('tax:' + r.year + ':' + key);
    tax(r.year, r.tax ?? null, r.payroll ?? null, r.total ?? null);
  }
  if (manual?.contracts) {
    // Updates to contracts are inside deal(); access with its declared nullable type.
    const current = contracts as Amounts | null;
    for (const key of ['count', 'total'] as const)
      if (current?.[key] == null && manual.contracts[key] !== undefined) manualFields.push('contracts:' + key);
    deal(manual.contracts.count ?? null, manual.contracts.total ?? null);
  }
  return portalDiligenceReportSchema.parse({
    id: src.id,
    checkedAt: src.checkedAt,
    risk: src.risk,
    overview: { bin: src.bin, companyName: src.companyName, taxRegime: regime, manualFields: manualFields.sort() },
    registries: [...hits.values()].sort((a, b) => a.code.localeCompare(b.code)),
    taxPayments: [...years.values()].sort((a, b) => b.year - a.year),
    contracts,
  });
}
