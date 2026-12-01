import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  CATALOG_EXPORT_COLUMNS, CatalogWorkbookSizeLimit, catalogXlsx, catalogXlsxBounded, type CatalogExportRow,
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
