import ExcelJS from 'exceljs';
import { exportCompanyNames } from '../src/modules/catalog/catalog-export-facts.js';
import { describe, expect, it } from 'vitest';
import {
  CATALOG_EXPORT_COLUMNS, CatalogWorkbookSizeLimit, catalogCsv, catalogXlsx, catalogXlsxBounded, type CatalogExportRow,
} from '../src/modules/catalog/catalog-export.js';

const date = new Date('2026-11-18T08:07:06.000Z');
const meta = { snapshotTime: date.toISOString(), filters: { q: 'құбыр | труба', group: ['A'] } };
const sample: CatalogExportRow = Array(CATALOG_EXPORT_COLUMNS.length).fill(null);
const at = (column: (typeof CATALOG_EXPORT_COLUMNS)[number]) => CATALOG_EXPORT_COLUMNS.indexOf(column);
sample[at('bin')] = '000123456789';
sample[at('company_name_en')] = 'Металл & құбыр';
// Delta v1.4: the short legal form sits next to the legal name.
sample[at('legal_form')] = 'ТОО';
sample[at('product_name_en')] = '\n=2+2';
sample[at('tn_ved_code')] = '0023456789';
sample[at('workshop_count')] = 17;
sample[at('site_surveyed')] = false;
sample[at('last_site_visit_on')] = date;
sample[at('verified_at')] = date;
sample[at('due_diligence_checked_on')] = date;
sample[at('pending_changes')] = true;

async function opened(bytes: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  return workbook;
}

function cells(sheet: ExcelJS.Worksheet, columns: number) {
  return Array.from({ length: sheet.actualRowCount }, (_, r) => Array.from({ length: columns }, (_, c) => {
    const cell = sheet.getCell(r + 1, c + 1);
    return { value: cell.value, kind: cell.type, format: cell.numFmt, bold: cell.font?.bold === true };
  }));
}

describe('bounded scheduled catalog workbook', () => {
  it('preserves contract headers, literal numbers and formula text, date formats, and metadata', async () => {
    const [plain, scheduled] = await Promise.all([
      catalogXlsx([sample], meta).then(opened),
      catalogXlsxBounded([sample], meta, 25 * 1024 * 1024).then(opened),
    ]);
    expect(scheduled.worksheets.map(sheet => sheet.name)).toEqual(['Manufacturers', 'Metadata']);
    const current = scheduled.getWorksheet('Manufacturers')!;
    expect(CATALOG_EXPORT_COLUMNS).toHaveLength(36);
    expect(cells(current, 36)).toEqual(cells(plain.getWorksheet('Manufacturers')!, 36));
    expect(cells(scheduled.getWorksheet('Metadata')!, 2)).toEqual(cells(plain.getWorksheet('Metadata')!, 2));
    expect(current.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(current.getCell('A2').value).toBe('000123456789');
    expect(current.getCell('D1').value).toBe('legal_form');
    expect(current.getCell('D2').value).toBe('ТОО');
    expect(current.getCell('S2').value).toBe("'\n=2+2");
    expect(current.getCell('AC2').numFmt).toBe('yyyy-mm-dd');
    expect(current.getCell('AH2').numFmt).toBe('yyyy-mm-dd hh:mm:ss');
    expect(current.getCell('AI2').numFmt).toBe('yyyy-mm-dd');
  });

  it('keeps a valid header-only export and refuses a compressed workbook above its byte limit', async () => {
    const noRows = await catalogXlsxBounded([], meta, 25 * 1024 * 1024).then(opened);
    expect(noRows.getWorksheet('Manufacturers')!.actualRowCount).toBe(1);
    expect(noRows.getWorksheet('Metadata')!.getCell('B3').value).toBe(0);
    await expect(catalogXlsxBounded([sample], meta, 32)).rejects.toBeInstanceOf(CatalogWorkbookSizeLimit);
  });
});

describe('catalog download in the current language (QA-13/14)', () => {
  it.each([
    ['ru','БИН','Уровень компании','Тир 2','Нет'],
    ['kk','БСН','Компания деңгейі','2-тир','Жоқ'],
    ['en','BIN','Company tier','Tier 2','No'],
  ] as const)('renders a real XLSX and CSV in %s without dropping leading zeroes or a registered company name', async (lang,binHeader,tierHeader,tierValue,no) => {
    const row = [...sample];
    const [english,primary] = exportCompanyNames('000123456789','  ','000123456789','Registered source');
    row[at('company_name_en')]=english;row[at('company_legal_name')]=primary;row[at('profile_tier')]='tier_2';
    const csv=catalogCsv([row],lang).toString('utf8').replace(/^\uFEFF/,'').split('\r\n');
    const sheet=(await opened(await catalogXlsx([row],meta,lang))).getWorksheet('Manufacturers')!;
    for(const [name,label] of [['bin',binHeader],['profile_tier',tierHeader]] as const) {
      expect(csv[0]!.split(';')[at(name)]).toBe('"'+label+'"');
      expect(sheet.getCell(1,1+at(name)).value).toBe(label);
    }
    for(const [name,value] of [['bin','000123456789'],['company_legal_name','Registered source'],['profile_tier',tierValue],['site_surveyed',no]] as const) {
      expect(csv.slice(1).join('\n')).toContain('"'+value+'"');expect(sheet.getCell(2,1+at(name)).value).toBe(value);
    }
    expect(sheet.getCell('A2').type).toBe(ExcelJS.ValueType.String);expect(sheet.getCell('B2').value).toBeNull();
    expect(csv[0]).not.toContain('company_name_en');expect(csv[0]!.split(';')).toHaveLength(36);
    expect(exportCompanyNames('000123456789',null,'Source legal name','Registered source')).toEqual([null,'Source legal name']);
    expect(exportCompanyNames('000123456789','Source EN',null,'000123456789')).toEqual(['Source EN',null]);
    expect(exportCompanyNames('000123456789',null,' ','000123456789')).toEqual([null,null]);
  });
});
