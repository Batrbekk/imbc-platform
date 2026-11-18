import ExcelJS from 'exceljs';
export const CATALOG_EXPORT_COLUMNS = [
 'bin','company_name_en','company_legal_name','production_region','production_city','legal_address','production_address','website','company_contact_email','company_phone',
 'focal_point_name','focal_point_position','focal_point_email','focal_point_phone','oked_codes','commodity_group','commodity_type','product_name_en','product_name_ru','tn_ved_code',
 'kpved_codes','production_capacity','workshop_count','utilisation_percent','total_headcount','certificates','site_surveyed','last_site_visit_on','profile_tier','product_tier_3',
 'unified_register_registered','works_with_major_count','verified_at','due_diligence_checked_on','pending_changes',
] as const;
export type CatalogExportCell=string|number|boolean|Date|null;
export type CatalogExportRow=CatalogExportCell[];
/** Excel treats ASCII hyphen as formula syntax too. Preserve source values as literal text. */
export function literalSpreadsheetText(value:string):string{return /^[\s\u0000-\u001f]*[=+\-−@]/u.test(value)?`'${value}`:value;}
const iso=(v:Date,column:number)=>column===27||column===33?v.toISOString().slice(0,10):v.toISOString();
export function catalogCsv(rows:CatalogExportRow[]):Buffer{
 const cell=(v:CatalogExportCell,column:number)=>`"${(v===null?'':v instanceof Date?iso(v,column):typeof v==='string'?literalSpreadsheetText(v):String(v)).replaceAll('"','""')}"`;
 return Buffer.from('\uFEFF'+[CATALOG_EXPORT_COLUMNS.map(cell).join(';'),...rows.map(r=>r.map(cell).join(';'))].join('\r\n')+'\r\n','utf8');
}
export async function catalogXlsx(rows:CatalogExportRow[],metadata:{snapshotTime:string;filters:unknown}):Promise<Buffer>{
 const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('Manufacturers');
 sheet.addRow([...CATALOG_EXPORT_COLUMNS]);
 for(const values of rows){const row=sheet.addRow(values.map(v=>typeof v==='string'?literalSpreadsheetText(v):v));
   row.eachCell(cell=>{if(cell.value instanceof Date)cell.numFmt=cell.address.replace(/[0-9]+$/,'')==='AG'?'yyyy-mm-dd hh:mm:ss':'yyyy-mm-dd';else if(typeof cell.value==='string')cell.numFmt='@';});}
 sheet.getRow(1).font={bold:true};sheet.views=[{state:'frozen',ySplit:1}];
 const meta=workbook.addWorksheet('Metadata');meta.addRows([['contract_version','2'],['snapshot_time',metadata.snapshotTime],['row_count',rows.length],['filters',JSON.stringify(metadata.filters)]]);
 return Buffer.from(await workbook.xlsx.writeBuffer());
}
