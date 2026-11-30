/**
 * Снимок Adata от 27.11.2026 в формате прототипа аналитика (AZhunis/imbc-prototype, `data/register-reports/`):
 * разбор без сети и без базы (IMBC-07, IMBC-10, MAN-06/07). Снимок — уже размеченный отчёт прототипа, а не сырой
 * ответ Adata: Main subset и нормализованные строки проверки собираются только из того, что в нём есть.
 *
 * Чистые функции. Ни одно значение снимка не попадает в текст ошибки: проблемы — коды причин и счётчики.
 * Чего в снимке нет (контакты kzCoContact, названия и вторичные ОКЭД, точные лексемы сумм, ИИН) — не выдумывается.
 */
import { gunzipSync } from 'node:zlib';
import { isValidBin } from '@imbc/contracts';
import { companyInfoMatchesBin, extractPrefill, type PrefillRow } from './company-info.js';
import { sanitizeAdataMainPrefill } from './main-prefill-sanitizer.js';
import { ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256 } from '../due-diligence/adata-normalizer.js';
import { DILIGENCE_CATALOG_VERSION, diligenceDefinition, diligenceDefinitionByTitle, type DiligenceGroup } from '../due-diligence/catalog.js';
import { evaluateReceivedDiligence, InvalidDiligenceEvidence, type DiligenceEvidence, type DiligenceMark } from '../due-diligence/scoring.js';
import type { DiligenceSourceReceipt } from '../due-diligence/source-receipt.js';
import { normalizeAdataMain } from '../profiles/main-source-materializer.js';

/** Метка источника попытки: по ней повторный запуск узнаёт уже загруженный снимок. */
export const PROTOTYPE_SNAPSHOT_SOURCE = 'adata.prototypeSnapshot.2026-11-27';
export const PROTOTYPE_SNAPSHOT_DATE = '2026-11-27';
export const PROTOTYPE_SNAPSHOT_STATUSES = ['critical', 'attention', 'partial', 'clear'] as const;
export type PrototypeSnapshotStatus = (typeof PROTOTYPE_SNAPSHOT_STATUSES)[number];

/** Юридические сведения профиля прототипа для сверки с черновиком (значения не печатаются). */
export interface PrototypeLegalFacts {
  name: string | null;
  director: string | null;
  legalAddress: string | null;
  okeds: string[];
  legalForm: string | null;
  registered: string | null;
}

export interface PrototypeSnapshotReport {
  bin: string;
  /** ISO-время ответа Adata у аналитика: completed_at попытки. */
  checkedAt: string;
  /** Справка: статус отчёта прототипа. В нашей модели риск ставит SME (REV-07, IMBC-11). */
  status: PrototypeSnapshotStatus;
  /** Тот же named Main subset, что worker хранит в external_check_attempt.value. */
  main: Record<string, unknown>;
  prefill: PrefillRow[];
  receipt: DiligenceSourceReceipt;
  legal: PrototypeLegalFacts;
}

type Counter = Record<string, number>;
export interface PrototypeSnapshotStats {
  bins: number;
  statuses: Counter;
  profileFields: Counter;
  okedCodes: number;
  founderNames: number;
  rows: Counter;
  evidenceKinds: Counter;
  subjects: Counter;
  taxYears: number;
  taxRegimes: number;
  receipts: Counter;
  automaticResult: Counter;
  /** Наша оценка строки расходится с меткой прототипа (код строки каталога → число). */
  markDifferences: Counter;
  /** Что в снимке есть, но в нашей модели для этого нет строки — не загружается. */
  notLoaded: Counter;
  errors: Counter;
}

export interface ParsedPrototypeSnapshot {
  reports: PrototypeSnapshotReport[];
  stats: PrototypeSnapshotStats;
}

class SnapshotIssue extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = 'SnapshotIssue';
  }
}
const issue = (reason: string): never => {
  throw new SnapshotIssue(reason);
};
const object = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown, reason: string): unknown[] => (Array.isArray(v) ? v : issue(reason));
const add = (counter: Counter, key: string, by = 1) => {
  counter[key] = (counter[key] ?? 0) + by;
};
/** Текст, пригодный для jsonb/text и проверок оценки; пустое — null. */
function text(v: unknown, reason: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') return issue(reason);
  if (v.length > 10_000 || /[\u0000]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(v))
    return issue(reason);
  return v.trim() ? v : null;
}
/** Сумма прототипа — уже число JavaScript: исходная лексема Adata в снимке не сохранилась. */
function decimal(v: unknown, reason: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) return issue(reason);
  const s = String(v);
  return /^-?\d+(?:\.\d+)?$/.test(s) ? s : issue(reason);
}

