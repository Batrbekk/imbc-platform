import { DICTIONARY_CODE_PATTERNS, referenceFileSchema } from '@imbc/contracts';
import { describe, expect, it } from 'vitest';
import { PROVISIONAL_COMMODITY_TYPES } from '../src/modules/initial-import/import-enrichment.js';
import { commodityGroupOf } from '../src/modules/initial-import/region-match.js';
import {
  EXISTING_WORKBOOK_TYPES,
  WORKBOOK_COMMODITY_TYPES,
  WORKBOOK_TYPES,
  workbookTypeCode,
} from '../src/modules/initial-import/workbook-commodity-types.js';

// MIG-09/10, MAN-23; designer's audit 02.12.2026: the analyst's workbook commodity types (column E under the group of
// column F). Commodity type names are a classification, not personal data.
describe('товарные виды книги аналитика', () => {
  it('23 вида в группах A–E: Valves существующий, 22 новых в файле справочника provisional (MAN-23)', () => {
    const file = referenceFileSchema.parse(WORKBOOK_COMMODITY_TYPES);
    expect(file).toMatchObject({ dictionary: 'commodity_type', status: 'provisional' });
    expect(file.source).toContain('Из книги аналитика, до утверждения перечня IMBC');
    expect(file.entries).toHaveLength(22);
    expect(EXISTING_WORKBOOK_TYPES).toEqual([{ code: 'valves', group: 'A', en: 'Valves' }]);
    const byGroup = Object.fromEntries(
      ['A', 'B', 'C', 'D', 'E'].map((g) => [
        g,
        [...EXISTING_WORKBOOK_TYPES, ...WORKBOOK_TYPES].filter((t) => t.group === g).length,
      ]),
    );
    expect(byGroup).toEqual({ A: 4, B: 5, C: 5, D: 6, E: 3 });
    const codes = file.entries.map((e) => e.code.toLowerCase());
    expect(new Set(codes).size).toBe(codes.length);
    // Existing values (prototype file and the provisional «Other (Group X)») are not reused or overwritten.
    for (const code of [
      'steel_structures',
      'valves',
      'pumps',
      'cables',
      'workwear',
      ...PROVISIONAL_COMMODITY_TYPES.entries.map((e) => e.code),
    ])
      expect(codes).not.toContain(code);
    for (const e of file.entries) {
      expect(DICTIONARY_CODE_PATTERNS.commodity_type.test(e.code)).toBe(true);
      expect(e.sortOrder).toBeGreaterThanOrEqual(10);
      expect(e.sortOrder).toBeLessThan(900);
      for (const language of ['kk', 'ru', 'en'] as const) expect(e.names[language]?.trim()).toBeTruthy();
      expect(e.names.ru).not.toBe(e.names.en);
      expect(e.names.kk).not.toBe(e.names.ru);
    }
  });

  it('все 37 написаний книги с группой A–E узнаются, «OUT OF», «N/A» и пусто — без группы', () => {
    const spellings: [string, string, string][] = [
      ['A', 'Electrical', 'electrical'],
      ['A', 'Electrical equipment', 'electrical'],
      ['A', 'Generators, power sources', 'generators_power_sources'],
      ['A', 'Instrumentation', 'instrumentation'],
      ['A', 'Valves', 'valves'],
      ['B', 'ATMs', 'atms'],
      ['B', 'HVAC', 'hvac'],
      ['B', 'Linepipe & pipe materials', 'linepipe_pipe_materials'],
      ['B', 'Process Filters', 'process_filters'],
      ['B', 'Pumps & Seals', 'pumps_seals'],
      ['C', 'Chemical / Oils / Paints', 'chemicals_oils_paints'],
      ['C', 'Heat Exchangers & Air coolers', 'heat_exchangers_air_coolers'],
      ['C', 'Insulation materials', 'insulation_materials'],
      ['C', 'Material and product handling equipment', 'material_handling_equipment'],
      ['C', 'Materials & Product Handling Equipment', 'material_handling_equipment'],
      ['C', 'Safety & firefighting equipment', 'safety_firefighting_equipment'],
      ['D', 'Compressors/ Expanders/ Blowers and Accessories', 'compressors_expanders_blowers'],
      ['D', 'Drivers and Accessories', 'drivers_accessories'],
      ['D', 'Non-metal Bearings & Seals', 'non_metal_bearings_seals'],
      ['D', 'Rubber products', 'rubber_products'],
      ['D', 'Steel / Metal Materials', 'steel_metal_materials'],
      ['D', 'Steel / Metal materials', 'steel_metal_materials'],
      ['D', 'Steel/ Metal Materials', 'steel_metal_materials'],
      ['D', 'Steel/ Metal materials', 'steel_metal_materials'],
      ['D', 'Workshop equipment and Handtools', 'workshop_equipment_handtools'],
      ['E', 'Drilling & Wellhead Equipment', 'drilling_wellhead_equipment'],
      ['E', 'Heaters/ Furnaces/ Boilers', 'heaters_furnaces_boilers'],
      ['E', 'Tanks/ Vessels/ Columns', 'tanks_vessels_columns'],
    ];
    for (const [group, text, code] of spellings) expect(workbookTypeCode(commodityGroupOf(group), text)).toBe(code);
    expect(new Set(spellings.map(([, , code]) => code)).size).toBe(23);
    for (const [group, text] of [
      ['N/A', 'N/A'],
      ['OUT OF', 'Automobiles and associated equipment'],
      ['OUT OF', 'Building materials'],
      ['OUT OF', 'Buildings modular'],
      ['OUT OF', 'Clothes'],
      ['OUT OF', 'Medical equipment'],
      ['OUT OF', 'Special equipment'],
      ['OUT OF', 'Telecommunication equipment'],
      ['', ''],
    ])
      expect(workbookTypeCode(commodityGroupOf(group), text)).toBeNull();
  });

  it('другая группа или незнакомое написание не угадываются', () => {
    expect(workbookTypeCode('B', 'Electrical')).toBeNull();
    expect(workbookTypeCode('A', 'Pumps')).toBeNull();
    expect(workbookTypeCode('A', 'Electric')).toBeNull();
    expect(workbookTypeCode(null, 'Electrical')).toBeNull();
    expect(workbookTypeCode('A', null)).toBeNull();
    expect(workbookTypeCode('A', '  ELECTRICAL  ')).toBe('electrical');
  });
});
