import posix from 'node:path/posix';
import { SSF } from '@e965/xlsx';
import { SaxesParser, type SaxesTagNS } from 'saxes';
import yauzl, { type Entry, type ZipFile } from 'yauzl';

const MiB = 1024 * 1024;
const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OFFICE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MAX_CELL = 32767;
const MAX_COLUMN = 16384; // XFD
const MAX_ROW = 1048576;
// The legacy consolidated A:J(+K) contract and the 2026-12-01 single-sheet book (any column order up to Z).
const sourceColumns = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export type ForecastXmlCell = {
  kind: 'text' | 'number' | 'date' | 'error' | 'unsupported';
  value: string | null;
};
export type ForecastXmlRow = ReadonlyMap<string, ForecastXmlCell>;
/** Columns a header row admits to every later row, and the single numeric quantity column. */
export type ForecastRowContract = { columns: ReadonlySet<string>; numeric: string };

export class InvalidForecastWorkbook extends Error {
  readonly code = 'invalid_forecast_xlsx';
  constructor() {
    super('The consolidated XLSX is unreadable or exceeds the import bounds');
  }
}
const invalid = () => new InvalidForecastWorkbook();

async function openArchive(
  bytes: Buffer,
): Promise<{ zip: ZipFile; entries: Map<string, Entry> }> {
  if (!bytes.length || bytes.length > 64 * MiB) throw invalid();
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      bytes,
      {
        autoClose: false,
        lazyEntries: true,
        validateEntrySizes: true,
        strictFileNames: true,
      },
      (cause, zip) => {
        if (cause || !zip) return reject(invalid());
        const entries = new Map<string, Entry>();
        let size = 0;
        let done = false;
        const fail = () => {
          if (done) return;
          done = true;
          zip.close();
          reject(invalid());
        };
        zip.on('error', fail);
        zip.on('entry', (entry: Entry) => {
          const path = entry.fileName;
          if (
            entries.size >= 256 ||
            entry.generalPurposeBitFlag & 1 ||
            entry.uncompressedSize > 224 * MiB ||
            (size += entry.uncompressedSize) > 384 * MiB ||
            !(
              path.endsWith('/')
                ? /^(?:_rels|docProps|xl)\/[a-zA-Z0-9_.\/-]*$/
                : /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/[a-zA-Z]+\.xml|xl\/[a-zA-Z0-9_.\/-]+)$/
            ).test(path) ||
            path.split('/').includes('..') ||
            entries.has(path) ||
            /vbaProject|externalLinks|embeddings|activeX/i.test(path)
          )
            return fail();
          entries.set(path, entry);
          zip.readEntry();
        });
        zip.once('end', () => {
          if (done) return;
          done = true;
          resolve({ zip, entries });
        });
        zip.readEntry();
      },
    );
  });
}

function attr(tag: SaxesTagNS, name: string): string | undefined {
  return tag.attributes[name]?.value;
}
function officeId(tag: SaxesTagNS): string | undefined {
  return Object.values(tag.attributes).find(
    (a) => a.uri === OFFICE && a.local === 'id',
  )?.value;
}
function relationTarget(path: string | undefined): string {
  if (
    !path ||
    !/^\/?[a-zA-Z0-9_./-]+$/.test(path) ||
    path.split('/').includes('..')
  )
    throw invalid();
  const normalized = posix.normalize(
    path.startsWith('/') ? path.slice(1) : `xl/${path}`,
  );
  if (!normalized.startsWith('xl/')) throw invalid();
  return normalized;
}

async function scanXml(
  zip: ZipFile,
  entry: Entry | undefined,
  callbacks: {
    open(tag: SaxesTagNS, depth: number): void;
    close?(tag: SaxesTagNS, depth: number): void;
    text?(value: string): void;
  },
) {
  if (!entry) throw invalid();
  const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
    zip.openReadStream(entry, (error, value) =>
      error || !value ? reject(invalid()) : resolve(value),
    );
  });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0;
  parser.on('error', () => {
    throw invalid();
  });
  parser.on('doctype', () => {
    throw invalid();
  });
  parser.on('opentag', (tag) => {
    if (++depth > 48) throw invalid();
    callbacks.open(tag, depth);
  });
  parser.on('closetag', (tag) => {
    callbacks.close?.(tag, depth);
    depth--;
  });
  parser.on('text', (value) => callbacks.text?.(value));
  parser.on('cdata', (value) => callbacks.text?.(value));
  try {
    for await (const chunk of stream) {
      let decoded: string;
      try {
        decoded = decoder.decode(chunk as Buffer, { stream: true });
      } catch {
        throw invalid();
      }
      parser.write(decoded);
    }
    let remaining: string;
    try {
      remaining = decoder.decode();
    } catch {
      throw invalid();
    }
    parser.write(remaining).close();
  } catch (error) {
    (stream as import('node:stream').Readable).destroy();
    throw error;
  }
}