const COMPANY_GROUPS: Record<string, DiligenceGroup> = {
  Enterprise: 'company_enterprise',
  Finance: 'company_finance',
  Procurement: 'company_procurement',
};
const DEFINITION_TABLE: Record<string, DiligenceGroup> = {
  enterprise: 'company_enterprise',
  finance: 'company_finance',
  procurement: 'company_procurement',
  director: 'director',
  founder: 'founder',
};
const PLACEHOLDER_SUBJECTS = new Set(['Director not identified', 'Founder not identified', 'Company']);

interface Subject {
  group: DiligenceGroup;
  subjectIndex: number;
  placeholder: boolean;
}
function subjectOf(key: string): Subject {
  if (COMPANY_GROUPS[key]) return { group: COMPANY_GROUPS[key]!, subjectIndex: 0, placeholder: false };
  if (key === 'director') return { group: 'director', subjectIndex: 0, placeholder: false };
  if (key === 'founder-unknown') return { group: 'founder', subjectIndex: 0, placeholder: true };
  const m = /^(founder|beneficiary)-([1-9]\d{0,2})$/.exec(key);
  if (!m) return issue('unknown_group');
  return { group: m[1] as 'founder' | 'beneficiary', subjectIndex: Number(m[2]) - 1, placeholder: false };
}

const MARKS: Record<string, DiligenceMark> = { clear: 'clear', finding: 'finding', 'shown-only': 'shown_only', 'no-answer': 'no_answer' };
const COURT = /^Civil: (\d+|no answer), Criminal: (\d+|no answer), Administrative: (\d+|no answer), APPK: (\d+|no answer)(?:[.;] .*)?$/su;
const COUNT = /^([\d,]+) (?:records|companies at this address)(?:[.;] .*)?$/su;
const AMOUNT = /^(-?[\d,]+(?:\.\d+)?) ₸(?:[.;] .*)?$/su;
const FLAG = /^(Yes|No)(?:[.;]? .*)?$/su;
/** The register date as Adata returned it (DD-MM-YYYY in the 27.11 snapshot). */
const DATE = /^(\d{4}-\d{2}-\d{2}|\d{2}[-.]\d{2}[-.]\d{4})(?![\d])/u;
const digits = (s: string) => s.replace(/,/g, '');
/** Procurement registers the prototype reads as a register entry (its detail is the entry name). */
const REGISTER_ENTRY_ROWS = new Set(['company_procurement.02', 'company_procurement.03', 'company_procurement.06', 'company_procurement.07', 'company_procurement.10', 'company_procurement.12']);

type Line = { line: DiligenceEvidence; expected: DiligenceMark; attention: boolean };

