import { createHash } from 'node:crypto';
import { checkBin } from '@imbc/contracts';

/** Canonical v1.4 facts only. Transport/hidden fields are never retained or hashed. */
export interface EOndirisFacts {
  bin: string;
  registrationNumber: string;
  legalName: string | null;
  placeName: string | null;
  productionAddress: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  productName: string | null;
  productionCapacity: string | null;
  tnVedCode: string | null;
  kpvedCode: string | null;
  kpvedName: string | null;
  enstruCode: string | null;
  enstruName: string | null;
  inCountryValueShare: string | null;
  includedOn: string | null;
  active: boolean | null;
}

/** Fields of the record key (registration + TN VED + product name) that normalization can clear. */
export const E_ONDIRIS_CLEARABLE_KEY_FIELDS = ['tnved_code_10', 'product_name'] as const;
export type EOndirisClearedKeyField = (typeof E_ONDIRIS_CLEARABLE_KEY_FIELDS)[number];
export interface EOndirisNormalizedRecord {
  facts: EOndirisFacts;
  contentHash: string;
  /**
   * Key fields this record lost because their value did not fit (owner rule 07.12.2026: an optional field with a
   * bad value is empty). Such a record never becomes a second line for a product of its registration that agrees
   * on the other key fields (`eOndirisKeyIndex`, MAN-25).
   */
  clearedKey?: EOndirisClearedKeyField[];
}

export const E_ONDIRIS_ISSUE_CODES = [
  'object_required',
  'string_required',
  'text_format',
  /** A required identifier is null, empty or "-" (MAN-25: those are empty). */
  'identifier_missing',
  'identifier_format',
  'bin_check_digit',
  'decimal_format',
  'percentage_range',
  'date_format',
  'boolean_required',
  'scope_mismatch',
  'conflicting_registration',
  'rows_required',
  'capture_too_large',
  /** Connector envelope (registry-front `success`/`data`/`meta`) is not the documented shape. */
  'envelope_invalid',
  /** `meta.total` disagrees with the rows assembled from all pages: never a partial copy (MAN-25). */
  'total_mismatch',
] as const;
export type EOndirisIssueCode = (typeof E_ONDIRIS_ISSUE_CODES)[number];
/** Safe quarantine metadata: no rejected values, raw rows, company names, or contact details. */
export interface EOndirisIssue {
  row: number | null;
  field: string;
  code: EOndirisIssueCode;
  /** `identifier_format` only: the shape of the rejected value (`eOndirisValueShape`), never the value. */
  shape?: string;
}
/**
 * Owner decision 06.12.2026 ("пропускать плохие строки", MAN-25, EXT-02): the row is the unit of rejection.
 * - A non-object row, a row without a usable registration number, and the rows of a conflicting record key are
 *   skipped and listed in `skipped`; the other records of the BIN are accepted.
 * - An optional field with a bad value is empty (null) and listed in `cleared`; the row is kept (07.12.2026).
 * - Only a response-level problem quarantines the BIN: the rows are not an array, the capture is too large, a row
 *   names another or an invalid BIN, or a non-empty response has no usable row.
 */
export type EOndirisParseResult =
  | { kind: 'valid'; records: EOndirisNormalizedRecord[]; skipped: EOndirisIssue[]; cleared: EOndirisIssue[] }
  | { kind: 'quarantined'; issues: EOndirisIssue[] };

/**
 * Registration number (owner rule 07.12.2026): Latin and Cyrillic letters (Kazakh included), digits, `-./№` and
 * single inner spaces, up to 64 characters. Stored as read after trim and inner whitespace collapse.
 */
const REGISTRATION_NUMBER = /^[A-Za-zЀ-ӿ0-9\-./№ ]{1,64}$/u;
const SHAPE_LENGTH = 20;

/**
 * Shape of a rejected value for operational counters (owner request 07.12.2026): a run of letters is `A`, a run of
 * digits is `9`, a control character is `?`, other characters stay; at most 20 characters. Idempotent.
 */
export function eOndirisValueShape(value: string): string {
  return Array.from(
    value
      .replace(/\p{L}+/gu, 'A')
      .replace(/\p{N}+/gu, '9')
      .replace(/\p{C}/gu, '?'),
  )
    .slice(0, SHAPE_LENGTH)
    .join('');
}

/** Counter key of an issue: `field/code`, plus `:shape` for a rejected identifier. Codes only, never values. */
export const eOndirisIssueReason = (issue: EOndirisIssue): string =>
  `${issue.field}/${issue.code}${issue.shape === undefined ? '' : `:${issue.shape}`}`;

