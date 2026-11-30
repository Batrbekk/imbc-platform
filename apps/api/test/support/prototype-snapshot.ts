import { diligenceDefinition } from '../../src/modules/due-diligence/catalog.js';

/** Synthetic people and companies only: the real snapshot holds personal data and never enters tests. */
export const SYNTHETIC_NAMES = {
  company: (n: number) => `Синтетика Тест ${n}`,
  director: 'Синтетов Директор Тестович',
  founder: 'Синтетов Учредитель',
  beneficiary: 'Синтетова Бенефициар',
  address: 'г. Синтетический, ул. Тестовая, 1',
  register: 'Синтетический реестр производителей',
  all(): string[] {
    return [this.company(1), this.company(2), this.company(3), this.company(4), this.director, this.founder, this.beneficiary, this.address, this.register];
  },
};

type Row = { id: string; groupId: string; group: string; subject: string; title: string; detail: string; level: string; mark: string };
const row = (groupKey: string, group: string, subject: string, definition: string, mark: string, level: string, detail: string): Row => {
  const [table, n] = definition.split('-') as [string, string];
  const ours = ({ enterprise: 'company_enterprise', finance: 'company_finance', procurement: 'company_procurement', director: 'director', founder: 'founder' } as Record<string, string>)[table]!;
  return {
    id: `${groupKey}-${definition}`, groupId: groupKey, group, subject,
    title: diligenceDefinition(`${ours}.${n.padStart(2, '0')}`)!.title, detail, level, mark,
  };
};

/** One prototype report (lib/compliance/checks.ts shape) covering every detail kind of the 27.11 snapshot. */
export function syntheticReport(bin: string, options: { name?: string; checkedAt?: string; status?: string } = {}) {
  const name = options.name ?? SYNTHETIC_NAMES.company(9);
  const checkedAt = options.checkedAt ?? '2026-11-27T08:00:00.000Z';
  const e = (d: string, mark: string, level: string, detail: string) => row('enterprise', 'Enterprise', name, d, mark, level, detail);
  const groups = {
    Enterprise: [
      e('enterprise-1', 'shown-only', 'attention', '3 companies at this address'),
      e('enterprise-2', 'no-answer', 'no-answer', 'No The register does not specify the year.'),
      e('enterprise-6', 'finding', 'critical', '12-05-2019'),
      e('enterprise-8', 'clear', 'clear', 'No'),
      e('enterprise-15', 'clear', 'clear', 'No. The applicable threshold is unconfirmed.'),
      e('enterprise-35', 'finding', 'critical', '2 records'),
      e('enterprise-36', 'shown-only', 'attention', 'Civil: 1, Criminal: 0, Administrative: 2, APPK: 0'),
      e('enterprise-37', 'shown-only', 'clear', '0 records'),
      e('enterprise-38', 'unavailable', 'unavailable', 'The available registers do not cover this check.'),
    ],
    Finance: [
      row('finance', 'Finance', name, 'finance-1', 'shown-only', 'clear', 'No'),
      row('finance', 'Finance', name, 'finance-5', 'finding', 'critical', '1,250.5 ₸'),
      { id: 'tax-risk-degree', group: 'Finance', groupId: 'finance', subject: name, title: 'Taxpayer risk degree', detail: 'средняя', level: 'attention', mark: 'finding' },
    ],
    Procurement: [
      row('procurement', 'Procurement', name, 'procurement-6', 'shown-only', 'attention', SYNTHETIC_NAMES.register),
      row('procurement', 'Procurement', name, 'procurement-7', 'no-answer', 'no-answer', 'No register entry or explicit negative answer returned.'),
      row('procurement', 'Procurement', name, 'procurement-9', 'unavailable', 'unavailable', 'Adata has not enabled access to this register.'),
    ],
    director: [
      row('director', 'Director', SYNTHETIC_NAMES.director, 'director-1', 'shown-only', 'clear', 'Civil: 0, Criminal: 0, Administrative: 0, APPK: 0'),
      row('director', 'Director', SYNTHETIC_NAMES.director, 'director-2', 'finding', 'critical', 'Yes'),
      row('director', 'Director', SYNTHETIC_NAMES.director, 'director-4', 'clear', 'clear', '0 ₸'),
    ],
    'founder-1': [
      row('founder-1', 'Founder', SYNTHETIC_NAMES.founder, 'founder-1', 'shown-only', 'attention', 'Civil: 2, Criminal: 0, Administrative: 0, APPK: no answer'),
      row('founder-1', 'Founder', SYNTHETIC_NAMES.founder, 'founder-5', 'clear', 'clear', '0 ₸'),
      row('founder-1', 'Founder', SYNTHETIC_NAMES.founder, 'founder-14', 'clear', 'clear', 'No'),
    ],
    'beneficiary-1': [
      row('beneficiary-1', 'Beneficiary', SYNTHETIC_NAMES.beneficiary, 'founder-2', 'unavailable', 'unavailable', 'The available registers do not cover this check.'),
      row('beneficiary-1', 'Beneficiary', SYNTHETIC_NAMES.beneficiary, 'founder-8', 'clear', 'clear', 'No'),
    ],
    'founder-unknown': [
      row('founder-unknown', 'Founder', 'Founder not identified', 'founder-3', 'unavailable', 'unavailable', 'This subject or register could not be read.'),
    ],
  };
  return {
    bin,
    index: { checkedAt, status: options.status ?? 'critical' },
    report: {
      groups,
      profile: {
        bin, name, director: SYNTHETIC_NAMES.director, registered: '2010-05-12', legalForm: 'Товарищество с ограниченной ответственностью',
        legalAddress: SYNTHETIC_NAMES.address, okeds: ['25110'], vatPayer: true, employees: 10, founders: [SYNTHETIC_NAMES.founder], checkedAt,
      },
      sanctions: { type: 'sanctions', sanctions: { state: 'ready', query: name, count: 0, detail: 'No matches for this name.' } },
      contracts: { type: 'contracts', activity: { count: 2, sum: 100, statuses: [] } },
      tax: {
        type: 'tax',
        years: [
          { year: 2024, tax: 100.25, payroll: 50, total: 150.25 },
          { year: 2025, tax: 0, payroll: 0, total: 0 },
        ],
        regime: 'Синтетический режим',
        checks: [{ id: 'latest-tax-total', group: 'Tax', groupId: 'tax', subject: name, title: 'Total payments for 2025', detail: '0 ₸', level: 'critical', mark: 'finding' }],
      },
      people: { type: 'people', coverage: [] },
    },
  };
}

export function syntheticSnapshot(reports: ReturnType<typeof syntheticReport>[]) {
  return {
    index: Object.fromEntries(reports.map((r) => [r.bin, r.index])),
    reports: Object.fromEntries(reports.map((r) => [r.bin, r.report])),
  };
}