/** Одна строка отчёта прототипа → строка доказательства IMBC-10 в нашем формате (без значений в ошибках). */
function evidenceLine(
  row: Record<string, unknown>,
  subject: Subject,
  subjectName: string,
  sourceOrder: number,
  stats: PrototypeSnapshotStats,
): Line | null {
  const mark = text(row.mark, 'invalid_mark');
  const level = text(row.level, 'invalid_level');
  const detail = text(row.detail, 'invalid_detail') ?? '';
  const title = text(row.title, 'invalid_title');
  const id = text(row.id, 'invalid_row_id');
  const groupId = text(row.groupId, 'invalid_row_group');
  if (!mark || !level || !title || !id || !groupId) return issue('incomplete_row');
  add(stats.rows, 'total');
  if (mark === 'unavailable') {
    if (level !== 'unavailable') issue('mark_level_conflict');
    add(stats.rows, 'unavailable');
    return null;
  }
  const expected = MARKS[mark] ?? issue('unknown_mark');
  if (subject.placeholder) return issue('placeholder_subject_answered');

  // Taxpayer risk degree: no IMBC-10 row; the same separate line as the rate-76 normalizer.
  if (id === 'tax-risk-degree') {
    if (subject.group !== 'company_finance' || title !== 'Taxpayer risk degree') issue('risk_degree_group');
    const context = { group: subject.group, subjectIndex: 0, subjectName, catalogId: null, checkName: 'Taxpayer risk degree', sourceOrder };
    if (expected === 'no_answer') return { line: { ...context, kind: 'no_answer' }, expected, attention: false };
    if (!detail) return issue('risk_degree_empty');
    const key = detail.trim().toLowerCase();
    const value = ['low', 'низкая', 'низкий', 'төмен'].includes(key) ? 'low'
      : ['medium', 'средняя', 'средний', 'орташа'].includes(key) ? 'medium'
        : ['high', 'высокая', 'высокий', 'жоғары'].includes(key) ? 'high' : key;
    add(stats.evidenceKinds, 'risk_degree');
    return { line: { ...context, kind: 'risk_degree', value, recordedValue: detail }, expected, attention: level === 'attention' };
  }

  const prefix = `${groupId}-`;
  if (!id.startsWith(prefix)) return issue('row_id_group');
  const def = /^(enterprise|finance|procurement|director|founder)-([1-9]\d?)$/.exec(id.slice(prefix.length)) ?? issue('row_id');
  const table = DEFINITION_TABLE[def[1]!]!;
  const ownTable = subject.group === 'beneficiary' ? 'founder' : subject.group;
  if (table !== ownTable) return issue('row_table_mismatch');
  const catalogId = `${table}.${def[2]!.padStart(2, '0')}`;
  const definition = diligenceDefinition(catalogId) ?? issue('unknown_catalog_row');
  // The prototype numbers IMBC-10 rows in table order; the title must be the same canonical row.
  if (diligenceDefinitionByTitle(subject.group, title)?.id !== definition.id) issue('title_mismatch');
  const context = { group: subject.group, subjectIndex: subject.subjectIndex, subjectName, catalogId, checkName: definition.title, sourceOrder };
  if (expected === 'no_answer') {
    if (level !== 'no-answer') issue('mark_level_conflict');
    add(stats.evidenceKinds, 'no_answer');
    return { line: { ...context, kind: 'no_answer' }, expected, attention: false };
  }
  if (expected === 'clear' && level !== 'clear') issue('mark_level_conflict');
  if (expected === 'finding' && level !== 'critical') issue('mark_level_conflict');
  if (expected === 'shown_only' && level !== 'attention' && level !== 'clear') issue('mark_level_conflict');
  const positive = expected === 'finding' || (expected === 'shown_only' && level === 'attention');
  const attention = expected === 'shown_only' && positive;
  // The prototype marks every shown-only row «shown-only»; IMBC-14 scores a negative shown-only row clear.
  const ownExpected: DiligenceMark = expected === 'shown_only' && !positive ? 'clear' : expected;
  const shownOnly = definition.policy === 'shown_only';

  let m: RegExpExecArray | null;
  if ((m = COURT.exec(detail))) {
    if (definition.title !== 'Participation in court cases') issue('court_row_mismatch');
    const count = (v: string) => (v === 'no answer' ? null : v);
    add(stats.evidenceKinds, 'court_counts');
    return {
      line: { ...context, kind: 'court_counts', civil: count(m[1]!), criminal: count(m[2]!), administrative: count(m[3]!), appk: count(m[4]!) },
      expected: ownExpected, attention,
    };
  }
  if ((m = COUNT.exec(detail))) {
    const value = digits(m[1]!).replace(/^0+(?=\d)/, '');
    if (/[1-9]/.test(value) !== positive) issue('count_mark_conflict');
    add(stats.evidenceKinds, 'count');
    return shownOnly
      ? { line: { ...context, kind: 'count', value }, expected: ownExpected, attention }
      : { line: { ...context, kind: 'boolean', value: positive, recordedValue: value }, expected: ownExpected, attention };
  }
  if ((m = AMOUNT.exec(detail))) {
    add(stats.evidenceKinds, 'amount');
    // The prototype rounds the shown amount to two decimals; its mark keeps the unrounded comparison.
    return { line: { ...context, kind: 'boolean', value: positive, recordedValue: digits(m[1]!) }, expected: ownExpected, attention };
  }
  if ((m = FLAG.exec(detail))) {
    if ((m[1] === 'Yes') !== positive) issue('flag_mark_conflict');
    add(stats.evidenceKinds, 'boolean');
    return { line: { ...context, kind: 'boolean', value: positive }, expected: ownExpected, attention };
  }
  if (positive && (m = DATE.exec(detail))) {
    add(stats.evidenceKinds, 'date');
    return { line: { ...context, kind: 'boolean', value: true, recordedValue: m[1]! }, expected: ownExpected, attention };
  }
  if (detail === 'Not listed' && !positive) {
    add(stats.evidenceKinds, 'presence');
    return { line: { ...context, kind: 'boolean', value: false }, expected: ownExpected, attention };
  }
  if (positive && (detail === 'Listed' || REGISTER_ENTRY_ROWS.has(definition.id))) {
    // A register entry: the prototype shows the entry name or «Listed». The name is not carried into our value.
    add(stats.evidenceKinds, 'presence');
    return { line: { ...context, kind: 'boolean', value: true }, expected: ownExpected, attention };
  }
  return issue('unrecognized_detail');
}