/** Issues counted by reason; one row counts once per reason. `rows` is the number of distinct rows. */
export function summarizeEOndirisIssues(issues: readonly EOndirisIssue[]): {
  rows: number;
  reasons: Record<string, number>;
} {
  const perRow = new Map<number | null, Set<string>>();
  for (const issue of issues) {
    const reasons = perRow.get(issue.row) ?? new Set<string>();
    reasons.add(eOndirisIssueReason(issue));
    perRow.set(issue.row, reasons);
  }
  const reasons: Record<string, number> = {};
  for (const rowReasons of perRow.values())
    for (const reason of rowReasons) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return { rows: perRow.size, reasons };
}

const fields = {
  legalName: 'company_name',
  placeName: 'region_kato',
  productionAddress: 'production_address',
  website: 'website',
  phone: 'phone',
  email: 'email',
  productName: 'product_name',
  productionCapacity: 'production_capacity',
  kpvedCode: 'kpved_code',
  kpvedName: 'kpved_name',
  enstruCode: 'enstru_code',
  enstruName: 'enstru_name',
} as const;

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Stable field ordering; never hash a caller's object insertion order. */
export function eOndirisContentHash(f: EOndirisFacts): string {
  return digest([
    'e-ondiris-facts-v1',
    f.bin,
    f.registrationNumber,
    f.legalName,
    f.placeName,
    f.productionAddress,
    f.website,
    f.phone,
    f.email,
    f.productName,
    f.productionCapacity,
    f.tnVedCode,
    f.kpvedCode,
    f.kpvedName,
    f.enstruCode,
    f.enstruName,
    f.inCountryValueShare,
    f.includedOn,
    f.active,
  ]);
}

/** MAN-25 product name comparison: trimmed, inner whitespace collapsed, case kept. Stored spelling is unchanged. */
export const eOndirisProductNameKey = (name: string | null): string | null =>
  name === null ? null : name.trim().replace(/\s+/gu, ' ') || null;

/**
 * Identity of one registry record inside a BIN (owner decision 06.12.2026; MAN-25 "same product" = same name and
 * TN VED): one registration number covers several products in registry-front. The barcode is never part of it.
 */
export function eOndirisRecordKey(f: Pick<EOndirisFacts, 'registrationNumber' | 'tnVedCode' | 'productName'>): string {
  return JSON.stringify([f.registrationNumber, f.tnVedCode, eOndirisProductNameKey(f.productName)]);
}

/**
 * A record whose key field was cleared matches `other` when both have the same registration number and agree on
 * every key field that was not cleared. Such a record is held back: it would be a second line for that product
 * (MAN-25), and the record it stands for stays as it is.
 */
export function eOndirisKeyIndex(records: Iterable<EOndirisFacts>) {
  const byRegistration = new Map<string, { names: Set<string | null>; codes: Set<string | null> }>();
  for (const facts of records) {
    const bucket = byRegistration.get(facts.registrationNumber) ?? { names: new Set(), codes: new Set() };
    bucket.names.add(eOndirisProductNameKey(facts.productName));
    bucket.codes.add(facts.tnVedCode);
    byRegistration.set(facts.registrationNumber, bucket);
  }
  return ({ facts, clearedKey }: EOndirisNormalizedRecord): boolean => {
    if (!clearedKey?.length) return false;
    const bucket = byRegistration.get(facts.registrationNumber);
    if (!bucket) return false;
    return (
      (clearedKey.includes('product_name') || bucket.names.has(eOndirisProductNameKey(facts.productName))) &&
      (clearedKey.includes('tnved_code_10') || bucket.codes.has(facts.tnVedCode))
    );
  };
}

const calendarDate = (date: string): boolean =>
  !date.startsWith('0000-') &&
  /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date + 'T00:00:00Z')) &&
  new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date;
