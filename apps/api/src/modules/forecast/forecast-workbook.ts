import { createHash } from 'node:crypto';
import {
  eachConsolidatedRow,
  InvalidForecastWorkbook,
  type ForecastXmlCell,
  type ForecastXmlRow,
} from './workbook-xml.js';

// DBML fixes physical columns on consolidated. FPAL in E is outside this contract.
const sourceColumns = {
  source_id: { column: 'A', heading: 'id' },
  kpved_code: { column: 'B', heading: 'KPVED_code' },
  kpved_name: { column: 'C', heading: 'KPVED_name' },
  tn_ved_code: { column: 'D', heading: 'TNVED_code' },
  commodity: { column: 'F', heading: 'Commodity name' },
  subcommodity: { column: 'G', heading: 'sub_commodity_name' },
  description: { column: 'H', heading: 'Full Description' },
  unit: { column: 'I', heading: 'Unit of Measure' },
  total_quantity: { column: 'J', heading: '' },
} as const;
export type ForecastSourceField = keyof typeof sourceColumns;
const fields = Object.keys(sourceColumns) as ForecastSourceField[];
const requiredHeaders = fields.filter((field) => field !== 'source_id');
/**
 * FC-10, решение IMBC 01.12.2026: утверждённая книга — один лист, столбцы находятся по заголовку.
 * Commodity_group — готовая привязка к группе A–E; Sub_commodity_name — текст строки, без справочника;
 * FPAL_code хранится и показывается только сотрудникам IMBC. Своих id/filter у книги нет.
 */
const bookHeadings = {
  commodity_group: 'Commodity_group',
  kpved_code: 'KPVED_code',
  kpved_name: 'KPVED_name',
  tn_ved_code: 'TNVED_code',
  fpal_code: 'FPAL_code',
  commodity: 'Commodity_name',
  subcommodity: 'Sub_commodity_name',
  description: 'Full_Description',
  unit: 'Unit_of_Measure',
  total_quantity: '',
} as const;
type BookField = keyof typeof bookHeadings;
export type ForecastHeaderField = ForecastSourceField | 'commodity_group' | 'fpal_code';
const optionalBookHeaders: readonly BookField[] = ['fpal_code'];
export type ForecastBookFormat = 'consolidated' | 'book';
export class ForecastWorkbookContractError extends Error {
  constructor(
    readonly code: 'forecast_horizon_invalid' | 'forecast_headers_invalid',
    readonly fields: readonly ForecastHeaderField[] = [],
  ) {
    super(code);
  }
}
type ApprovedAlias = Readonly<{ source: string; dictionaryEntryId: string }>;
export type ForecastApprovedAliases = Readonly<{
  commodities: readonly ApprovedAlias[];
  subcommodities: readonly (ApprovedAlias & { parentCommodityId: string })[];
  units: readonly ApprovedAlias[];
  kpved: readonly ApprovedAlias[];
  /** Current official TN VED code/prefix catalogue, not inferred from product text. */
  tnVedCodes: readonly string[];
}>;
export type ForecastStagingLine = Readonly<{
  rowNumber: number;
  sourceId: string | null;
  kpvedCode: string | null;
  kpvedName: string | null;
  kpvedEntryId: string | null;
  tnVedCode: string;
  commodityId: string;
  /** Legacy consolidated rows only. A 2026-12-01 book row carries the literal subcommodityName instead. */
  subcommodityId: string | null;
  description: string;
  unitId: string;
  /** Original normalized decimal lexical value, suitable for an exact PostgreSQL numeric bind. */
  totalQuantity: string;
  /** Present on book rows only, so legacy canonical lines keep their exact ten keys. */
  subcommodityName?: string;
  fpalCode?: string | null;
}>;
type ForecastCanonicalLine = Omit<ForecastStagingLine, 'rowNumber'>;
type ForecastIssueCell = ForecastXmlCell & {
  canonicalLine?: { version: 1; line: ForecastCanonicalLine };
  correctionDefaults?: { version: 1; values: Partial<ForecastCanonicalLine>; blank: boolean };
};
type ForecastIssueSourceValues = Partial<Record<ForecastSourceField, ForecastIssueCell | null>>;
export type ForecastStagingIssue = Readonly<{
  rowNumber: number;
  field: ForecastSourceField;
  problem:
    | 'required'
    | 'invalid_text'
    | 'invalid_code'
    | 'invalid_quantity'
    | 'negative_quantity'
    | 'unmapped_alias'
    | 'ambiguous_alias';
  /** The issue cell, and server-produced correction evidence under an allowed field. */
  sourceValues: ForecastIssueSourceValues;
}>;
type ReviewCell = string | null;
type ReviewRow = { group: ReviewCell; code: ReviewCell; commodity: ReviewCell; subcategory: ReviewCell; unit: ReviewCell; total: ReviewCell };
/** FC-05: a non-blocking hint for the IMBC specialist; the row stays in the draft. */
export type ForecastSensitiveMatch = Readonly<{ rowNumber: number; field: 'description' | 'subcommodity'; term: string }>;
export type ForecastStagingWorkbook = {
  format: ForecastBookFormat;
  preview: {hasGroup:boolean;book:boolean;rows:ReviewRow[]};
  source: { sheet: string; sha256: string; byteLength: number };
  sensitiveMatches: ForecastSensitiveMatch[];
  horizonEndYear: number;
  sourceRows: number;
  sourceGroups: {rowNumber:number;label:string}[];
  acceptedLines: ForecastStagingLine[];
  withheldRows: number[];
  issues: ForecastStagingIssue[];
};