function legalFacts(profile: Record<string, unknown>, bin: string): PrototypeLegalFacts {
  if (profile.bin !== bin) issue('profile_bin_mismatch');
  const name = text(profile.name, 'invalid_name');
  const okeds = list(profile.okeds, 'invalid_okeds').map((code) => {
    const value = text(code, 'invalid_oked');
    return value && /^\d[\d.]{1,19}$/.test(value.trim()) ? value.trim() : issue('invalid_oked');
  });
  const registered = text(profile.registered, 'invalid_registered');
  if (registered !== null && !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(registered.trim())) issue('invalid_registered');
  return {
    // The prototype labels a company without name_ru/name_kz as «Company»: that is not a returned name.
    name: name === 'Company' ? null : name,
    director: text(profile.director, 'invalid_director'),
    legalAddress: text(profile.legalAddress, 'invalid_address'),
    okeds: [...new Set(okeds)],
    legalForm: text(profile.legalForm, 'invalid_legal_form'),
    registered,
  };
}

/** Сырые для worker поля, собранные из профиля прототипа: только то, что в нём есть. */
function adataShape(bin: string, legal: PrototypeLegalFacts, founders: string[]): Record<string, unknown> {
  return {
    basic: {
      biin: bin,
      name_ru: legal.name,
      name_kz: null,
      legal_form: legal.legalForm,
      legal_address: legal.legalAddress,
      legal_address_kz: null,
      fullname_director: legal.director,
      date_registration: legal.registered,
      oked: null,
      // basic.oked_id of the prototype: the primary code only, without its name (secondary OKEDs were not mapped).
      okeds: legal.okeds.map((i) => ({ i, name_ru: null })),
      secondary_okeds: [],
    },
    founders: { founders_dtl: founders.map((name) => ({ name })) },
    // kzCoContact is absent from the prototype report: no contact is invented.
    kzCoContact: { phones: [], emails: [] },
  };
}