async function stringsIn(
  zip: ZipFile,
  entry: Entry | undefined,
): Promise<string[]> {
  if (!entry) return [];
  const strings: string[] = [];
  let item = 0,
    rich = 0,
    text = 0,
    value = '';
  await scanXml(zip, entry, {
    open(tag, depth) {
      if (tag.uri !== SHEET) return;
      if (tag.local === 'si' && depth === 2) {
        item = depth;
        value = '';
      } else if (item && tag.local === 'r' && depth === item + 1) rich = depth;
      else if (
        item &&
        tag.local === 't' &&
        (depth === item + 1 || (rich && depth === rich + 1))
      )
        text = depth;
    },
    close(_tag, depth) {
      if (text === depth) text = 0;
      if (rich === depth) rich = 0;
      if (item === depth) {
        if (strings.length >= 300_000) throw invalid();
        strings.push(value);
        item = 0;
      }
    },
    text(part) {
      if (text && (value += part).length > MAX_CELL) throw invalid();
    },
  });
  return strings;
}

type NumericStyle = 'number' | 'date' | 'unsupported';
const builtinDate = (id: number) =>
  (id >= 14 && id <= 22) ||
  (id >= 27 && id <= 36) ||
  (id >= 45 && id <= 47) ||
  (id >= 50 && id <= 58) ||
  (id >= 71 && id <= 81);
function styleIndex(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,5}$/.test(value)) throw invalid();
  return Number(value);
}
// An unknown reference is present, so it must not fall through to a lower-priority style.
const unknownStyle = -1;
function styleReference(value: string | undefined) {
  if (value === undefined) return undefined;
  if (!/^\d{1,10}$/.test(value)) return unknownStyle;
  const index = Number(value);
  return index < 65536 ? index : unknownStyle;
}
async function numericStylesIn(
  zip: ZipFile,
  entry: Entry | undefined,
): Promise<NumericStyle[]> {
  if (!entry) return [];
  const custom = new Map<number, string>();
  const base: (number | undefined)[] = [];
  const cell: { numFmtId?: number; parent?: number; inherit: boolean }[] = [];
  let section = '';
  await scanXml(zip, entry, {
    open(tag, depth) {
      if (tag.uri !== SHEET) return;
      if (depth === 2) {
        section = tag.local;
        return;
      }
      if (depth !== 3) return;
      if (section === 'numFmts' && tag.local === 'numFmt') {
        const id = styleIndex(attr(tag, 'numFmtId')),
          code = attr(tag, 'formatCode');
        if (
          id === undefined ||
          code === undefined ||
          code.length > 4096 ||
          custom.has(id) ||
          custom.size >= 65536
        )
          throw invalid();
        custom.set(id, code);
      } else if (tag.local === 'xf') {
        const numFmtId = styleIndex(attr(tag, 'numFmtId'));
        if (section === 'cellStyleXfs') {
          if (base.length >= 65536) throw invalid();
          base.push(numFmtId);
        } else if (section === 'cellXfs') {
          if (cell.length >= 65536) throw invalid();
          const apply = attr(tag, 'applyNumberFormat');
          if (
            apply !== undefined &&
            !['0', '1', 'false', 'true'].includes(apply)
          )
            throw invalid();
          cell.push({
            numFmtId,
            parent: styleIndex(attr(tag, 'xfId')),
            inherit: apply === '0' || apply === 'false',
          });
        }
      }
    },
    close(_tag, depth) {
      if (depth === 2) section = '';
    },
  });
  return cell.map(({ numFmtId, parent, inherit }) => {
    const fromParent = parent === undefined ? undefined : base[parent];
    const id =
      (inherit ? (fromParent ?? numFmtId) : (numFmtId ?? fromParent)) ?? 0;
    const code = custom.get(id);
    // SSF interprets format tokens such as [h], while skipping quoted text and exponents.
    // It never receives or formats the worksheet's numeric value.
    if (builtinDate(id) || (code !== undefined && SSF.is_date(code)))
      return 'date';
    return id >= 164 && code === undefined ? 'unsupported' : 'number';
  });
}

function explicitCellColumn(reference: string, row: number): number {
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(reference);
  if (!match || Number(match[2]) !== row) throw invalid();
  let index = 0;
  for (const letter of match[1]!)
    index = index * 26 + letter.charCodeAt(0) - 64;
  return index;
}