type ColumnField = ForecastHeaderField;
type HeaderContract = { format: ForecastBookFormat; columns: Map<ColumnField, string> };
/** The fixed legacy A:J positions win; otherwise the headings of the 2026-12-01 book. */
function sheetContract(cells: ForecastXmlRow, horizon: number, sheet: string): HeaderContract {
  try {
    return legacyHeaderMapping(cells, horizon);
  } catch (legacy) {
    try {
      return bookHeaderMapping(cells, horizon);
    } catch (book) {
      throw sheet === 'consolidated' ? legacy : book;
    }
  }
}
const totalHeading = (format: ForecastBookFormat, horizon: number) =>
  format === 'book' ? `Total_Estimated_until_${horizon}` : `Total Estimated until ${horizon}`;

function legacyHeaderMapping(cells: ForecastXmlRow, horizon: number): HeaderContract {
  const mapped = new Map<ColumnField, string>();
  for (const field of fields) {
    const { column, heading } = sourceColumns[field];
    const cell = cells.get(column);
    const expected = field === 'total_quantity' ? totalHeading('consolidated', horizon) : heading;
    if (cell?.kind === 'text' && cell.value?.trim() === expected)
      mapped.set(field, column);
  }
  const missingFields = requiredHeaders.filter((field) => !mapped.has(field));
  if (missingFields.length)
    throw new ForecastWorkbookContractError('forecast_headers_invalid', missingFields);
  const group = cells.get('K');
  // Optional K is read only for its explicit Commodity_group header.
  if (group?.kind === 'text' && group.value?.trim() === 'Commodity_group') mapped.set('commodity_group', 'K');
  return { format: 'consolidated', columns: mapped };
}

/** The 2026-12-01 book: each heading once, in any column; unknown columns (id, filter, notes) never contribute. */
function bookHeaderMapping(cells: ForecastXmlRow, horizon: number): HeaderContract {
  const wanted = new Map<string, BookField>(
    (Object.keys(bookHeadings) as BookField[]).map((field) => [
      field === 'total_quantity' ? totalHeading('book', horizon) : bookHeadings[field],
      field,
    ]),
  );
  const mapped = new Map<ColumnField, string>();
  const repeated = new Set<ColumnField>();
  for (const [column, cell] of cells) {
    const field = cell.kind === 'text' ? wanted.get(cell.value?.trim() ?? '') : undefined;
    if (!field) continue;
    if (mapped.has(field)) repeated.add(field);
    mapped.set(field, column);
  }
  const absent = (Object.keys(bookHeadings) as BookField[]).filter(
    (field) => !mapped.has(field) && !optionalBookHeaders.includes(field),
  );
  if (absent.length || repeated.size)
    throw new ForecastWorkbookContractError('forecast_headers_invalid', [...absent, ...repeated]);
  return { format: 'book', columns: mapped };
}

