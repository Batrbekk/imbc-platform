import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  CATALOG_EXPORT_COLUMNS, CatalogWorkbookSizeLimit, catalogXlsx, catalogXlsxBounded, type CatalogExportRow,
} from '../src/modules/catalog/catalog-export.js';

const date = new Date('2026-11-18T08:07:06.000Z');
const meta = { snapshotTime: date.toISOString(), filters: { q: 'құбыр | труба', group: ['A'] } };
const sample: CatalogExportRow = Array(CATALOG_EXPORT_COLUMNS.length).fill(null);
sample[0] = '000123456789';
sample[1] = 'Металл & құбыр';
sample[17] = '\n=2+2';
sample[19] = '0023456789';
sample[22] = 17;
sample[26] = false;
sample[27] = date;
sample[32] = date;
sample[33] = date;
sample[34] = true;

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
    expect(cells(current, 35)).toEqual(cells(plain.getWorksheet('Manufacturers')!, 35));
    expect(cells(scheduled.getWorksheet('Metadata')!, 2)).toEqual(cells(plain.getWorksheet('Metadata')!, 2));
    expect(current.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    expect(current.getCell('A2').value).toBe('000123456789');
    expect(current.getCell('R2').value).toBe("'\n=2+2");
    expect(current.getCell('AB2').numFmt).toBe('yyyy-mm-dd');
    expect(current.getCell('AG2').numFmt).toBe('yyyy-mm-dd hh:mm:ss');
  });

  it('keeps a valid header-only export and refuses a compressed workbook above its byte limit', async () => {
    const noRows = await catalogXlsxBounded([], meta, 25 * 1024 * 1024).then(opened);
    expect(noRows.getWorksheet('Manufacturers')!.actualRowCount).toBe(1);
    expect(noRows.getWorksheet('Metadata')!.getCell('B3').value).toBe(0);
    await expect(catalogXlsxBounded([sample], meta, 32)).rejects.toBeInstanceOf(CatalogWorkbookSizeLimit);
  });
});