/**
 * Reads only the signed-off sheet: `consolidated` when present, otherwise the only sheet of the book
 * (the approved 2026-12-01 book has one sheet, FC-10). Numeric OOXML lexical values never pass through a JS Number.
 * The header row sees columns A–Z; the contract it returns limits every later row.
 */
export async function eachConsolidatedRow(
  bytes: Buffer,
  onRow: (row: number, cells: ForecastXmlRow) => ForecastRowContract | void,
  onSheet?: (name: string) => void,
): Promise<{ sheet: string }> {
  const { zip, entries } = await openArchive(bytes);
  try {
    const sheets: { name: string | undefined; id: string | undefined }[] = [];
    await scanXml(zip, entries.get('xl/workbook.xml'), {
      open(tag, depth) {
        if (depth === 3 && tag.uri === SHEET && tag.local === 'sheet') {
          if (sheets.length >= 256) throw invalid();
          sheets.push({ name: attr(tag, 'name'), id: officeId(tag) });
        }
      },
    });
    const named = sheets.filter((s) => s.name === 'consolidated');
    if (named.length > 1) throw invalid();
    const chosen = named[0] ?? (sheets.length === 1 ? sheets[0] : undefined);
    const sheetId = chosen?.id;
    const sheetName = chosen?.name?.trim();
    if (!sheetId || !sheetName || Array.from(sheetName).length > 31) throw invalid();
    onSheet?.(sheetName);
    let sheetPath: string | undefined;
    let stringsPath: string | undefined;
    let stylesPath: string | undefined;
    await scanXml(zip, entries.get('xl/_rels/workbook.xml.rels'), {
      open(tag, depth) {
        if (depth !== 2 || tag.uri !== PACKAGE || tag.local !== 'Relationship')
          return;
        const type = attr(tag, 'Type');
        if (attr(tag, 'Id') === sheetId) {
          if (
            sheetPath ||
            type !== `${OFFICE}/worksheet` ||
            attr(tag, 'TargetMode') === 'External'
          )
            throw invalid();
          sheetPath = relationTarget(attr(tag, 'Target'));
        }
        if (type === `${OFFICE}/sharedStrings`) {
          if (stringsPath || attr(tag, 'TargetMode') === 'External')
            throw invalid();
          stringsPath = relationTarget(attr(tag, 'Target'));
        } else if (type === `${OFFICE}/styles`) {
          if (stylesPath || attr(tag, 'TargetMode') === 'External')
            throw invalid();
          stylesPath = relationTarget(attr(tag, 'Target'));
        }
      },
    });
    if (
      !sheetPath ||
      (stringsPath && !entries.has(stringsPath)) ||
      (stylesPath && !entries.has(stylesPath))
    )
      throw invalid();
    const strings = await stringsIn(
      zip,
      stringsPath ? entries.get(stringsPath) : undefined,
    );
    const styles = await numericStylesIn(
      zip,
      stylesPath ? entries.get(stylesPath) : undefined,
    );
    let numericStyle: NumericStyle = 'number';
    const columnStyles = new Map<number, number>();
    let numericColumn = 'J';
    let rowStyle: number | undefined;
    let cols = 0;
    let sawData = false;
    let data = 0,
      rowDepth = 0,
      row = 0,
      physicalColumn = 0,
      count = 0,
      cellDepth = 0;
    let cells = new Map<string, ForecastXmlCell>();
    let column = '',
      type = '',
      formula = false;
    let contracted: ReadonlySet<string> | undefined;
    let lexical: string | null = null,
      inline = '',
      valueDepth = 0,
      inlineDepth = 0,
      richDepth = 0,
      textDepth = 0;
    await scanXml(zip, entries.get(sheetPath), {
      open(tag, depth) {
        if (tag.uri !== SHEET) return;
        if (tag.local === 'cols' && depth === 2) {
          // Worksheet column defaults precede sheetData in OOXML.
          if (sawData) throw invalid();
          cols = depth;
          return;
        }
        if (cols && tag.local === 'col' && depth === cols + 1) {
          const style = styleReference(attr(tag, 'style'));
          if (style === undefined) return;
          const min = styleIndex(attr(tag, 'min'));
          const max = styleIndex(attr(tag, 'max'));
          if (
            min === undefined ||
            max === undefined ||
            min < 1 ||
            max < min ||
            max > MAX_COLUMN
          )
            throw invalid();
          // The quantity column is the only numeric input. Intersecting, contradictory defaults are unresolved.
          for (let index = min; index <= Math.min(max, sourceColumns.length); index++) {
            const prior = columnStyles.get(index);
            columnStyles.set(index, prior === undefined || prior === style ? style : unknownStyle);
          }
          return;
        }
        if (tag.local === 'sheetData' && depth === 2) {
          if (sawData) throw invalid();
          sawData = true;
          data = depth;
          return;
        }
        if (data && tag.local === 'row' && depth === data + 1) {
          const raw = attr(tag, 'r');
          if (raw !== undefined && !/^\d{1,10}$/.test(raw)) throw invalid();
          const next = raw === undefined ? row + 1 : Number(raw);
          if (next <= row || next > MAX_ROW || ++count > 250_000)
            throw invalid();
          row = next;
          physicalColumn = 0;
          rowDepth = depth;
          const custom = attr(tag, 'customFormat');
          rowStyle =
            custom === '1' || custom === 'true'
              ? (styleReference(attr(tag, 's')) ?? 0)
              : custom === undefined || custom === '0' || custom === 'false'
                ? undefined
                : unknownStyle;
          cells = new Map();
          return;
        }
        if (rowDepth && tag.local === 'c' && depth === rowDepth + 1) {
          const reference = attr(tag, 'r');
          const next =
            reference === undefined
              ? physicalColumn + 1
              : explicitCellColumn(reference, row);
          if (next <= physicalColumn || next > MAX_COLUMN) throw invalid();
          physicalColumn = next;
          // Even filtered cells occupy a position. After the header, only the columns its contract
          // names contribute: the legacy A:J contract never names E (FPAL) or unrelated columns.
          const selected = sourceColumns[next - 1];
          if (!selected || (row !== 1 && (!contracted || !contracted.has(selected))))
            return;
          column = selected;
          cellDepth = depth;
          type = attr(tag, 't') ?? 'n';
          if (type === 'n') {
            // The explicit General style (0) overrides inherited styles like any other cell style.
            const index =
              styleReference(attr(tag, 's')) ??
              (column === numericColumn
                ? (rowStyle ?? columnStyles.get(sourceColumns.indexOf(numericColumn) + 1))
                : undefined) ??
              0;
            numericStyle =
              styles[index] ??
              (index === 0 && !styles.length ? 'number' : 'unsupported');
          }
          lexical = null;
          inline = '';
          formula = false;
          return;
        }
        if (!cellDepth) return;
        if (tag.local === 'f' && depth === cellDepth + 1) formula = true;
        if (tag.local === 'v' && depth === cellDepth + 1) {
          if (lexical !== null) throw invalid();
          lexical = '';
          valueDepth = depth;
        }
        if (
          tag.local === 'is' &&
          depth === cellDepth + 1 &&
          type === 'inlineStr'
        )
          inlineDepth = depth;
        if (inlineDepth && tag.local === 'r' && depth === inlineDepth + 1)
          richDepth = depth;
        if (
          inlineDepth &&
          tag.local === 't' &&
          (depth === inlineDepth + 1 || (richDepth && depth === richDepth + 1))
        )
          textDepth = depth;
      },
      close(_tag, depth) {
        if (valueDepth === depth) valueDepth = 0;
        if (textDepth === depth) textDepth = 0;
        if (richDepth === depth) richDepth = 0;
        if (inlineDepth === depth) inlineDepth = 0;
        if (cellDepth === depth) {
          let cell: ForecastXmlCell;
          if (formula) cell = { kind: 'unsupported', value: null };
          else if (type === 's') {
            if (
              !lexical ||
              !/^\d+$/.test(lexical) ||
              Number(lexical) >= strings.length
            )
              throw invalid();
            cell = { kind: 'text', value: strings[Number(lexical)]! };
          } else if (type === 'inlineStr' || type === 'str')
            cell = {
              kind: 'text',
              value: type === 'inlineStr' ? inline : lexical,
            };
          else if (type === 'n')
            cell = {
              kind: lexical === null ? 'number' : numericStyle,
              value: lexical,
            };
          else if (type === 'd') cell = { kind: 'date', value: lexical };
          else if (type === 'e') cell = { kind: 'error', value: lexical };
          else cell = { kind: 'unsupported', value: null };
          cells.set(column, cell);
          cellDepth = 0;
        }
        if (rowDepth === depth) {
          rowDepth = 0;
          const selected = onRow(row, cells);
          if (row === 1 && selected) {
            contracted = selected.columns;
            numericColumn = selected.numeric;
          }
        }
        if (data === depth) data = 0;
        if (cols === depth) cols = 0;
      },
      text(part) {
        if (valueDepth && (lexical = (lexical ?? '') + part).length > MAX_CELL)
          throw invalid();
        if (textDepth && (inline += part).length > MAX_CELL) throw invalid();
      },
    });
    return { sheet: sheetName };
  } finally {
    zip.close();
  }
}
