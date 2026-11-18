import { createHash } from 'node:crypto';
import posix from 'node:path/posix';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import yauzl from 'yauzl';
import { ProblemException } from '../../common/problem.js';

export type SourceKind = 'manufacturer' | 'lps';
export type OriginalCell = {
  address: string;
  type: string;
  value: string | null;
  numericLexical: string | null;
  numberFormat: string;
  formula: string | null;
  comment: string | null;
  hyperlink: string | null;
};
export type OriginalRow = { sheet: string; row: number; cells: OriginalCell[]; flags: string[]; bin: string | null };
export type WorkbookEvidence = {
  sha256: string;
  byteLength: number;
  sheet: string;
  dateSystem: '1900' | '1904';
  columns: number;
  header: OriginalCell[];
  rows: OriginalRow[];
};
const bad = () => new ProblemException(400, 'migration_source_invalid', 'Некорректный или слишком большой XLSX.');
const list = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];
type Xml = Record<string, any>;
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: true,
});
function xml(bytes: Buffer): Xml {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw bad();
  }
  if (text.includes('\u0000') || /<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true) throw bad();
  return parser.parse(text) as Xml;
}
function text(node: any): string {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string') return node;
  if (node.t !== undefined) return list(node.t).map(text).join('');
  if (node.r !== undefined) return list(node.r).map(text).join('');
  return String(node['#text'] ?? '');
}
function relationTarget(base: string, target: string): string {
  if (!target || target.includes('\\') || target.includes('\0') || /^[a-z]+:/i.test(target)) throw bad();
  const resolved = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(base), target));
  if (!resolved.startsWith('xl/') || resolved.includes('../')) throw bad();
  return resolved;
}
/** ZIP and XML limits precede parsing. Original lexical values are retained; formulas are never evaluated. */
async function unzip(buffer: Buffer): Promise<Map<string, Buffer>> {
  if (buffer.length === 0 || buffer.length > 16 * 1024 * 1024) throw bad();
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (error, zip) => {
      if (error || !zip) {
        reject(bad());
        return;
      }
      const files = new Map<string, Buffer>();
      let total = 0,
        count = 0,
        closed = false;
      const fail = () => {
        if (!closed) {
          closed = true;
          zip.close();
          reject(bad());
        }
      };
      zip.on('error', fail);
      zip.on('end', () => {
        if (!closed) {
          closed = true;
          resolve(files);
        }
      });
      zip.on('entry', (entry) => {
        if (
          ++count > 256 ||
          entry.generalPurposeBitFlag & 1 ||
          entry.uncompressedSize > 16 * 1024 * 1024 ||
          (total += entry.uncompressedSize) > 48 * 1024 * 1024 ||
          entry.fileName.startsWith('/') ||
          entry.fileName.split('/').includes('..') ||
          files.has(entry.fileName)
        ) {
          fail();
          return;
        }
        if (entry.fileName.endsWith('/')) {
          zip.readEntry();
          return;
        }
        if (
          !/^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/[a-zA-Z]+\.xml|xl\/[a-zA-Z0-9_.\/-]+)$/.test(
            entry.fileName,
          ) ||
          /vbaProject|externalLinks|embeddings|activeX/i.test(entry.fileName)
        ) {
          fail();
          return;
        }
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) {
            fail();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          stream.on('error', fail);
          stream.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > entry.uncompressedSize) {
              stream.destroy();
              fail();
            } else chunks.push(chunk);
          });
          stream.on('end', () => {
            if (closed) return;
            if (size !== entry.uncompressedSize) {
              fail();
              return;
            }
            files.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}
const BUILTIN: Record<number, string> = {
  0: 'General',
  1: '0',
  2: '0.00',
  9: '0%',
  10: '0.00%',
  14: 'mm-dd-yy',
  15: 'd-mmm-yy',
  16: 'd-mmm',
  17: 'mmm-yy',
  22: 'm/d/yy h:mm',
  49: '@',
};
/** Only the two contracted worksheets are loadable. No PDF reader or formula engine is involved. */
export const readInitialWorkbook = (buffer: Buffer, kind: SourceKind) => readEvidence(buffer, kind);
export const readMappingWorkbook = (buffer: Buffer) => readEvidence(buffer, 'pdf_mapping');
async function readEvidence(buffer: Buffer, kind: SourceKind | 'pdf_mapping'): Promise<WorkbookEvidence> {
  const files = await unzip(buffer),
    get = (path: string) => {
      const b = files.get(path);
      if (!b) throw bad();
      return xml(b);
    };
  const workbook = get('xl/workbook.xml').workbook;
  const date1904 = workbook.workbookPr?.date1904;
  if (date1904 !== undefined && !['0', '1', 'true', 'false'].includes(date1904)) throw bad();
  const sheets = list<Xml>(workbook.sheets?.sheet);
  const sheetName =
      kind === 'manufacturer' ? "1. IMBC Manufacturers' Data" : kind === 'lps' ? 'Sheet1' : sheets[0]?.name,
    columns = kind === 'manufacturer' ? 38 : kind === 'lps' ? 19 : 3;
  const sheet = sheets.find((s) => s.name === sheetName);
  if (!sheet || typeof sheetName !== 'string') throw bad();
  const workbookRels = list<Xml>(get('xl/_rels/workbook.xml.rels').Relationships?.Relationship);
  const sheetRel = workbookRels.find((r) => r.Id === sheet['r:id']);
  if (!sheetRel || sheetRel.TargetMode === 'External') throw bad();
  const sheetPath = relationTarget('xl/workbook.xml', sheetRel.Target),
    sheetXml = get(sheetPath).worksheet;
  const strings = files.has('xl/sharedStrings.xml') ? list<any>(get('xl/sharedStrings.xml').sst?.si).map(text) : [];
  if (strings.length > 150000 || strings.some((s) => s.length > 100000)) throw bad();
  const styles = files.has('xl/styles.xml') ? get('xl/styles.xml').styleSheet : {},
    formats = new Map<number, string>(Object.entries(BUILTIN).map(([k, v]) => [Number(k), v]));
  for (const f of list<Xml>(styles.numFmts?.numFmt)) formats.set(Number(f.numFmtId), f.formatCode);
  const xfs = list<Xml>(styles.cellXfs?.xf),
    relsPath = posix.join(posix.dirname(sheetPath), '_rels', posix.basename(sheetPath) + '.rels');
  const rels = files.has(relsPath) ? list<Xml>(get(relsPath).Relationships?.Relationship) : [];
  const comments = new Map<string, string>();
  for (const rel of rels.filter((r) => String(r.Type).endsWith('/comments'))) {
    if (rel.TargetMode === 'External') throw bad();
    for (const c of list<Xml>(get(relationTarget(sheetPath, rel.Target)).comments?.commentList?.comment))
      comments.set(c.ref, text(c.text));
  }
  const hyperlinks = new Map<string, string>();
  for (const h of list<Xml>(sheetXml.hyperlinks?.hyperlink)) {
    const rel = rels.find((r) => r.Id === h['r:id']);
    if (rel && !String(rel.Type).endsWith('/hyperlink')) throw bad();
    hyperlinks.set(h.ref, rel?.Target ?? h.location ?? '');
  }
  const rows: OriginalRow[] = [],
    seen = new Set<number>();
  let header: OriginalCell[] = [];
  for (const r of list<Xml>(sheetXml.sheetData?.row)) {
    const row = Number(r.r);
    if (!Number.isInteger(row) || row < 1 || row > 2001 || seen.has(row)) throw bad();
    seen.add(row);
    const cells: OriginalCell[] = [],
      addresses = new Set<string>();
    for (const c of list<Xml>(r.c)) {
      const match = /^([A-Z]+)([1-9][0-9]*)$/.exec(c.r);
      if (!match || Number(match[2]) !== row || addresses.has(c.r)) throw bad();
      addresses.add(c.r);
      const col = match[1]!.split('').reduce((n, x) => n * 26 + x.charCodeAt(0) - 64, 0);
      if (col > columns) throw bad();
      const type = c.t ?? 'n',
        lexical = c.v === undefined ? null : text(c.v);
      let value = lexical;
      if (type === 's') {
        if (lexical === null || !/^\d+$/.test(lexical) || Number(lexical) >= strings.length) throw bad();
        value = strings[Number(lexical)]!;
      } else if (type === 'inlineStr') value = text(c.is);
      if (value !== null && value.length > 100000) throw bad();
      const style = c.s === undefined ? 0 : Number(c.s);
      if (!Number.isInteger(style) || style < 0 || (style > 0 && !xfs[style])) throw bad();
      cells.push({
        address: c.r,
        type,
        value,
        numericLexical: type === 'n' ? lexical : null,
        numberFormat: formats.get(Number(xfs[style]?.numFmtId ?? 0)) ?? `builtin:${xfs[style]?.numFmtId}`,
        formula: c.f === undefined ? null : text(c.f),
        comment: comments.get(c.r) ?? null,
        hyperlink: hyperlinks.get(c.r) ?? null,
      });
    }
    cells.sort((a, b) => a.address.length - b.address.length || a.address.localeCompare(b.address));
    if (row === 1) {
      header = cells;
      continue;
    }
    if (!cells.some((c) => c.value !== null && c.value !== '')) continue;
    const value = (col: string) => cells.find((c) => c.address === col + row)?.value ?? null;
    const flags: string[] = [];
    let bin = kind === 'manufacturer' ? value('D') : null;
    if (kind === 'manufacturer') {
      if (!bin || !/^\d{12}$/.test(bin)) {
        flags.push('bin_missing_or_format');
        bin = null;
      } else if (!binChecksum(bin)) flags.push('bin_checksum');
      if (cells.find((c) => c.address === 'D' + row)?.type === 'n') flags.push('bin_numeric_source');
      if (/OUT OF|N\/A/i.test(value('F') ?? '')) flags.push('commodity_group_unmapped');
      const execution = cells.find((c) => c.address === 'AG' + row);
      if (execution?.type === 'n' && execution.numberFormat === 'General' && /^(?:0|1)$/.test(execution.value ?? ''))
        flags.push('execution_scale_ambiguous');
      if (value('Y') === null && /^(?:yes|да)$/i.test(value('X') ?? '')) flags.push('survey_date_missing');
    }
    if (cells.some((c) => c.formula !== null)) flags.push('formula_preserved_not_executed');
    if (cells.some((c) => c.type === 'e')) flags.push('excel_error_preserved');
    rows.push({ sheet: sheetName, row, cells, flags, bin });
  }
  if (!header.length || !rows.length) throw bad();
  rows.sort((a, b) => a.row - b.row);
  if (kind === 'manufacturer') {
    const groups = new Map<string, OriginalRow[]>();
    for (const r of rows)
      if (r.bin) {
        const g = groups.get(r.bin) ?? [];
        g.push(r);
        groups.set(r.bin, g);
      }
    for (const group of groups.values())
      for (const column of ['B', 'C', 'G', 'H', 'I', 'J', 'K', 'L', 'AJ', 'AK']) {
        const distinct = new Set(
          group
            .map((r) => r.cells.find((c) => c.address === column + r.row)?.value ?? null)
            .filter((v) => v !== null && v !== ''),
        );
        if (distinct.size > 1) for (const r of group) r.flags.push(`company_conflict:${column}`);
      }
    const names = new Map<string, OriginalRow[]>();
    for (const r of rows) {
      const name = (r.cells.find((c) => c.address === 'C' + r.row)?.value ?? '')
        .normalize('NFKC')
        .trim()
        .replace(/\s+/gu, ' ')
        .toLowerCase();
      if (name && r.bin) {
        const group = names.get(name) ?? [];
        group.push(r);
        names.set(name, group);
      }
    }
    for (const group of names.values())
      if (new Set(group.map((r) => r.bin)).size > 1) for (const r of group) r.flags.push('company_name_bin_conflict');
  }
  return {
    sha256: createHash('sha256').update(buffer).digest('hex'),
    byteLength: buffer.length,
    sheet: sheetName,
    columns,
    dateSystem: date1904 === '1' || date1904 === 'true' ? '1904' : '1900',
    header,
    rows,
  };
}
export function binChecksum(bin: string): boolean {
  if (!/^\d{12}$/.test(bin)) return false;
  const digits = bin.split('').map(Number);
  let n = digits.slice(0, 11).reduce((s, d, i) => s + d * (i + 1), 0) % 11;
  if (n === 10) n = digits.slice(0, 11).reduce((s, d, i) => s + d * [3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2][i]!, 0) % 11;
  return n !== 10 && n === digits[11];
}