function parseReport(bin: string, entry: Record<string, unknown>, report: Record<string, unknown>, stats: PrototypeSnapshotStats): PrototypeSnapshotReport {
  if (!/^\d{12}$/.test(bin) || !isValidBin(bin)) issue('invalid_bin');
  const status = text(entry.status, 'invalid_status') as PrototypeSnapshotStatus;
  if (!PROTOTYPE_SNAPSHOT_STATUSES.includes(status)) issue('invalid_status');
  const checkedAtText = text(entry.checkedAt, 'invalid_checked_at') ?? issue('invalid_checked_at');
  const checkedAt = new Date(checkedAtText);
  if (Number.isNaN(checkedAt.getTime()) || !/^\d{4}-\d{2}-\d{2}T/.test(checkedAtText)) issue('invalid_checked_at');
  if (!object(report.profile)) return issue('missing_profile');
  const profile = report.profile;
  if (profile.checkedAt !== undefined && profile.checkedAt !== entry.checkedAt) issue('checked_at_mismatch');
  const legal = legalFacts(profile, bin);
  const founders = list(profile.founders, 'invalid_founders').flatMap((f) => {
    const name = text(f, 'invalid_founder');
    return name === null ? [] : [name];
  });
  const main = sanitizeAdataMainPrefill(adataShape(bin, legal, founders), bin, '');
  if (!companyInfoMatchesBin(main, bin)) issue('main_identity');
  // The materializer must accept this exact packet, as it accepts a worker receipt.
  normalizeAdataMain(main, bin);
  const prefill = extractPrefill(main);

  const companyName = legal.name ?? issue('missing_company_name');
  const lines: Line[] = [];
  if (!object(report.groups)) return issue('missing_groups');
  for (const [key, rows] of Object.entries(report.groups)) {
    const subject = subjectOf(key);
    const records = list(rows, 'invalid_group_rows');
    let subjectName = companyName;
    if (!subject.group.startsWith('company_')) {
      const names = new Set(records.map((r) => (object(r) ? r.subject : null)));
      if (names.size !== 1) issue('subject_conflict');
      const name = text([...names][0], 'invalid_subject');
      if (!name) return issue('invalid_subject');
      subjectName = name;
      if (PLACEHOLDER_SUBJECTS.has(name) && !subject.placeholder) subject.placeholder = true;
      add(stats.subjects, subject.placeholder ? 'placeholder' : subject.group);
    }
    for (const r of records) {
      if (!object(r)) issue('invalid_row');
      const line = evidenceLine(r as Record<string, unknown>, subject, subjectName, lines.length, stats);
      if (line) lines.push(line);
    }
  }

  // Tax: annual totals (rate 76) and the tax/payroll split (rate 120) the prototype merged by year.
  if (!object(report.tax)) return issue('missing_tax');
  const years = list(report.tax.years, 'invalid_tax_years');
  const seen = new Set<number>();
  for (const y of years) {
    if (!object(y) || !Number.isInteger(y.year) || (y.year as number) < 1 || (y.year as number) > 9999) issue('invalid_tax_year');
    const year = (y as { year: number }).year;
    if (seen.has(year)) issue('duplicate_tax_year');
    seen.add(year);
    stats.taxYears++;
    lines.push({
      line: {
        group: 'company_tax', subjectIndex: 0, subjectName: companyName, catalogId: null, checkName: `Tax payments — ${year}`,
        sourceOrder: lines.length, kind: 'tax_payment', year,
        tax: decimal((y as Record<string, unknown>).tax, 'invalid_tax_amount'),
        payroll: decimal((y as Record<string, unknown>).payroll, 'invalid_tax_amount'),
        total: decimal((y as Record<string, unknown>).total, 'invalid_tax_amount'),
      },
      expected: 'clear', attention: false,
    });
  }
  const regime = text(report.tax.regime, 'invalid_tax_regime');
  if (regime !== null) {
    stats.taxRegimes++;
    lines.push({
      line: { group: 'company_tax', subjectIndex: 0, subjectName: companyName, catalogId: null, checkName: 'Tax regime', sourceOrder: lines.length, kind: 'tax_regime', value: regime },
      expected: 'shown_only', attention: false,
    });
  }

  const evidence = lines.map((l) => l.line);
  const evaluation = evidence.length ? evaluateReceivedDiligence(evidence) : null;
  // Compare our IMBC-10/14 marks with the prototype's, line by line (tax years are compared below).
  for (const l of lines) {
    if (l.line.kind === 'tax_payment' || l.line.kind === 'tax_regime') continue;
    const [own] = evaluateReceivedDiligence([l.line]).checks;
    if (own!.mark !== l.expected || own!.attention !== l.attention)
      add(stats.markDifferences, l.line.catalogId ?? (l.line.kind === 'risk_degree' ? `risk_degree:${l.line.value}` : 'other'));
  }
  const taxChecks = list(report.tax.checks, 'invalid_tax_checks');
  const latest = Math.max(0, ...seen);
  const own = evaluation?.checks.find((c) => c.group === 'company_tax' && c.checkName === `Tax payments — ${latest}`);
  const theirs = taxChecks.find((c) => object(c) && c.id === 'latest-tax-total') as Record<string, unknown> | undefined;
  if (theirs) {
    const expected = MARKS[String(theirs.mark)] ?? issue('unknown_mark');
    // Prototype «no total» is no-answer; ours keeps a returned partial year as shown-only (IMBC-13).
    if ((own?.mark ?? 'no_answer') !== expected && !(expected === 'no_answer' && own?.mark === 'shown_only'))
      add(stats.markDifferences, 'company_tax.latest');
  }

  const answered = evaluation?.checks.some((c) => c.mark !== 'no_answer') ?? false;
  const receipt: DiligenceSourceReceipt = {
    state: answered ? 'received' : 'no_answer',
    evidence,
    automaticResult: answered ? evaluation!.automaticResult : null,
    schemaVersion: DILIGENCE_CATALOG_VERSION,
    schemaSha256: ADATA_PROTOTYPE_SNAPSHOT_SCHEMA_SHA256,
    isTestData: false,
  };

  // Present in the prototype report, with no row in our model: counted, not loaded.
  const sanctions = object(report.sanctions) && object(report.sanctions.sanctions) ? report.sanctions.sanctions : null;
  if (sanctions?.state === 'ready') {
    add(stats.notLoaded, 'sanctionsNameSearch');
    if (typeof sanctions.count === 'number' && sanctions.count > 0) add(stats.notLoaded, 'sanctionsNameMatches');
  }
  const activity = object(report.contracts) && object(report.contracts.activity) ? report.contracts.activity : null;
  if (activity) {
    add(stats.notLoaded, 'contractStatusActivity');
    if (typeof activity.count === 'number' && activity.count > 0) add(stats.notLoaded, 'contractStatusActivityPositive');
  }
  if (typeof profile.vatPayer === 'boolean') add(stats.notLoaded, 'vatPayer');
  if (typeof profile.employees === 'number') add(stats.notLoaded, 'employeeCount');

  add(stats.statuses, status);
  for (const [field, value] of Object.entries(legal)) if (Array.isArray(value) ? value.length : value !== null) add(stats.profileFields, field);
  if (founders.length) add(stats.profileFields, 'founders');
  stats.okedCodes += legal.okeds.length;
  stats.founderNames += founders.length;
  add(stats.receipts, receipt.state);
  if (receipt.automaticResult) add(stats.automaticResult, receipt.automaticResult);
  return { bin, checkedAt: checkedAt.toISOString(), status, main, prefill, receipt, legal };
}