function aliasesFor<T extends ApprovedAlias>(
  input: readonly T[],
  key: (entry: T) => string,
) {
  const result = new Map<string, Set<string>>();
  for (const entry of input) {
    const lookup = key(entry),
      matches = result.get(lookup) ?? new Set<string>();
    matches.add(entry.dictionaryEntryId);
    result.set(lookup, matches);
  }
  return result;
}
const scoped = (commodityId: string, name: string) =>
  JSON.stringify([commodityId, name]);
const missing = (cell: ForecastXmlCell | null) =>
  !cell ||
  (cell.kind !== 'unsupported' && cell.kind !== 'error' && !cell.value?.trim());
const tnVedCodePattern = /^[0-9]{1,10}$/;
function hasKnownPrefix(codes: readonly string[], prefix: string) {
  let left = 0,
    right = codes.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (codes[middle]! < prefix) left = middle + 1;
    else right = middle;
  }
  return codes[left]?.startsWith(prefix) ?? false;
}
const decimal =
  /^([+-]?)(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE]([+-]?[0-9]{1,4}))?$/;
const controls = /[\u0000-\u001f\u007f-\u009f]/u;
/** Book TN VED codes are printed in groups ("8481 80 519 0"); the stored code is its digits. */
const bookTnVed = (value: string) => value.replace(/[\s\u00a0\u202f]+/gu, '');

/**
 * FC-05, решение IMBC 01.12.2026: IMBC убрал из текстов названия операторов, проектов и брендов; всё, что
 * осталось, подсвечивается специалисту при предпросмотре и не блокирует публикацию. Короткие слова,
 * совпадающие с обычной лексикой (Shell, Eni), и аббревиатуры ищутся с учётом регистра.
 */
