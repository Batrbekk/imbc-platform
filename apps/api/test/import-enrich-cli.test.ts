import { describe, expect, it } from 'vitest';
import {
  IMPORT_ENRICH_MODES,
  IMPORT_ENRICH_SUBCOMMANDS,
  IMPORT_ENRICH_USAGE,
  importEnrichCli,
  parseImportEnrichCommand,
  parseImportEnrichMode,
} from '../src/import-enrich-cli.js';
import { PROVISIONAL_COMMODITY_TYPES } from '../src/modules/initial-import/import-enrichment.js';
import { referenceFileSchema } from '@imbc/contracts';

// MIG-09/10, MAN-11, MAN-23, owner's decision 01.12.2026: the one-off stand command accepts exactly plan or apply.
describe('import-enrich: разбор режима', () => {
  it('принимает ровно plan и apply', () => {
    expect(IMPORT_ENRICH_MODES).toEqual(['plan', 'apply']);
    for (const mode of IMPORT_ENRICH_MODES) expect(parseImportEnrichMode([mode])).toBe(mode);
  });

  it('отказывает без режима, с лишним аргументом, в другом регистре, с опечаткой и revert', () => {
    for (const args of [
      [],
      ['plan', 'apply'],
      ['apply', '--force'],
      ['PLAN'],
      ['Apply'],
      ['aply'],
      ['revert'],
      [''],
      [' plan'],
    ])
      expect(() => parseImportEnrichMode(args)).toThrow(IMPORT_ENRICH_USAGE);
  });

  it('без DATABASE_URL ничего не открывает и печатает только подсказку', async () => {
    for (const mode of IMPORT_ENRICH_MODES)
      await expect(importEnrichCli([mode], {})).rejects.toThrow(IMPORT_ENRICH_USAGE);
  });
});

// Designer's audit 02.12.2026: `retype` (workbook commodity types) and `lps-regions` (LPS region), each plan or apply;
// SME comment 03.12.2026: `agar-roster` (AGAR/CDP participants from column AF).
describe('import-enrich: подкоманды retype, lps-regions и agar-roster', () => {
  it('принимает ровно «подкоманда plan|apply», без подкоманды — прежний import-enrich', () => {
    // B12 от 03.12.2026: `assessment` — историческая «Оценка IMBC» из книги аналитика.
    expect(IMPORT_ENRICH_SUBCOMMANDS).toEqual(['retype', 'lps-regions', 'agar-roster', 'assessment']);
    for (const command of IMPORT_ENRICH_SUBCOMMANDS)
      for (const mode of IMPORT_ENRICH_MODES)
        expect(parseImportEnrichCommand([command, mode])).toEqual(
          command === 'agar-roster' || command === 'assessment' ? { command, mode, flags: {} } : { command, mode },
        );
    for (const mode of IMPORT_ENRICH_MODES)
      expect(parseImportEnrichCommand([mode])).toEqual({ command: 'enrich', mode });
  });

  it('отказывает без режима, с лишним аргументом, в другом регистре и с опечаткой', () => {
    for (const args of [
      ['retype'],
      ['retype', 'plan', 'apply'],
      ['retype', 'revert'],
      ['Retype', 'plan'],
      ['retype', 'PLAN'],
      ['retipe', 'plan'],
      ['lps-regions'],
      ['lps_regions', 'apply'],
      ['lps-regions', 'apply', '--force'],
      ['plan', 'retype'],
      ['agar-roster'],
      ['agar-roster', 'revert'],
      ['agar-roster', 'PLAN'],
      ['agar_roster', 'plan'],
      ['assessment'],
      ['assessment', 'PLAN'],
    ])
      expect(() => parseImportEnrichCommand(args)).toThrow(IMPORT_ENRICH_USAGE);
  });

  it('без DATABASE_URL ничего не открывает', async () => {
    for (const command of IMPORT_ENRICH_SUBCOMMANDS)
      for (const mode of IMPORT_ENRICH_MODES)
        await expect(importEnrichCli([command, mode], {})).rejects.toThrow(IMPORT_ENRICH_USAGE);
  });
});

describe('import-enrich: временные типы «Прочее (группа X)»', () => {
  it('по одному под каждой группой A–E, с названиями kk/ru/en и пометкой «временно» (MAN-23, LANG-05)', () => {
    const file = referenceFileSchema.parse(PROVISIONAL_COMMODITY_TYPES);
    expect(file).toMatchObject({ dictionary: 'commodity_type', status: 'provisional' });
    expect(file.source).toContain('до перечня IMBC');
    expect(file.entries.map((e) => [e.code, e.parent])).toEqual([
      ['other_group_a', 'A'],
      ['other_group_b', 'B'],
      ['other_group_c', 'C'],
      ['other_group_d', 'D'],
      ['other_group_e', 'E'],
    ]);
    for (const e of file.entries) {
      expect(e.names.ru).toMatch(/^Прочее \(группа [A-E]\), временно$/);
      expect(e.names.kk).toMatch(/уақытша$/);
      expect(e.names.en).toMatch(/provisional$/);
    }
  });
});
