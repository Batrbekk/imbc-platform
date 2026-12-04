import { describe, expect, it } from 'vitest';
import { imbcAssessmentBand } from '@imbc/contracts';
import { parseImportEnrichCommand, IMPORT_ENRICH_USAGE } from '../src/import-enrich-cli.js';
import {
  ASSESSMENT_MARKER,
  DEFAULT_ASSESSMENT_RULES,
  assessmentMarker,
  assessmentsFromRows,
  decideAssessment,
  markerPercent,
  parseAssessmentCell,
  parseVisitDates,
  type AssessmentSourceRow,
  type ExistingAssessment,
} from '../src/modules/initial-import/imbc-assessment-workbook.js';

// «Оценка IMBC» (просьба IMBC 03.12.2026, B12; решение команды 05.12.2026): чистая часть команды
// `import-enrich assessment` — разбор столбцов AA/X/Y книги аналитика, выбор значения на БИН и решение о записи.
// Только выдуманные БИН и значения.
const n = (value: string) => ({ type: 'n', value });
const s = (value: string) => ({ type: 's', value });
const row = (bin: string, assessment: string | null, dates: string | null = null, visit = 'Yes', rowId: string | null = null): AssessmentSourceRow => ({
  bin,
  rowId,
  assessment: assessment === null ? null : n(assessment),
  visit: s(visit),
  dates: dates === null ? null : s(dates),
});

describe('import-enrich assessment: ячейки книги', () => {
  it('доля 0–1 → проценты с одной десятой; пустое — не значение; нечисловое и вне шкалы считаются отдельно', () => {
    expect(parseAssessmentCell(n('0.85'), 'fraction')).toEqual({ kind: 'ok', percent: 85 });
    expect(parseAssessmentCell(n('0.57999999999999996'), 'fraction')).toEqual({ kind: 'ok', percent: 58 });
    expect(parseAssessmentCell(n('0.8333333333'), 'fraction')).toEqual({ kind: 'ok', percent: 83.3 });
    expect(parseAssessmentCell(n('1'), 'fraction')).toEqual({ kind: 'ok', percent: 100 });
    expect(parseAssessmentCell(n('0'), 'fraction')).toEqual({ kind: 'ok', percent: 0 });
    expect(parseAssessmentCell(s('  '), 'fraction')).toEqual({ kind: 'blank' });
    expect(parseAssessmentCell(null, 'fraction')).toEqual({ kind: 'blank' });
    expect(parseAssessmentCell(s('-'), 'fraction')).toEqual({ kind: 'nonNumeric' });
    expect(parseAssessmentCell(s('85%'), 'fraction')).toEqual({ kind: 'nonNumeric' });
    expect(parseAssessmentCell(n('1.2'), 'fraction')).toEqual({ kind: 'outOfRange' });
    expect(parseAssessmentCell(n('-0.1'), 'fraction')).toEqual({ kind: 'nonNumeric' });
    expect(parseAssessmentCell(n('85'), 'percent')).toEqual({ kind: 'ok', percent: 85 });
    expect(parseAssessmentCell(n('101'), 'percent')).toEqual({ kind: 'outOfRange' });
  });

  it('даты визитов: одна, диапазон, несколько через ; / и перевод строки, ISO со временем; число и мусор — без даты', () => {
    expect(parseVisitDates(s('05.03.2025'))).toEqual(['2025-03-05']);
    expect(parseVisitDates(s('05.03.2025 - 07.03.2025'))).toEqual(['2025-03-05', '2025-03-07']);
    expect(parseVisitDates(s('05.03.2025; 01.10.2025'))).toEqual(['2025-03-05', '2025-10-01']);
    expect(parseVisitDates(s('01.10.2025/ 05.03.2025'))).toEqual(['2025-03-05', '2025-10-01']);
    expect(parseVisitDates(s('05.03.2025\n06.03.2025'))).toEqual(['2025-03-05', '2025-03-06']);
    expect(parseVisitDates(s('2025-03-05 00:00:00'))).toEqual(['2025-03-05']);
    expect(parseVisitDates(s('31.02.2025'))).toEqual([]);
    expect(parseVisitDates(s('-'))).toEqual([]);
    expect(parseVisitDates(n('0.5'))).toEqual([]);
    expect(parseVisitDates(null)).toEqual([]);
  });
});

