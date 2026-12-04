import { describe, expect, it } from 'vitest';
import { IMPORT_ENRICH_USAGE, importEnrichCli, parseImportEnrichCommand } from '../src/import-enrich-cli.js';
import {
  AGAR_ROSTER_MARKER,
  DEFAULT_AGAR_STATUS_RULES,
  decide,
  decideMissing,
  mapBookStatus,
  markerStatus,
  normalizeBookStatus,
  parseAgarStatusRules,
  rosterFromRows,
  rosterMarker,
  type ExistingRow,
} from '../src/modules/initial-import/agar-roster-workbook.js';

// IMBC-23/24, OP-01, MIG-09/10; SME comment 03.12.2026, owner's decision 04.12.2026: AGAR/CDP participants from column AF
// of the analyst's workbook. Invented BINs and status texts in the workbook's style only.
const bin = (n: number) => String(990000000000 + n);
const sha = 'a'.repeat(64);
const profile = '00000000-0000-4000-8000-000000000001';

describe('agar-roster: сопоставление статусов книги', () => {
  it('нормализует регистр, тире и переносы строк', () => {
    expect(normalizeBookStatus('  Completed – Recommended ')).toBe('completed - recommended');
    expect(normalizeBookStatus('Engagements started.\nManufacturer\tdisengaged')).toBe('engagements started. manufacturer disengaged');
  });

  it('правила по умолчанию: четыре статуса платформы, как в задании', () => {
    const map = (text: string) => mapBookStatus(text, DEFAULT_AGAR_STATUS_RULES)?.status ?? null;
    expect(map('Completed - Recommended')).toBe('recommendations_issued');
    expect(map('Completed – Recommended')).toBe('recommendations_issued');
    expect(map('Completed - Implementation in Progress')).toBe('in_implementation');
    expect(map('Shortlisted – Pre-CDP Stage')).toBe('under_assessment');
    expect(map('Pre-CDP')).toBe('under_assessment');
    expect(map('Engagements started.\nManufacturer disengaged from CDP activities.')).toBe('ceased');
    expect(map('Engagements started. No SME currently to address CDP per commodity type.')).toBe('ceased');
    expect(map('Something else')).toBeNull();
  });

  it('правила из файла: проверка формы, нормализация подстроки, первое совпадение побеждает', () => {
    const rules = parseAgarStatusRules([
      { match: 'No SME  Currently', status: 'under_assessment' },
      { match: 'Engagements started', status: 'ceased' },
    ]);
    expect(rules[0]!.match).toBe('no sme currently');
    expect(mapBookStatus('Engagements started. No SME currently to address CDP.', rules)?.status).toBe('under_assessment');
    expect(mapBookStatus('Engagements started. Manufacturer disengaged.', rules)?.status).toBe('ceased');
    for (const bad of [[], [{ match: '', status: 'ceased' }], [{ match: 'x', status: 'paused' }], [{ match: 'x', status: 'ceased', extra: 1 }], {}])
      expect(() => parseAgarStatusRules(bad)).toThrow();
  });
});

describe('agar-roster: строки книги → по записи на БИН', () => {
  it('считает строки, уникальные БИН, отклоняет неверный БИН, неузнанный и противоречивый статус', () => {
    const { entries, summary } = rosterFromRows(
      [
        { bin: bin(1), status: 'Completed - Recommended' },
        { bin: bin(1), status: 'Completed – Recommended' }, // second product row of the same company
        { bin: bin(2), status: 'Completed - Implementation in Progress' },
        { bin: bin(3), status: 'Shortlisted – Pre-CDP Stage' },
        { bin: bin(4), status: 'Engagements started. Manufacturer disengaged.' },
        { bin: bin(5), status: 'Engagements started. No SME currently.' },
        { bin: bin(6), status: 'Unknown wording' },
        { bin: bin(7), status: 'Completed - Recommended' },
        { bin: bin(7), status: 'Shortlisted' },
        { bin: '123', status: 'Completed - Recommended' },
        { bin: null, status: 'Shortlisted' },
        { bin: bin(8), status: '   ' },
        { bin: bin(9), status: null },
      ],
      DEFAULT_AGAR_STATUS_RULES,
    );
    expect(summary).toEqual({
      rowsWithStatus: 11,
      bins: 7,
      invalidBin: 2,
      unmappedStatus: 1,
      conflictingStatuses: 1,
      byStatus: { under_assessment: 1, recommendations_issued: 1, in_implementation: 1, ceased: 2 },
      byRule: { 'completed - recommended': 1, 'implementation in progress': 1, shortlisted: 1, disengaged: 1, 'engagements started': 1 },
    });
    expect(entries).toEqual([
      { bin: bin(1), status: 'recommendations_issued' },
      { bin: bin(2), status: 'in_implementation' },
      { bin: bin(3), status: 'under_assessment' },
      { bin: bin(4), status: 'ceased' },
      { bin: bin(5), status: 'ceased' },
    ]);
  });
});

