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
export class ForecastWorkbookContractError extends Error {
  constructor(
    readonly code: 'forecast_horizon_invalid' | 'forecast_headers_invalid',
    readonly fields: readonly ForecastSourceField[] = [],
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
  subcommodityId: string;
  description: string;
  unitId: string;
  /** Original normalized decimal lexical value, suitable for an exact PostgreSQL numeric bind. */
  totalQuantity: string;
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
export type ForecastStagingWorkbook = {
  preview: {hasGroup:boolean;rows:ReviewRow[]};
  source: { sheet: 'consolidated'; sha256: string; byteLength: number };
  horizonEndYear: number;
  sourceRows: number;
  sourceGroups: {rowNumber:number;label:string}[];
  acceptedLines: ForecastStagingLine[];
  withheldRows: number[];
  issues: ForecastStagingIssue[];
};

function headerMapping(cells: ForecastXmlRow, horizon: number) {
  const mapped = new Map<ForecastSourceField, string>();
  for (const field of fields) {
    const { column, heading } = sourceColumns[field];
    const cell = cells.get(column);
    const expected =
      field === 'total_quantity' ? `Total Estimated until ${horizon}` : heading;
    if (cell?.kind === 'text' && cell.value?.trim() === expected)
      mapped.set(field, column);
  }
  const missing = requiredHeaders.filter((field) => !mapped.has(field));
  if (missing.length)
    throw new ForecastWorkbookContractError(
      'forecast_headers_invalid',
      missing,
    );
  return mapped;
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

/**
 * Prepares a non-published draft from the approved A:J contract. Alias inputs come from an
 * explicitly approved, current dictionary snapshot owned by IMBC, never from workbook columns.
 * This does not approve/redact business descriptions or change the published version.
 */
export async function stageForecastWorkbook(
  bytes: Buffer,
  horizonEndYear: number,
  approved: ForecastApprovedAliases,
  retainCorrectionDefaults = false,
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
  const sourceGroups: {rowNumber:number;label:string}[]=[];
  let groupColumn=false;
  const preview:ReviewRow[]=[];
  let mapping: ReturnType<typeof headerMapping> | undefined;
  const acceptedLines: ForecastStagingLine[] = [];
  const withheldRows: number[] = [];
  const issues: ForecastStagingIssue[] = [];
  let correctionBytesLeft = 8 * 1024 * 1024;
  await eachConsolidatedRow(bytes, (rowNumber, cells) => {
    if (rowNumber === 1) {
      mapping = headerMapping(cells, horizonEndYear);
      const group=cells.get('K');
      groupColumn=group?.kind==='text'&&group.value?.trim()==='Commodity_group';
      return new Set([...mapping.values(),...(groupColumn?['K']:[])]);

    }
    if (!mapping)
      throw new ForecastWorkbookContractError(
        'forecast_headers_invalid',
        requiredHeaders,
      );
    const cell = (field: ForecastSourceField) =>
      cells.get(mapping!.get(field) ?? '') ?? null;
    if (fields.every((f) => missing(cell(f)))) return;
    const group=groupColumn?cells.get('K'):null;
    if(group&&!missing(group)){
      const label=group.value?.trim();
      if(group.kind!=='text'||!label||Array.from(label).length>500||/[\u0000-\u001f\u007f-\u009f]/u.test(label)) throw new InvalidForecastWorkbook();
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
    const requiredText = (field: ForecastSourceField, optional = false) => {
      const raw = cell(field);
      if (missing(raw)) {
        if (!optional) issue(field, 'required');
        return null;
      }
      if (raw?.kind !== 'text' || !raw.value) {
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
    const sourceId = requiredText('source_id', true);
    const kpvedCode = requiredText('kpved_code', true);
    const kpvedName = requiredText('kpved_name', true);
    const kpvedEntryId = resolve('kpved_code', kpvedCode);
    const tnVedCode = requiredText('tn_ved_code');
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
      commodityId && subcommodity
        ? resolve('subcommodity', scoped(commodityId, subcommodity))
        : null;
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
    if (retainCorrectionDefaults && issues.length > start && correctionBytesLeft > 0) {
      const head = issues[start]!;
      const original = head.sourceValues[head.field];
      const values: Partial<ForecastCanonicalLine> = {
        sourceId, kpvedCode, kpvedName, kpvedEntryId,
        ...(tnVedCode && tnVedCodePattern.test(tnVedCode) ? { tnVedCode } : {}),
        ...(commodityId ? { commodityId } : {}), ...(subcommodityId ? { subcommodityId } : {}),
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
      subcommodityId: subcommodityId!,
      description: fullDescription!,
      unitId: unitId!,
      totalQuantity,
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
  });
  if (!mapping)
    throw new ForecastWorkbookContractError(
      'forecast_headers_invalid',
      requiredHeaders,
    );
  return {
    source: {
      sheet: 'consolidated',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteLength: bytes.length,
    },
    horizonEndYear,
    sourceRows: acceptedLines.length + withheldRows.length,
    preview:{hasGroup:groupColumn,rows:preview},
    sourceGroups,
    acceptedLines,
    withheldRows,
    issues,
  };
}