describe('import-enrich assessment: одно значение на БИН (параметр pick)', () => {
  const rows = [
    row('900000000001', '0.4', '01.02.2024', 'Yes', 'r1'),
    row('900000000001', '0.9', '01.02.2023', 'Yes', 'r2'),
    row('900000000002', '0.3', null, 'No', 'r3'),
    row('900000000002', '0.7', null, 'No', 'r4'),
    row('900000000003', '0.6', '10.10.2024', 'Yes', 'r5'),
    row('900000000003', '0.65', '10.10.2024', 'Yes', 'r6'),
    row('900000000004', '0.2', '01.01.2024', 'Yes', 'r7'),
    { ...row('900000000005', null), assessment: s('-') },
    row('900000000006', '1.5'),
    row('12345', '0.5'),
  ];
  it('latest_visit: самая поздняя дата визита, при равной дате и без дат — наибольшее', () => {
    const { entries, summary } = assessmentsFromRows(rows);
    expect(entries).toEqual([
      { bin: '900000000001', percent: 40, visitOn: '2024-02-01', visitDates: ['2024-02-01'], rowIds: ['r1'] },
      { bin: '900000000002', percent: 70, visitOn: null, visitDates: [], rowIds: ['r4'] },
      { bin: '900000000003', percent: 65, visitOn: '2024-10-10', visitDates: ['2024-10-10'], rowIds: ['r6'] },
      { bin: '900000000004', percent: 20, visitOn: '2024-01-01', visitDates: ['2024-01-01'], rowIds: ['r7'] },
    ]);
    expect(summary).toEqual({
      rowsWithValue: 10,
      nonNumeric: 1,
      outOfRange: 1,
      invalidBin: 1,
      bins: 4,
      multipleValues: 3,
      pickedByDate: 2,
      withVisitYes: 3,
      withoutVisitDate: 1,
      // Правило границ по умолчанию: 20 % — диапазон «20–40».
      byBand: { '0-20': 0, '20-40': 1, '40-60': 1, '60-80': 2, '80-100': 0 },
      byBandMax: { '0-20': 0, '20-40': 1, '40-60': 0, '60-80': 2, '80-100': 1 },
    });
  });
  it('max и min меняют только выбор значения', () => {
    const max = assessmentsFromRows(rows, { ...DEFAULT_ASSESSMENT_RULES, pick: 'max' }).entries.map((e) => e.percent);
    const min = assessmentsFromRows(rows, { ...DEFAULT_ASSESSMENT_RULES, pick: 'min' }).entries.map((e) => e.percent);
    expect(max).toEqual([90, 70, 65, 20]);
    expect(min).toEqual([40, 30, 60, 20]);
  });
  it('правило границ — параметр контрактов: lower относит 20 к «20–40», upper — к «0–20»', () => {
    expect([0, 19.9, 20, 40, 99.9, 100].map((v) => imbcAssessmentBand(v, 'lower'))).toEqual(['0-20', '0-20', '20-40', '40-60', '80-100', '80-100']);
    expect([0, 20, 20.1, 40, 80, 80.1, 100].map((v) => imbcAssessmentBand(v, 'upper'))).toEqual(['0-20', '0-20', '20-40', '20-40', '60-80', '80-100', '80-100']);
    expect(() => imbcAssessmentBand(100.1)).toThrow();
  });
});

describe('import-enrich assessment: решение о записи', () => {
  const attach = { surveyRecordId: '00000000-0000-4000-8000-000000000001', visitOn: null } as const;
  const alone = { surveyRecordId: null, visitOn: '2024-02-01' } as const;
  const own = (percent: number, written = percent, target: { surveyRecordId: string | null; visitOn: string | null } = attach): ExistingAssessment => ({
    id: '00000000-0000-4000-8000-0000000000aa',
    source: 'analyst_workbook',
    percent,
    surveyRecordId: target.surveyRecordId,
    visitOn: target.visitOn,
    sourceReference: assessmentMarker(written, 'a'.repeat(64)),
  });
  it('метка своей записи читается обратно, чужая — нет', () => {
    expect(assessmentMarker(85, 'f'.repeat(64))).toBe(`${ASSESSMENT_MARKER} percent=85.0 source=${'f'.repeat(16)}`);
    expect(markerPercent(assessmentMarker(83.3, 'f'.repeat(64)))).toBe(83.3);
    expect(markerPercent('manual')).toBeNull();
    expect(markerPercent(null)).toBeNull();
  });
  it('вставка, повтор без изменений, обновление своей нетронутой, правка человека и оценка SME не трогаются', () => {
    expect(decideAssessment({ found: false, percent: 50, target: attach, own: null, occupied: null })).toEqual({ outcome: 'notFound' });
    expect(decideAssessment({ found: true, percent: 50, target: attach, own: null, occupied: null })).toEqual({ outcome: 'inserted', target: attach, percent: 50 });
    expect(decideAssessment({ found: true, percent: 50, target: attach, own: own(50), occupied: own(50) })).toEqual({ outcome: 'unchanged' });
    expect(decideAssessment({ found: true, percent: 60, target: attach, own: own(50), occupied: own(50) })).toMatchObject({ outcome: 'updated', percent: 60 });
    expect(decideAssessment({ found: true, percent: 50, target: attach, own: own(50, 50, alone), occupied: null })).toMatchObject({ outcome: 'updated', target: attach });
    expect(decideAssessment({ found: true, percent: 60, target: attach, own: own(55, 50), occupied: own(55, 50) })).toEqual({ outcome: 'keptPersonChange' });
    const expert: ExistingAssessment = { ...own(70), source: 'expert', sourceReference: null };
    expect(decideAssessment({ found: true, percent: 60, target: attach, own: null, occupied: expert })).toEqual({ outcome: 'keptOtherSource' });
  });
});

describe('import-enrich assessment: разбор команды', () => {
  it('принимает режим и параметры ответов IMBC, отказывает в остальном', () => {
    expect(parseImportEnrichCommand(['assessment', 'plan'])).toEqual({ command: 'assessment', mode: 'plan', flags: {} });
    expect(parseImportEnrichCommand(['assessment', 'apply', '--book', 'b.xlsx', '--column', 'AB', '--scale', 'percent', '--pick', 'max'])).toEqual({
      command: 'assessment',
      mode: 'apply',
      flags: { book: 'b.xlsx', column: 'AB', scale: 'percent', pick: 'max' },
    });
    for (const args of [
      ['assessment'],
      ['assessment', 'revert'],
      ['assessment', 'plan', '--pick', 'latest'],
      ['assessment', 'plan', '--column', 'aa'],
      ['assessment', 'plan', '--scale', 'ratio'],
      ['assessment', 'plan', '--pick', 'max', '--pick', 'min'],
      ['assessment', 'plan', '--prune'],
      ['assessment', 'plan', '--book'],
    ])
      expect(() => parseImportEnrichCommand(args)).toThrow(IMPORT_ENRICH_USAGE);
  });
});