describe('agar-roster: повтор и обновление статусов', () => {
  const ours = (status: ExistingRow['status'], written = status, smeDecided = false): ExistingRow => ({
    profileId: profile,
    status,
    sourceReference: rosterMarker(written, sha),
    smeDecided,
    visible: true,
  });
  const entry = (status: ExistingRow['status'], existing: ExistingRow | null, profileId: string | null = profile) => ({
    bin: bin(1),
    status,
    profileId,
    published: true,
    visible: true,
    existing,
  });

  it('метка своей записи: статус читается обратно, чужая метка — null', () => {
    expect(rosterMarker('ceased', sha)).toBe(`${AGAR_ROSTER_MARKER} status=ceased source=${'a'.repeat(16)}`);
    expect(markerStatus(rosterMarker('in_implementation', sha))).toBe('in_implementation');
    for (const other of [null, 'Order 12/2026', `${AGAR_ROSTER_MARKER} status=paused source=${'a'.repeat(16)}`])
      expect(markerStatus(other)).toBeNull();
  });

  it('новая запись, повтор без изменений, новый статус обновляет свою запись', () => {
    expect(decide(entry('ceased', null))).toEqual({ outcome: 'inserted', profileId: profile, status: 'ceased' });
    expect(decide(entry('ceased', ours('ceased')))).toEqual({ outcome: 'unchanged' });
    expect(decide(entry('in_implementation', ours('ceased')))).toEqual({
      outcome: 'updated',
      profileId: profile,
      status: 'in_implementation',
    });
    expect(decide(entry('ceased', null, null))).toEqual({ outcome: 'notFound' });
  });

  it('не трогает запись другого источника и статус, изменённый человеком', () => {
    const other: ExistingRow = { ...ours('ceased'), sourceReference: 'Approved decision 7' };
    expect(decide(entry('in_implementation', other))).toEqual({ outcome: 'keptOtherSource' });
    expect(decide(entry('in_implementation', ours('recommendations_issued', 'under_assessment')))).toEqual({
      outcome: 'keptPersonChange',
    });
    expect(decide(entry('ceased', ours('under_assessment', 'under_assessment', true)))).toEqual({
      outcome: 'keptPersonChange',
    });
  });

  it('компании нет в новом источнике: удаляется только с --prune и только своя нетронутая запись', () => {
    expect(decideMissing(ours('ceased'), false)).toBe('kept');
    expect(decideMissing(ours('ceased'), true)).toBe('removed');
    expect(decideMissing(ours('ceased', 'under_assessment'), true)).toBe('kept');
    expect(decideMissing({ ...ours('ceased'), sourceReference: null }, true)).toBe('other');
  });
});

describe('import-enrich agar-roster: разбор аргументов', () => {
  it('принимает год, файл книги, файл правил и --prune по одному разу', () => {
    expect(parseImportEnrichCommand(['agar-roster', 'plan', '--year', '2026', '--book', 'b.xlsx', '--map', 'm.json', '--prune'])).toEqual({
      command: 'agar-roster',
      mode: 'plan',
      flags: { year: 2026, book: 'b.xlsx', map: 'm.json', prune: true },
    });
    for (const args of [
      ['agar-roster', 'plan', '--year'],
      ['agar-roster', 'plan', '--year', '26'],
      ['agar-roster', 'plan', '--year', '2026', '--year', '2027'],
      ['agar-roster', 'apply', '--book'],
      ['agar-roster', 'apply', '--book', '--prune'],
      ['agar-roster', 'apply', '--prune', '--prune'],
      ['agar-roster', 'apply', '--force'],
      ['agar-roster', '--prune', 'apply'],
    ])
      expect(() => parseImportEnrichCommand(args)).toThrow(IMPORT_ENRICH_USAGE);
  });

  it('без DATABASE_URL ничего не открывает и файлов не читает', async () => {
    await expect(importEnrichCli(['agar-roster', 'apply', '--book', '/nonexistent.xlsx'], {})).rejects.toThrow(IMPORT_ENRICH_USAGE);
  });
});
