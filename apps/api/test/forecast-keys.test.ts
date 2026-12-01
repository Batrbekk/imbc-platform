import ExcelJS from 'exceljs';
import { referenceFileSchema } from '@imbc/contracts';
import { describe, expect, it } from 'vitest';
import { forecastKeysReferenceFiles, kpvedCode, tnVedCode } from '../src/database/forecast-keys.js';

// Решение IMBC 01.12.2026 (FC-05): русские названия кодов КПВЭД и ТНВЭД из переходных ключей. Synthetic rows only.
async function keys(rows: unknown[][], sheet = 'окэд-кпвэд-тнвэд') {
  const book = new ExcelJS.Workbook();
  const target = book.addWorksheet(sheet);
  target.addRow(['Синтетические переходные ключи']);
  target.addRow(['ОКЭД', 'Наименование ОКЭД', 'КПВЭД', 'Наименование КПВЭД', 'ТНВЭД ЕАЭС', 'Наименование ТНВЭД ЕАЭС']);
  for (const row of rows) target.addRow(row as ExcelJS.CellValue[]);
  return Buffer.from(await book.xlsx.writeBuffer());
}

describe('forecast transition keys', () => {
  it('normalizes classifier codes', () => {
    expect(kpvedCode('251123')).toBe('25.11.23');
    expect(kpvedCode(11011)).toBe('01.10.11');
    expect(kpvedCode('25.11.23')).toBe('25.11.23');
    expect(kpvedCode('2511')).toBeNull();
    expect(tnVedCode('8481805190')).toBe('8481805190');
    expect(tnVedCode(101210000)).toBe('0101210000');
    expect(tnVedCode('8481 80 519 0')).toBe('8481805190');
    expect(tnVedCode('N/A')).toBeNull();
  });
  it('reads KPVED and TN VED with Russian names into release reference files', async () => {
    const bytes = await keys([
      ['2511', 'Синтетика ОКЭД', '251123', 'Конструкции синтетические', '7308909809', 'Конструкции прочие синтетические'],
      ['2511', 'Синтетика ОКЭД', '251123', 'Другое название того же кода', '7308909808', 'Ещё конструкции'],
      ['2814', 'Синтетика ОКЭД', 281413, 'Краны синтетические', '8481805190', 'Я'.repeat(600)],
      ['', '', 'n/a', '', '', ''],
      ['2814', 'Синтетика ОКЭД', '28141', 'Короткий код', '848180', 'Неполный код'],
    ]);
    const { files, summary } = forecastKeysReferenceFiles(bytes);
    expect(summary).toEqual({ rows: 5, kpved: 2, tnVed: 3, skippedKpved: 2, skippedTnVed: 2, conflictingNames: 1, shortenedNames: 1 });
    const [kpved, tnVed] = files;
    expect(kpved.entries.map((e) => [e.code, e.names])).toEqual([
      ['25.11.23', { ru: 'Конструкции синтетические' }], ['28.14.13', { ru: 'Краны синтетические' }],
    ]);
    expect(tnVed.entries.map((e) => e.code)).toEqual(['7308909809', '7308909808', '8481805190']);
    expect(Array.from(tnVed.entries[2]!.names.ru!)).toHaveLength(500);
    for (const file of files) {
      expect(referenceFileSchema.safeParse(file).success).toBe(true);
      expect(file.status).toBe('imbc');
    }
  });
  it('refuses another sheet or missing columns without printing values', async () => {
    await expect(async () => forecastKeysReferenceFiles(await keys([], 'Лист1'))).rejects.toThrow('нет листа');
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('окэд-кпвэд-тнвэд');
    sheet.addRow(['title']);
    sheet.addRow(['ОКЭД', 'КПВЭД']);
    await expect(async () => forecastKeysReferenceFiles(Buffer.from(await book.xlsx.writeBuffer()))).rejects.toThrow('нет столбца');
  });
});