const exclusionDate = (value: string): boolean =>
  calendarDate(value.slice(0, 10)) &&
  /^\d{4}-\d{2}-\d{2}(?:[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/.test(
    value,
  );

/** Deterministic record order: registration number, then the record key, then the content hash. */
export function compareEOndirisRecords(
  a: Pick<EOndirisNormalizedRecord, 'facts' | 'contentHash'>,
  b: Pick<EOndirisNormalizedRecord, 'facts' | 'contentHash'>,
): number {
  return (
    a.facts.registrationNumber.localeCompare(b.facts.registrationNumber, 'en') ||
    eOndirisRecordKey(a.facts).localeCompare(eOndirisRecordKey(b.facts), 'en') ||
    a.contentHash.localeCompare(b.contentHash, 'en')
  );
}

/**
 * Hash of the accepted records only. Unchanged for one record per registration; ties under one registration are
 * ordered by content hash. A skipped row is not part of it: it is neither accepted nor treated as absent.
 */
export function eOndirisScopeHash(records: readonly EOndirisNormalizedRecord[]): string {
  return digest([
    'e-ondiris-scope-v1',
    [...records]
      .sort(
        (a, b) =>
          a.facts.registrationNumber.localeCompare(b.facts.registrationNumber, 'en') ||
          a.contentHash.localeCompare(b.contentHash, 'en'),
      )
      .map((r) => [r.facts.registrationNumber, r.contentHash]),
  ]);
}

const byRow = (a: EOndirisIssue, b: EOndirisIssue) => (a.row ?? -1) - (b.row ?? -1);

/** Only verified field names from E-Ondiris_Field_Reference.docx. No positional mappings. */
export function parseEOndirisRows(input: unknown, scopeBin: string, maxRows = 25_000): EOndirisParseResult {
  if (!Array.isArray(input))
    return { kind: 'quarantined', issues: [{ row: null, field: 'data', code: 'rows_required' }] };
  if (input.length > maxRows)
    return { kind: 'quarantined', issues: [{ row: null, field: 'data', code: 'capture_too_large' }] };
  /** A row naming another or an invalid BIN: the response is not the one asked for, so the BIN is quarantined. */
  const scopeIssues: EOndirisIssue[] = [];
  const skipped: EOndirisIssue[] = [];
  type Row = { row: number; record: EOndirisNormalizedRecord; cleared: EOndirisIssue[] };
  const byKey = new Map<string, Row[]>();
  Array.from(input).forEach((raw: unknown, row) => {
    const cleared: EOndirisIssue[] = [];
    /** Optional field: the value is dropped (null) and counted, the row stays. */
    const clear = (field: string, code: EOndirisIssueCode, shape?: string): null => {
      cleared.push({ row, field, code, ...(shape === undefined ? {} : { shape }) });
      return null;
    };
    if (!object(raw)) {
      skipped.push({ row, field: 'data', code: 'object_required' });
      return;
    }
    /** MAN-25: "-", null and an empty string are empty. `undefined` marks a value of another type. */
    const text = (field: string): string | null | undefined => {
      const value = raw[field];
      if (value === null || value === undefined) return null;
      if (typeof value !== 'string') return undefined;
      const trimmed = value.trim();
      return trimmed === '' || trimmed === '-' ? null : trimmed;
    };
    const optionalText = (field: string): string | null => {
      const value = text(field);
      if (value === undefined) return clear(field, 'string_required');
      // PostgreSQL text cannot represent NUL or an unpaired UTF-16 surrogate. Never fail a whole BIN or store U+FFFD in its place.
      if (value !== null && /[\u0000\p{Cs}]/u.test(value)) return clear(field, 'text_format');
      return value;
    };

    // BIN: every row must carry the BIN that was asked for; otherwise the whole response is quarantined.
    const binText = text('bin_iin');
    let bin: string | null = null;
    if (binText === undefined) scopeIssues.push({ row, field: 'bin_iin', code: 'string_required' });
    else if (binText === null) scopeIssues.push({ row, field: 'bin_iin', code: 'identifier_missing' });
    else if (!/^\d{12}$/.test(binText))
      scopeIssues.push({ row, field: 'bin_iin', code: 'identifier_format', shape: eOndirisValueShape(binText) });
    else if (!checkBin(binText).valid) scopeIssues.push({ row, field: 'bin_iin', code: 'bin_check_digit' });
    else if (binText !== scopeBin) scopeIssues.push({ row, field: 'bin_iin', code: 'scope_mismatch' });
    else bin = binText;

    // Registration number is the record key: a row without a usable one is skipped (owner rule 07.12.2026).
    const registrationText = text('registration_number');
    let registrationNumber: string | null = null;
    let skip: EOndirisIssue | null = null;
    if (registrationText === undefined) skip = { row, field: 'registration_number', code: 'string_required' };
    else if (registrationText === null) skip = { row, field: 'registration_number', code: 'identifier_missing' };
    else {
      const collapsed = registrationText.replace(/\s+/gu, ' ');
      if (REGISTRATION_NUMBER.test(collapsed)) registrationNumber = collapsed;
      else
        skip = { row, field: 'registration_number', code: 'identifier_format', shape: eOndirisValueShape(collapsed) };
    }

    const texts = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, optionalText(field)])) as Pick<
      EOndirisFacts,
      keyof typeof fields
    >;
    const tnVedText = optionalText('tnved_code_10');
    const tnVedCode =
      tnVedText === null || /^\d{10}$/.test(tnVedText)
        ? tnVedText
        : clear('tnved_code_10', 'identifier_format', eOndirisValueShape(tnVedText));
    const decimal = optionalText('dvc_percent');
    let inCountryValueShare: string | null = null;
    if (decimal !== null) {
      if (!/^\d+(?:\.\d{1,2})?$/.test(decimal)) clear('dvc_percent', 'decimal_format');
      else {
        const [whole = '', fraction = ''] = decimal.split('.');
        const significantWhole = whole.replace(/^0+/, '') || '0';
        // Avoid unbounded BigInt conversion for an invalid transport number.
        const hundredths =
          significantWhole.length > 3 ? 10_001n : BigInt(significantWhole) * 100n + BigInt(fraction.padEnd(2, '0'));
        if (hundredths > 10_000n) clear('dvc_percent', 'percentage_range');
        else inCountryValueShare = `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')}`;
      }
    }
    let includedOn = optionalText('registry_inclusion_date');
    if (includedOn !== null && !calendarDate(includedOn)) includedOn = clear('registry_inclusion_date', 'date_format');
    let active: boolean | null = null;
    if (typeof raw.is_active === 'boolean') active = raw.is_active;
    else if (raw.is_active !== null && raw.is_active !== undefined) clear('is_active', 'boolean_required');
    // MAN-25: an excluded entry is shown as Not active. registry-front marks an excluded (hidden) entry with
    // `hidden_at`; the reason text is neither kept nor hashed, only the resulting inactive state. A `hidden_at` of
    // another type leaves the state unknown (null), never active.
    const hiddenAt = text('hidden_at');
    if (hiddenAt === undefined) {
      clear('hidden_at', 'string_required');
      active = null;
    } else if (hiddenAt !== null) {
      if (exclusionDate(hiddenAt)) active = false;
      else {
        clear('hidden_at', 'date_format');
        active = null;
      }
    }

    if (bin === null) return;
    if (registrationNumber === null) {
      skipped.push(skip ?? { row, field: 'registration_number', code: 'identifier_missing' });
      return;
    }
    const facts: EOndirisFacts = {
      bin,
      registrationNumber,
      ...texts,
      tnVedCode,
      inCountryValueShare,
      includedOn,
      active,
    };
    const clearedKey = E_ONDIRIS_CLEARABLE_KEY_FIELDS.filter((field) => cleared.some((issue) => issue.field === field));
    const record: EOndirisNormalizedRecord = {
      facts,
      contentHash: eOndirisContentHash(facts),
      ...(clearedKey.length > 0 ? { clearedKey } : {}),
    };
    const key = eOndirisRecordKey(facts);
    const group = byKey.get(key) ?? [];
    group.push({ row, record, cleared });
    byKey.set(key, group);
  });
  if (scopeIssues.length > 0) return { kind: 'quarantined', issues: scopeIssues };
  const conflict = (rows: readonly Row[]) => {
    for (const { row } of rows) skipped.push({ row, field: 'registration_number', code: 'conflicting_registration' });
  };
  const accepted: { rows: Row[]; record: EOndirisNormalizedRecord }[] = [];
  const observedKeys: EOndirisFacts[] = [];
  for (const rows of byKey.values()) {
    // An intact key remains evidence of the product's identity even if its non-key facts conflict.
    const intact = rows.find((r) => !r.record.clearedKey);
    if (intact) observedKeys.push(intact.record.facts);
    if (new Set(rows.map((r) => r.record.contentHash)).size !== 1) {
      conflict(rows);
      continue;
    }
    // A genuine empty field and a malformed field can normalize to identical facts. Prefer the intact row
    // regardless of transport order; if every copy lost a key, retain the uncertainty of all copies.
    const record = intact?.record ?? {
      ...rows[0]!.record,
      clearedKey: E_ONDIRIS_CLEARABLE_KEY_FIELDS.filter((field) =>
        rows.some((r) => r.record.clearedKey?.includes(field)),
      ),
    };
    accepted.push({ rows, record });
  }
  const matches = eOndirisKeyIndex(observedKeys);
  const kept = accepted.filter(({ rows, record }) => {
    if (!matches(record)) return true;
    conflict(rows);
    return false;
  });
  // A non-empty response without one usable row is not a copy of the registry: quarantine, never an empty scope.
  if (kept.length === 0 && skipped.length > 0) return { kind: 'quarantined', issues: skipped.sort(byRow) };
  return {
    kind: 'valid',
    records: kept.map(({ record }) => record).sort(compareEOndirisRecords),
    skipped: skipped.sort(byRow),
    cleared: kept.flatMap(({ rows }) => rows.flatMap((r) => r.cleared)).sort(byRow),
  };
}
