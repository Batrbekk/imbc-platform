/**
 * Переходные ключи ОКЭД → КПВЭД → ТНВЭД (решение IMBC 01.12.2026, FC-05): русские названия кодов КПВЭД и ТНВЭД
 * для русского интерфейса прогноза. Тем же механизмом справочников, что `migrate` (reference-data.ts):
 * недостающие значения добавляются, у существующих — только недостающий русский перевод; названия, которые
 * ведёт администратор, и удалённые им коды не трогаются (ADM-08, DATA-04).
 *
 * Книга под NDA: в репозиторий не кладётся, в журнал попадают только числа. Запуск — owner-соединением,
 * как `migrate`: `node dist/database/forecast-keys.js /путь/к/книге.xlsx`.
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ReferenceFile } from '@imbc/contracts';
import * as XLSX from '@e965/xlsx';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { loadReferenceFile, referenceLoadSummary } from './reference-data.js';
import * as schema from './schema/index.js';

export const FORECAST_KEYS_SHEET = 'окэд-кпвэд-тнвэд';
const SOURCE = 'Переходные ключи ОКЭД–КПВЭД–ТНВЭД ЕАЭС, IMBC 01.12.2026';
const NAME_MAX = 500;

export class ForecastKeysError extends Error {
  constructor(rule: string) {
    super(`Переходные ключи: ${rule}`);
    this.name = 'ForecastKeysError';
  }
}

export type ForecastKeysSummary = {
  rows: number;
  kpved: number;
  tnVed: number;
  /** Rows whose code is not a KPVED/TN VED code of the classifier's shape. */
  skippedKpved: number;
  skippedTnVed: number;
  /** A code repeated with another name: the first name is kept. */
  conflictingNames: number;
  /** Names longer than the dictionary limit, shortened. */
  shortenedNames: number;
};

const clean = (value: unknown) => (value === null || value === undefined ? '' : String(value).replace(/\s+/gu, ' ').trim());
const labelIs = (value: unknown, expected: string) => clean(value).toLocaleLowerCase('ru') === expected.toLocaleLowerCase('ru');

/** 251123 or the number 51123 (lost leading zero) → 25.11.23, the form of the KPVED dictionary and the book. */
export function kpvedCode(value: unknown): string | null {
  const digits = typeof value === 'number' ? String(Math.trunc(value)).padStart(6, '0') : clean(value).replace(/[.\s]/g, '');
  return /^[0-9]{6}$/.test(digits) ? `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4, 6)}` : null;
}
export function tnVedCode(value: unknown): string | null {
  const digits = typeof value === 'number' ? String(Math.trunc(value)).padStart(10, '0') : clean(value).replace(/\s/g, '');
  return /^[0-9]{10}$/.test(digits) ? digits : null;
}

/** Reads the transition-key workbook into two reference files: KPVED and TN VED, Russian names only. */
export function forecastKeysReferenceFiles(bytes: Buffer): { files: [ReferenceFile, ReferenceFile]; summary: ForecastKeysSummary } {
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(bytes, { type: 'buffer', dense: true, cellFormula: false, cellHTML: false, cellStyles: false });
  } catch {
    throw new ForecastKeysError('книга не читается');
  }
  const sheet = book.Sheets[FORECAST_KEYS_SHEET];
  if (!sheet) throw new ForecastKeysError(`нет листа «${FORECAST_KEYS_SHEET}»`);
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: false });
  // Row 0 is the file title, row 1 the column labels.
  const labels = rows[1] ?? [];
  const column = (...expected: string[]) => {
    const index = labels.findIndex((value) => expected.some((label) => labelIs(value, label)));
    if (index < 0) throw new ForecastKeysError(`нет столбца «${expected[0]}»`);
    return index;
  };
  const kp = column('КПВЭД'), kpName = column('Наименование КПВЭД');
  const tn = column('ТНВЭД ЕАЭС', 'ТНВЭД'), tnName = column('Наименование ТНВЭД ЕАЭС', 'Наименование ТНВЭД');
  const kpved = new Map<string, string>(), tnVed = new Map<string, string>();
  const summary: ForecastKeysSummary = {
    rows: 0, kpved: 0, tnVed: 0, skippedKpved: 0, skippedTnVed: 0, conflictingNames: 0, shortenedNames: 0,
  };
  const name = (value: unknown) => {
    const text = clean(value);
    if (Array.from(text).length <= NAME_MAX) return text;
    summary.shortenedNames++;
    return Array.from(text).slice(0, NAME_MAX - 1).join('').trimEnd() + '…';
  };
  const keep = (target: Map<string, string>, code: string | null, label: unknown) => {
    if (!code) return false;
    const text = name(label);
    if (!text) return true;
    const prior = target.get(code);
    if (prior === undefined) target.set(code, text);
    else if (prior !== text) summary.conflictingNames++;
    return true;
  };
  for (const row of rows.slice(2)) {
    if (!row.some((value) => clean(value))) continue;
    summary.rows++;
    if (!keep(kpved, kpvedCode(row[kp]), row[kpName])) summary.skippedKpved++;
    if (!keep(tnVed, tnVedCode(row[tn]), row[tnName])) summary.skippedTnVed++;
  }
  summary.kpved = kpved.size;
  summary.tnVed = tnVed.size;
  if (!kpved.size || !tnVed.size) throw new ForecastKeysError('нет ни одного кода КПВЭД или ТНВЭД');
  const file = (dictionary: 'kpved' | 'tn_ved', values: Map<string, string>): ReferenceFile => ({
    dictionary, status: 'imbc', source: SOURCE,
    entries: [...values].map(([code, ru]) => ({ code, parent: null, names: { ru }, customNameAllowed: false, sortOrder: 0 })),
  });
  return { files: [file('kpved', kpved), file('tn_ved', tnVed)], summary };
}

async function main(path: string | undefined) {
  if (!path) throw new Error('Usage: forecast-keys <transition-keys.xlsx>');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL не задан');
  const { files, summary } = forecastKeysReferenceFiles(await readFile(path));
  console.log(
    `Переходные ключи: строк ${summary.rows}, КПВЭД ${summary.kpved}, ТНВЭД ${summary.tnVed}, ` +
      `пропущено кодов КПВЭД ${summary.skippedKpved}, ТНВЭД ${summary.skippedTnVed}, ` +
      `повторов с другим названием ${summary.conflictingNames}, сокращено названий ${summary.shortenedNames}`,
  );
  const pool = new pg.Pool({ connectionString: url, max: 1, application_name: 'imbc-forecast-keys' });
  try {
    const db = drizzle(pool, { schema, casing: 'snake_case' });
    for (const file of files)
      console.log(`Справочники: ${referenceLoadSummary(await loadReferenceFile(db, file, 'release', basename(path)))}`);
  } finally {
    await pool.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main(process.argv[2]).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Переходные ключи не загружены');
    process.exitCode = 1;
  });