const emptyStats = (): PrototypeSnapshotStats => ({
  bins: 0, statuses: {}, profileFields: {}, okedCodes: 0, founderNames: 0, rows: {}, evidenceKinds: {}, subjects: {},
  taxYears: 0, taxRegimes: 0, receipts: {}, automaticResult: {}, markDifferences: {}, notLoaded: {}, errors: {},
});

/** gzip или JSON. Ошибки — только коды причин и счётчики: снимок содержит персональные данные. */
export function parsePrototypeSnapshot(input: Buffer | unknown): ParsedPrototypeSnapshot {
  const stats = emptyStats();
  let data: unknown = input;
  if (Buffer.isBuffer(input)) {
    try {
      const raw = input[0] === 0x1f && input[1] === 0x8b ? gunzipSync(input) : input;
      data = JSON.parse(raw.toString('utf8'));
    } catch {
      add(stats.errors, 'unreadable_snapshot');
      return { reports: [], stats };
    }
  }
  if (!object(data) || !object(data.index) || !object(data.reports)) {
    add(stats.errors, 'invalid_snapshot_shape');
    return { reports: [], stats };
  }
  const index = data.index, reports = data.reports;
  const bins = [...new Set([...Object.keys(index), ...Object.keys(reports)])].sort();
  stats.bins = bins.length;
  const parsed: PrototypeSnapshotReport[] = [];
  for (const bin of bins) {
    try {
      const entry = index[bin], report = reports[bin];
      if (!object(entry)) issue('missing_index_entry');
      if (!object(report)) issue('missing_report');
      const before = JSON.stringify(stats);
      try {
        parsed.push(parseReport(bin, entry as Record<string, unknown>, report as Record<string, unknown>, stats));
      } catch (error) {
        // A rejected report contributes no partial counters.
        Object.assign(stats, JSON.parse(before));
        throw error;
      }
    } catch (error) {
      add(
        stats.errors,
        error instanceof SnapshotIssue ? error.reason
          : error instanceof InvalidDiligenceEvidence ? `evidence_${error.reason}`
            : error instanceof Error && /Main source|Adata Main/.test(error.message) ? 'main_rejected'
              : 'unexpected_report_error',
      );
    }
  }
  return { reports: parsed, stats };
}

export const prototypeSnapshotErrorCount = (stats: PrototypeSnapshotStats) =>
  Object.values(stats.errors).reduce((sum, n) => sum + n, 0);
