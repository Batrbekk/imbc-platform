import { Writable } from 'node:stream';
import { setImmediate as letZipDrain } from 'node:timers/promises';
import ExcelJS from 'exceljs';
import type { Locale } from '@imbc/contracts';
import { exportBoolean, exportColumnLabel, exportTierLabel } from './catalog-export-labels.js';
export const CATALOG_EXPORT_COLUMNS = [
 'bin','company_name_en','company_legal_name','legal_form','production_region','production_city','legal_address','production_address','website','company_contact_email','company_phone',
 'focal_point_name','focal_point_position','focal_point_email','focal_point_phone','oked_codes','commodity_group','commodity_type','product_name_en','product_name_ru','tn_ved_code',
 'kpved_codes','production_capacity','workshop_count','utilisation_percent','total_headcount','certificates','site_surveyed','last_site_visit_on','profile_tier','product_tier_3',
 'unified_register_registered','works_with_major_count','verified_at','due_diligence_checked_on','pending_changes',
] as const;
export type CatalogExportCell=string|number|boolean|Date|null;
export type CatalogExportRow=CatalogExportCell[];
/** Excel treats ASCII hyphen as formula syntax too. Preserve source values as literal text. */
export function literalSpreadsheetText(value:string):string{return /^[\s\u0000-\u001f]*[=+\-−@]/u.test(value)?`'${value}`:value;}
// Delta v1.4 added `legal_form` after the legal name: date columns are found by name, not by a fixed position.
const DATE_ONLY=new Set<number>([CATALOG_EXPORT_COLUMNS.indexOf('last_site_visit_on'),CATALOG_EXPORT_COLUMNS.indexOf('due_diligence_checked_on')]);
const DATE_TIME_COLUMN=CATALOG_EXPORT_COLUMNS.indexOf('verified_at')+1;
const iso=(v:Date,column:number)=>DATE_ONLY.has(column)?v.toISOString().slice(0,10):v.toISOString();
const headers = (lang?: Locale) => CATALOG_EXPORT_COLUMNS.map(key => lang ? exportColumnLabel(key, lang) : key);
function displayRow(row: CatalogExportRow, lang?: Locale) {
 return lang ? row.map((v, i) => typeof v === 'boolean' ? exportBoolean(v, lang) :
   CATALOG_EXPORT_COLUMNS[i] === 'profile_tier' && typeof v === 'string' ? exportTierLabel(v, lang) : v) : row;
}
export function catalogCsv(rows:CatalogExportRow[],lang?:Locale):Buffer{
 const cell=(v:CatalogExportCell,column:number)=>`"${(v===null?'':v instanceof Date?iso(v,column):typeof v==='string'?literalSpreadsheetText(v):String(v)).replaceAll('"','""')}"`;
 return Buffer.from('\uFEFF'+[headers(lang).map(cell).join(';'),...rows.map(r=>displayRow(r,lang).map(cell).join(';'))].join('\r\n')+'\r\n','utf8');
}
type ExportMetadata = {snapshotTime:string;filters:unknown};
const spreadsheetValues = (row: CatalogExportRow) => row.map(v => typeof v === 'string' ? literalSpreadsheetText(v) : v);
const styleCatalogRow = (row: ExcelJS.Row) => row.eachCell(cell => {
  if (cell.value instanceof Date) cell.numFmt=Number(cell.col)===DATE_TIME_COLUMN?'yyyy-mm-dd hh:mm:ss':'yyyy-mm-dd';
  else if (typeof cell.value === 'string') cell.numFmt='@';
});
const metadataRows = (count: number, metadata: ExportMetadata) => [
  ['contract_version','2'], ['snapshot_time',metadata.snapshotTime], ['row_count',count],
  ['filters',JSON.stringify(metadata.filters)],
];
export async function catalogXlsx(rows:CatalogExportRow[],metadata:ExportMetadata,lang?:Locale):Promise<Buffer>{
 const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('Manufacturers');
 sheet.addRow(headers(lang));
 for(const values of rows)styleCatalogRow(sheet.addRow(spreadsheetValues(displayRow(values,lang))));
 sheet.getRow(1).font={bold:true};sheet.views=[{state:'frozen',ySplit:1}];
 const meta=workbook.addWorksheet('Metadata');meta.addRows(metadataRows(rows.length,metadata));
 return Buffer.from(await workbook.xlsx.writeBuffer());
}

export class CatalogWorkbookSizeLimit extends Error {
  constructor() { super('Scheduled workbook exceeds the registration size limit'); }
}

/** Only registered-size compressed bytes stay in memory; oversized output is consumed and discarded. */
class LimitedWorkbookSink extends Writable {
  private chunks: Buffer[] = [];
  private byteSize = 0;
  private exceeded = false;
  private readonly maxBytes: number;
  constructor(maxBytes: number) { super(); this.maxBytes = maxBytes; }
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    if (!this.exceeded) {
      this.byteSize += chunk.length;
      if (this.byteSize > this.maxBytes) { this.exceeded = true; this.chunks = []; }
      else this.chunks.push(chunk);
    }
    // Finish the ZIP normally so there is no dangling writer or unhandled error on an early cap.
    done();
  }
  bytes(): Buffer {
    if (this.exceeded) throw new CatalogWorkbookSizeLimit();
    const output = Buffer.concat(this.chunks, this.byteSize);
    this.chunks = [];
    return output;
  }
}

/** Scheduled export rows are already fenced by the SQL row/fact budget. Commit each worksheet row
 * immediately and keep shared strings disabled so ExcelJS never retains a workbook-sized cell graph. */
export async function catalogXlsxBounded(rows: CatalogExportRow[], metadata: ExportMetadata, maxBytes: number): Promise<Buffer> {
  const sink = new LimitedWorkbookSink(maxBytes);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: sink, useStyles: true, useSharedStrings: false });
  const sheet = workbook.addWorksheet('Manufacturers', { views: [{ state: 'frozen', ySplit: 1 }] });
  const header = sheet.addRow([...CATALOG_EXPORT_COLUMNS]);
  header.font = { bold: true };
  header.commit();
  for (const [index, values] of rows.entries()) {
    const row = sheet.addRow(spreadsheetValues(values));
    styleCatalogRow(row);
    row.commit();
    // Unblock the in-process ZIP stream during large synchronous row runs.
    if ((index + 1) % 128 === 0) await letZipDrain();
  }
  sheet.commit();
  const meta = workbook.addWorksheet('Metadata');
  for (const values of metadataRows(rows.length, metadata)) meta.addRow(values).commit();
  meta.commit();
  await workbook.commit();
  return sink.bytes();
}
