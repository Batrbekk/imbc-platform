import { createHash } from 'node:crypto';
import * as XLSX from '@e965/xlsx';
import { ProblemException } from '../../common/problem.js';
import { readMappingWorkbook, type OriginalRow, type OriginalCell, type WorkbookEvidence } from './workbook.js';
export type PdfMappingRow = OriginalRow & { reference: string | null; filename: string | null };
export type PdfMappingEvidence = Omit<WorkbookEvidence, 'rows'> & {
  rows: PdfMappingRow[];
  format: 'csv' | 'xlsx' | 'xls';
};
const invalid = () =>
  new ProblemException(
    400,
    'migration_pdf_map_invalid',
    'Нужна таблица filename/reference → BIN без неоднозначных заголовков.',
  );
/** Bounded RFC4180 reader; spreadsheet formulas and hyperlinks remain inert source strings. */
function csv(bytes: Buffer): string[][] {
  if (bytes.length > 4 * 1024 * 1024 || bytes.includes(0)) throw invalid();
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw invalid();
  }
  const text = decoded.replace(/^\uFEFF/, ''),
    out: string[][] = [];
  let row: string[] = [],
    value = '',
    quoted = false,
    ended = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
          ended = true;
        }
      } else value += c;
    } else if (c === '"') {
      if (value || ended) throw invalid();
      quoted = true;
    } else if (c === ',' || c === '\n' || c === '\r') {
      row.push(value);
      value = '';
      ended = false;
      if (row.length > 3) throw invalid();
      if (c !== ',') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        out.push(row);
        row = [];
        if (out.length > 2001) throw invalid();
      }
    } else {
      if (ended) throw invalid();
      value += c;
    }
    if (value.length > 100000) throw invalid();
  }
  if (quoted) throw invalid();
  if (value || row.length) {
    row.push(value);
    out.push(row);
  }
  return out;
}
const original = (address: string, value: string): OriginalCell => ({
  address,
  type: 'text',
  value,
  numericLexical: null,
  numberFormat: '@',
  formula: null,
  comment: null,
  hyperlink: null,
});
export async function readPdfMappingSource(bytes: Buffer, filename: string): Promise<PdfMappingEvidence> {
  let evidence: WorkbookEvidence;
  let format: 'csv' | 'xlsx' | 'xls';
  if (/\.csv$/i.test(filename)) {
    format = 'csv';
    const rows = csv(bytes);
    if (rows.length < 2) throw invalid();
    const cells = (values: string[], row: number) =>
      values.map((v, i) => original(String.fromCharCode(65 + i) + row, v));
    evidence = {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteLength: bytes.length,
      sheet: 'CSV',
      dateSystem: '1900',
      columns: rows[0]!.length,
      header: cells(rows[0]!, 1),
      rows: rows
        .slice(1)
        .map((r, i) => ({ sheet: 'CSV', row: i + 2, cells: cells(r, i + 2), flags: [], bin: null }))
        .filter((r) => r.cells.some((c) => c.value !== '')),
    };
  } else if (/\.xlsx$/i.test(filename)) {
    format = 'xlsx';
    evidence = await readMappingWorkbook(bytes);
  } else if (/\.xls$/i.test(filename)) {
    format = 'xls';
    evidence = await readLegacyMappingWorkbook(bytes);
  } else throw invalid();
  const headers = evidence.header.map((c) => ({
    column: c.address.replace(/\d+$/, ''),
    name: (c.value ?? '').trim().toLowerCase(),
  }));
  if (
    headers.length < 2 ||
    headers.length > 3 ||
    new Set(headers.map((c) => c.name)).size !== headers.length ||
    headers.some((c) => !['bin', 'filename', 'reference'].includes(c.name)) ||
    !headers.some((c) => c.name === 'bin') ||
    !headers.some((c) => c.name === 'filename' || c.name === 'reference')
  )
    throw invalid();
  const rows: PdfMappingRow[] = evidence.rows.map((r) => {
    const field = (name: string) => {
      const column = headers.find((h) => h.name === name)?.column;
      return column ? (r.cells.find((c) => c.address === column + r.row)?.value?.trim() ?? null) : null;
    };
    const bin = field('bin'),
      reference = field('reference') || null,
      filename = field('filename') || null,
      flags = [...r.flags];
    if (!bin || !/^\d{12}$/.test(bin)) flags.push('bin_missing_or_format');
    if (!reference && !filename) flags.push('pdf_reference_missing');
    if (filename && (!/\.pdf$/i.test(filename) || /[\/\\\x00-\x1f]/.test(filename) || filename.length > 255))
      flags.push('pdf_filename_invalid');
    if (reference && (reference.length > 512 || /[\x00-\x1f]/.test(reference))) flags.push('pdf_reference_invalid');
    if (r.cells.some((c) => c.formula !== null)) flags.push('pdf_formula_unresolved');
    return { ...r, bin: bin && /^\d{12}$/.test(bin) ? bin : null, reference, filename, flags };
  });
  const refs = new Map<string, PdfMappingRow[]>();
  for (const r of rows)
    for (const key of [r.reference && 'reference:' + r.reference, r.filename && 'filename:' + r.filename].filter(
      (k): k is string => !!k,
    )) {
      const group = refs.get(key) ?? [];
      group.push(r);
      refs.set(key, group);
    }
  for (const group of refs.values())
    if (new Set(group.map((r) => r.bin)).size > 1) for (const r of group) r.flags.push('pdf_reference_bin_conflict');
  if (!rows.length || rows.length > 2000) throw invalid();
  return { ...evidence, rows, format };
}
/** Legacy XLS implementation lives behind the same evidence/limits contract. No executable workbook actions are invoked. */
async function readLegacyMappingWorkbook(bytes: Buffer): Promise<WorkbookEvidence> {
  if (
    bytes.length < 512 ||
    bytes.length > 4 * 1024 * 1024 ||
    bytes.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1'
  )
    throw invalid();
  try {
    const cfb = XLSX.CFB.read(bytes, { type: 'buffer' });
    let total = 0;
    if (!Array.isArray(cfb.FileIndex) || cfb.FileIndex.length > 64) throw invalid();
    for (const entry of cfb.FileIndex) {
      if (entry.type === 2) {
        if (
          ![
            'Workbook',
            'Book',
            '\u0005SummaryInformation',
            '\u0005DocumentSummaryInformation',
            '\u0001Sh33tJ5',
          ].includes(entry.name) ||
          !entry.content ||
          (total += entry.content.length) > 4 * 1024 * 1024
        )
          throw invalid();
      }
    }
    const workbook = XLSX.read(bytes, {
      type: 'buffer',
      dense: false,
      cellFormula: true,
      cellNF: true,
      cellText: false,
      cellDates: false,
      sheetRows: 2002,
      bookVBA: false,
    });
    if (workbook.SheetNames.length !== 1) throw invalid();
    const name = workbook.SheetNames[0]!,
      sheet = workbook.Sheets[name];
    if (!sheet) throw invalid();
    const range = XLSX.utils.decode_range(sheet['!fullref'] ?? sheet['!ref'] ?? 'A1');
    if (range.e.c > 2 || range.e.r > 2000 || sheet['!type']) throw invalid();
    const rows: OriginalRow[] = [];
    let header: OriginalCell[] = [];
    for (let row = 0; row <= range.e.r; row++) {
      const cells: OriginalCell[] = [];
      for (let col = 0; col <= range.e.c; col++) {
        const address = XLSX.utils.encode_cell({ r: row, c: col }),
          cell = sheet[address] as XLSX.CellObject | undefined;
        if (!cell) continue;
        const value = cell.v === undefined ? null : String(cell.v);
        if (value !== null && value.length > 100000) throw invalid();
        cells.push({
          address,
          type: cell.t,
          value,
          numericLexical: cell.t === 'n' ? value : null,
          numberFormat: String(cell.z ?? 'General'),
          formula: cell.f ?? null,
          comment: cell.c?.map((c) => c.t).join('\n') ?? null,
          hyperlink: cell.l?.Target ?? null,
        });
      }
      if (row === 0) {
        header = cells;
        continue;
      }
      if (!cells.some((c) => c.value !== null && c.value !== '')) continue;
      rows.push({
        sheet: name,
        row: row + 1,
        cells,
        flags: cells.some((c) => c.type === 'e') ? ['excel_error_preserved'] : [],
        bin: null,
      });
    }
    if (!header.length || !rows.length) throw invalid();
    return {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      byteLength: bytes.length,
      sheet: name,
      dateSystem: workbook.Workbook?.WBProps?.date1904 ? '1904' : '1900',
      columns: range.e.c + 1,
      header,
      rows,
    };
  } catch {
    throw invalid();
  }
}