export const FORECAST_SENSITIVE_TERMS: readonly { term: string; caseSensitive: boolean }[] = [
  // «chevron packing» — уплотнение, поэтому Chevron тоже с учётом регистра.
  ...['NCOC', 'TCO', 'KPO', 'CNPC', 'KMG', 'Shell', 'Eni', 'Agip', 'Chevron'].map((term) => ({ term, caseSensitive: true })),
  ...[
    'Tengiz', 'TengizChevroil', 'Kashagan', 'Karachaganak', 'ExxonMobil', 'Exxon', 'Lukoil',
    'TotalEnergies', 'KazMunayGas', 'Inpex', 'North Caspian Operating', 'Karachaganak Petroleum Operating',
  ].map((term) => ({ term, caseSensitive: false })),
];
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function sensitiveMatcher(extra: readonly string[] = []) {
  const terms = [
    ...FORECAST_SENSITIVE_TERMS,
    // Operator organization names from the platform: whole name, any letter case.
    ...extra.map((term) => term.trim()).filter((term) => Array.from(term).length >= 3)
      .map((term) => ({ term, caseSensitive: false })),
  ].map(({ term, caseSensitive }) => ({
    term,
    pattern: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`, caseSensitive ? 'u' : 'iu'),
  }));
  return (text: string | null) => (text ? terms.find(({ pattern }) => pattern.test(text))?.term : undefined);
}

export type ForecastBookValues = {
  commodities: string[];
  units: string[];
  kpved: { code: string; name: string | null }[];
  tnVed: string[];
};

/**
 * Prepares a non-published draft from the approved contract: the legacy consolidated A:J sheet, or the
 * 2026-12-01 single-sheet book located by its headings. Alias inputs come from an explicitly approved,
 * current dictionary snapshot owned by IMBC (for the book they are produced from its own values by the
 * reference step). This does not approve/redact business descriptions or change the published version.
 */
export async function stageForecastWorkbook(
  bytes: Buffer,
  horizonEndYear: number,
  approved: ForecastApprovedAliases,
  retainCorrectionDefaults = false,
  sensitiveTerms: readonly string[] = [],
): Promise<ForecastStagingWorkbook> {
  if (
    !Number.isInteger(horizonEndYear) ||
    horizonEndYear < 1000 ||
    horizonEndYear > 9999
  )
    throw new ForecastWorkbookContractError('forecast_horizon_invalid');
  const lookup = {
    commodity: aliasesFor(approved.commodities, (a) => a.source.trim()),
    subcommodity: aliasesFor(approved.subcommodities, (a) =>
      scoped(a.parentCommodityId, a.source.trim()),
    ),
    unit: aliasesFor(approved.units, (a) => a.source.trim()),
    kpved_code: aliasesFor(approved.kpved, (a) => a.source.trim()),
  };
  const knownTnVed = [
    ...new Set(
      approved.tnVedCodes.filter((code) => tnVedCodePattern.test(code)),
    ),
  ].sort();
  const sensitive = sensitiveMatcher(sensitiveTerms);
  const sensitiveMatches: ForecastSensitiveMatch[] = [];
  const sourceGroups: {rowNumber:number;label:string}[]=[];
  const preview:ReviewRow[]=[];
  let contract: HeaderContract | undefined;
  const acceptedLines: ForecastStagingLine[] = [];
  const withheldRows: number[] = [];
  const issues: ForecastStagingIssue[] = [];
  let correctionBytesLeft = 8 * 1024 * 1024;
  let sheetName = '';
  const { sheet } = await eachConsolidatedRow(bytes, (rowNumber, cells) => {
    if (rowNumber === 1) {
      contract = sheetContract(cells, horizonEndYear, sheetName);
      return { columns: new Set(contract.columns.values()), numeric: contract.columns.get('total_quantity')! };
    }
    if (!contract)
      throw new ForecastWorkbookContractError(
        'forecast_headers_invalid',
        requiredHeaders,
      );
    const book = contract.format === 'book';
    const column = (field: ColumnField) => contract!.columns.get(field);
    const cell = (field: ColumnField) => cells.get(column(field) ?? '') ?? null;
    const lineFields: ColumnField[] = [...contract.columns.keys()].filter((f) => f !== 'commodity_group');
    if (lineFields.every((f) => missing(cell(f)))) return;
    const group = column('commodity_group') ? cell('commodity_group') : null;
    if(group&&!missing(group)){
      const label=group.value?.trim();
      if(group.kind!=='text'||!label||Array.from(label).length>500||controls.test(label)) throw new InvalidForecastWorkbook();
      sourceGroups.push({rowNumber,label});
    }
    // The admin uploaded these cells. The preview has only the six reference columns;
    // source IDs, FPAL, unrelated cells and evaluated formulas cannot be returned.
    if (preview.length < 4) {
      const value=(c:ForecastXmlCell|null|undefined)=>c&&(c.kind==='text'||c.kind==='number')?c.value:null;
      preview.push({ group:value(group),code:value(cell('kpved_code')),commodity:value(cell('commodity')),subcategory:value(cell('subcommodity')),unit:value(cell('unit')),total:value(cell('total_quantity')) });
    }
    const start = issues.length;
    const issue = (
      field: ForecastSourceField,
      problem: ForecastStagingIssue['problem'],
    ) => {
      const raw = cell(field);
      issues.push({
        rowNumber,
        field,
        problem,
        sourceValues: { [field]: missing(raw) ? null : raw },
      });
    };
    const requiredText = (field: ForecastSourceField, optional = false, numeric = false) => {
      const raw = cell(field);
      if (missing(raw)) {
        if (!optional) issue(field, 'required');
        return null;
      }
      if ((raw?.kind !== 'text' && !(numeric && raw?.kind === 'number')) || !raw.value) {
        issue(field, 'invalid_text');
        return null;
      }
      return raw.value.trim();
    };
    const resolve = (field: keyof typeof lookup, value: string | null) => {
      if (value === null) return null;
      const options = lookup[field].get(value);
      if (!options?.size) {
        issue(field, 'unmapped_alias');
        return null;
      }
      if (options.size > 1) {
        issue(field, 'ambiguous_alias');
        return null;
      }
      return options.values().next().value!;
    };
    const sourceId = book ? null : requiredText('source_id', true);
    const kpvedCode = requiredText('kpved_code', true);
    const kpvedName = requiredText('kpved_name', true);
    const kpvedEntryId = resolve('kpved_code', kpvedCode);
    const rawTnVed = requiredText('tn_ved_code', false, book);
    const tnVedCode = rawTnVed === null ? null : book ? bookTnVed(rawTnVed) : rawTnVed;
    if (tnVedCode !== null) {
      if (!tnVedCodePattern.test(tnVedCode))
        issue('tn_ved_code', 'invalid_code');
      else if (!hasKnownPrefix(knownTnVed, tnVedCode))
        issue('tn_ved_code', 'unmapped_alias');
    }
    const fullDescription = requiredText('description');
    const commodityId = resolve('commodity', requiredText('commodity'));
    const subcommodity = requiredText('subcommodity');
    const subcommodityId =
      book ? null : commodityId && subcommodity
        ? resolve('subcommodity', scoped(commodityId, subcommodity))
        : null;
    let fpalCode: string | null = null;
    if (book && column('fpal_code')) {
      const raw = cell('fpal_code');
      if (!missing(raw)) {
        const value = raw?.value?.trim();
        // FPAL is kept for IMBC staff only (решение IMBC 01.12.2026); a malformed code is a broken book.
        if ((raw?.kind !== 'text' && raw?.kind !== 'number') || !value || Array.from(value).length > 200 || controls.test(value))
          throw new InvalidForecastWorkbook();
        fpalCode = value;
      }
    }
    const term = sensitive(fullDescription) ?? undefined;
    const subTerm = term ? undefined : sensitive(subcommodity);
    if (term) sensitiveMatches.push({ rowNumber, field: 'description', term });
    else if (subTerm) sensitiveMatches.push({ rowNumber, field: 'subcommodity', term: subTerm });
    const unitId = resolve('unit', requiredText('unit'));
    const quantity = cell('total_quantity');
    const totalQuantity = quantity?.value?.trim() ?? '';
    let quantityValid = false;
    if (missing(quantity)) issue('total_quantity', 'required');
    else {
      const match = totalQuantity.length <= 1000 && decimal.exec(totalQuantity);
      if (
        (quantity?.kind !== 'number' && quantity?.kind !== 'text') ||
        !match ||
        Math.abs(Number(match[2] ?? 0)) > 1000
      )
        issue('total_quantity', 'invalid_quantity');
      else {
        quantityValid = true;
        if (match[1] === '-' && /[1-9]/.test(totalQuantity.split(/[eE]/, 1)[0]!))
          issue('total_quantity', 'negative_quantity');
      }
    }
    const isolatedNegative =
      issues.length === start + 1 &&
      issues[start]?.problem === 'negative_quantity' &&
      quantity !== null;
    const bookFacts = book && subcommodity ? { subcommodityName: subcommodity, fpalCode } : {};
    if (retainCorrectionDefaults && issues.length > start && correctionBytesLeft > 0) {
      const head = issues[start]!;
      const original = head.sourceValues[head.field];
      const values: Partial<ForecastCanonicalLine> = {
        sourceId, kpvedCode, kpvedName, kpvedEntryId,
        ...(tnVedCode && tnVedCodePattern.test(tnVedCode) ? { tnVedCode } : {}),
        ...(commodityId ? { commodityId } : {}), ...(subcommodityId ? { subcommodityId } : {}),
        ...(book ? { subcommodityId: null, fpalCode } : {}), ...(book && subcommodity ? { subcommodityName: subcommodity } : {}),
        ...(fullDescription ? { description: fullDescription } : {}), ...(unitId ? { unitId } : {}),
        ...(quantityValid ? { totalQuantity } : {}),
      };
      const evidence = { version: 1 as const, values, blank: original == null };
      // The correction form still works from the agreed workbook when an older or large draft lacks defaults.
      const evidenceBytes = 70 + Buffer.byteLength(JSON.stringify(evidence), 'utf8');
      if (evidenceBytes <= correctionBytesLeft) {
        correctionBytesLeft -= evidenceBytes;
        head.sourceValues[head.field] = { ...(original ?? { kind: 'text', value: null }), correctionDefaults: evidence };
      }
    }
    if (issues.length !== start && !isolatedNegative) {
      withheldRows.push(rowNumber);
      return;
    }
    // All mandatory values and approved aliases resolve on this path. An isolated negative
    // remains withheld, but its complete meaning can be checked during explicit acceptance.
    const line: ForecastCanonicalLine = {
      sourceId,
      kpvedCode,
      kpvedName,
      kpvedEntryId,
      tnVedCode: tnVedCode!,
      commodityId: commodityId!,
      subcommodityId: subcommodityId,
      description: fullDescription!,
      unitId: unitId!,
      totalQuantity,
      ...bookFacts,
    };
    if (isolatedNegative) {
      issues[start]!.sourceValues.total_quantity = {
        ...quantity,
        ...issues[start]!.sourceValues.total_quantity,
        canonicalLine: { version: 1, line },
      };
      withheldRows.push(rowNumber);
      return;
    }
    acceptedLines.push({ rowNumber, ...line });
  }, (name) => { sheetName = name; });
  if (!contract)
    throw new ForecastWorkbookContractError(
      'forecast_headers_invalid',
      requiredHeaders,
    );
  return {
    format: contract.format,
    source: {
      sheet,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteLength: bytes.length,
    },
    horizonEndYear,
    sourceRows: acceptedLines.length + withheldRows.length,
    preview:{hasGroup:contract.columns.has('commodity_group'),book:contract.format==='book',rows:preview},
    sensitiveMatches,
    sourceGroups,
    acceptedLines,
    withheldRows,
    issues,
  };
}

/**
 * Distinct values of a 2026-12-01 book for its reference step (решение IMBC 01.12.2026): English category
 * names, units as written, KPVED codes with the book's name, and well-formed TN VED codes. Nothing else.
 */
export async function collectForecastBookValues(bytes: Buffer, horizonEndYear: number): Promise<ForecastBookValues> {
  return (await readForecastBookReferences(bytes, horizonEndYear)).values;
}

/** SME-06: detect the approved book's unique total heading during the existing bounded header scan. */
export async function readForecastBookReferences(bytes: Buffer, expectedHorizon?: number): Promise<{horizonEndYear: number; values: ForecastBookValues}> {
  if (expectedHorizon !== undefined && (!Number.isInteger(expectedHorizon) || expectedHorizon < 1000 || expectedHorizon > 9999))
    throw new ForecastWorkbookContractError('forecast_horizon_invalid');
  let horizonEndYear = expectedHorizon;
  let contract: HeaderContract | undefined;
  let sheetName = '';
  const commodities = new Set<string>(), units = new Set<string>(), tnVed = new Set<string>();
  const kpved = new Map<string, string | null>();
  const text = (c: ForecastXmlCell | null | undefined, numeric = false) =>
    c && (c.kind === 'text' || (numeric && c.kind === 'number')) && c.value?.trim() ? c.value.trim() : null;
  await eachConsolidatedRow(bytes, (rowNumber, cells) => {
    if (rowNumber === 1) {
      if (horizonEndYear === undefined) {
        const years = [...cells.values()].flatMap(cell => {
          const match = cell.kind === 'text' && cell.value?.trim().match(/^Total_Estimated_until_([1-9]\d{3})$/);
          return match ? [Number(match[1])] : [];
        });
        if (years.length !== 1) throw new ForecastWorkbookContractError('forecast_headers_invalid', ['total_quantity']);
        horizonEndYear = years[0]!;
      }
      contract = sheetContract(cells, horizonEndYear, sheetName);
      if (contract.format !== 'book') throw new ForecastWorkbookContractError('forecast_headers_invalid', ['commodity_group']);
      return { columns: new Set(contract.columns.values()), numeric: contract.columns.get('total_quantity')! };
    }
    const cell = (field: ColumnField) => cells.get(contract!.columns.get(field) ?? '') ?? null;
    const commodity = text(cell('commodity')), unit = text(cell('unit')), code = text(cell('kpved_code'));
    const tn = text(cell('tn_ved_code'), true);
    if (commodity) commodities.add(commodity);
    if (unit) units.add(unit);
    if (code && !kpved.has(code)) kpved.set(code, text(cell('kpved_name')));
    if (tn && tnVedCodePattern.test(bookTnVed(tn))) tnVed.add(bookTnVed(tn));
  }, (name) => { sheetName = name; });
  if (!contract || horizonEndYear === undefined) throw new ForecastWorkbookContractError('forecast_headers_invalid', requiredHeaders);
  return { horizonEndYear, values: {
    commodities: [...commodities], units: [...units],
    kpved: [...kpved].map(([code, name]) => ({ code, name })), tnVed: [...tnVed],
  }};
}
