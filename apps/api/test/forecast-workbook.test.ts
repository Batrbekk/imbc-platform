import { CFB } from '@e965/xlsx';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  collectForecastBookValues,
  readForecastBookReferences,
  sensitiveMatcher,
  stageForecastWorkbook,
  type ForecastApprovedAliases,
} from '../src/modules/forecast/forecast-workbook.js';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const approved: ForecastApprovedAliases = {
  commodities: [
    { source: 'Valves', dictionaryEntryId: id(1) },
    { source: 'Pipes', dictionaryEntryId: id(10) },
  ],
  subcommodities: [
    { parentCommodityId: id(1), source: 'Fittings', dictionaryEntryId: id(2) },
    {
      parentCommodityId: id(10),
      source: 'Fittings',
      dictionaryEntryId: id(11),
    },
  ],
  units: [
    { source: 'Piece', dictionaryEntryId: id(3) },
    { source: 'PCS', dictionaryEntryId: id(3) },
    { source: 'MT', dictionaryEntryId: id(4) },
    { source: 'MT', dictionaryEntryId: id(5) },
  ],
  kpved: [{ source: '001.02', dictionaryEntryId: id(6) }],
  tnVedCodes: ['8481900000', '0848199999'],
};
const header = (year = 2031): ExcelJS.CellValue[] => [
  'id',
  ' KPVED_code  ',
  'KPVED_name',
  'TNVED_code',
  'FPAL Code',
  'Commodity name',
  'sub_commodity_name',
  'Full Description',
  'Unit of Measure',
  `Total Estimated until ${year}`,
  'Ignored operator quantity',
];
const row = (quantity: ExcelJS.CellValue = '0.012345678901234567890') => [
  null,
  null,
  null,
  '08481',
  'irrelevant source only',
  'Valves',
  'Fittings',
  'General clean product description',
  'Piece',
  quantity,
  'irrelevant extra',
];
async function workbook(
  rows: ExcelJS.CellValue[][],
  columns: ExcelJS.CellValue[] = header(),
  sheet = 'consolidated',
  configure?: (sheet: ExcelJS.Worksheet) => void,
) {
  const book = new ExcelJS.Workbook();
  book
    .addWorksheet('dict_commodity')
    .addRow(['No inferred hierarchy', 'No paper alias approval']);
  const target = book.addWorksheet(sheet);
  target.addRow(columns);
  for (const data of rows) target.addRow(data);
  configure?.(target);
  return Buffer.from(await book.xlsx.writeBuffer());
}

// ExcelJS writes explicit positions and materializes defaults as cell styles. Edit its synthetic
// worksheet XML to test the ordinary OOXML representations that omit these attributes.
function editConsolidatedXml(bytes: Buffer, edit: (xml: string) => string) {
  const zip = CFB.read(bytes, { type: 'buffer' });
  const sheet = CFB.find(zip, '/xl/worksheets/sheet2.xml');
  if (!sheet?.content) throw new Error('Missing synthetic consolidated sheet');
  sheet.content = Buffer.from(
    edit(Buffer.from(sheet.content).toString('utf8')),
  );
  sheet.size = sheet.content.length;
  return Buffer.from(
    CFB.write(zip, { fileType: 'zip', type: 'buffer', compression: true }),
  );
}

describe('signed-off forecast workbook staging', () => {
  it('ADM-12: previews at most four entered rows, the real horizon and optional group without returning source IDs, FPAL or other columns',async()=>{
    const hs=header(2044);hs[10]='Commodity_group';const entry=row('0.003');entry[0]='do-not-project-id';entry[4]='do-not-project-fpal';entry[10]='Test grouping';
    const parsed=await stageForecastWorkbook(await workbook(Array.from({length:5},()=>entry),hs),2044,approved);
    expect(parsed.preview.hasGroup).toBe(true); expect(parsed.preview.rows).toHaveLength(4);
    expect(parsed.preview.rows[0]).toEqual({group:'Test grouping',code:null,commodity:'Valves',subcategory:'Fittings',unit:'Piece',total:'0.003'});
    expect(JSON.stringify(parsed.preview)).not.toContain('do-not-project');
    const prior=await stageForecastWorkbook(await workbook([entry]),2031,approved);expect(prior.preview.hasGroup).toBe(false);expect(prior.preview.rows[0]?.group).toBeNull();
  });
  it('retains the optional consolidated K Commodity_group only by its explicit title, including withheld rows; unrelated K/FPAL are never used',async()=>{
    const a=row(),b=row();a[10]='Source grouping';b[3]='unknown';b[10]='Awaiting classified row';
    const h=header();h[10]='Commodity_group';
    const captured=await stageForecastWorkbook(await workbook([a,b],h),2031,approved);
    expect(captured.sourceGroups).toEqual([{rowNumber:2,label:'Source grouping'},{rowNumber:3,label:'Awaiting classified row'}]);
    expect(captured.withheldRows).toEqual([3]);
    const legacy=await stageForecastWorkbook(await workbook([a]),2031,approved);
    expect(legacy.sourceGroups).toEqual([]);
  });
  it('preserves text code prefixes, decimals, optional blanks and repeated meaningful source rows', async () => {
    const first = row();
    first[0] = '001';
    first[1] = '001.02';
    first[2] = 'Supplied KPVED description';
    const second = [...first];
    second[9] = 1.2345678912345e-12;
    const third = row(0);
    third[5] = 'Pipes';
    third[8] = 'PCS';
    const bytes = await workbook([
      first,
      second,
      third,
      [],
      [null, null, null, null, 'Only ignored FPAL'],
    ]);
    const parsed = await stageForecastWorkbook(bytes, 2031, approved);
    expect(parsed.source).toMatchObject({
      sheet: 'consolidated',
      byteLength: bytes.length,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(parsed.horizonEndYear).toBe(2031);
    expect(parsed.sourceRows).toBe(3);
    expect(parsed.issues).toEqual([]);
    expect(parsed.withheldRows).toEqual([]);
    expect(parsed.acceptedLines).toMatchObject([
      {
        rowNumber: 2,
        sourceId: '001',
        kpvedCode: '001.02',
        kpvedName: 'Supplied KPVED description',
        kpvedEntryId: id(6),
        tnVedCode: '08481',
        commodityId: id(1),
        subcommodityId: id(2),
        unitId: id(3),
        totalQuantity: '0.012345678901234567890',
      },
      {
        rowNumber: 3,
        sourceId: '001',
        tnVedCode: '08481',
        totalQuantity: '1.2345678912345e-12',
      },
      {
        rowNumber: 4,
        sourceId: null,
        kpvedCode: null,
        kpvedName: null,
        kpvedEntryId: null,
        commodityId: id(10),
        subcommodityId: id(11),
        unitId: id(3),
        totalQuantity: '0',
      },
    ]);
    expect(JSON.stringify(parsed)).not.toMatch(
      /irrelevant|Only ignored|commodityGroup|FPAL|No inferred/,
    );
  });

  it('keeps valid rows while reporting independent row-specific problems with permitted source evidence only', async () => {
    const invalid = row();
    invalid[3] = 8481; // A numeric input would lose a supplied leading zero.
    invalid[5] = 'valves';
    invalid[7] = ' ';
    invalid[8] = 'MT';
    invalid[9] = '-0.00005400';
    const blanks = row(null);
    blanks[6] = null;
    blanks[8] = { error: '#N/A' };
    const formula = row({ formula: '1+1', result: 2 });
    const invalidDecimal = row('1,000');
    const unresolved = row('1');
    unresolved[1] = '000-unapproved';
    unresolved[3] = '5511';
    unresolved[6] = 'Separate unapproved commodity type';
    const parsed = await stageForecastWorkbook(
      await workbook([
        invalid,
        blanks,
        formula,
        invalidDecimal,
        unresolved,
        row(0),
      ]),
      2031,
      approved,
    );
    expect(parsed.acceptedLines.map((r) => r.rowNumber)).toEqual([7]);
    expect(parsed.withheldRows).toEqual([2, 3, 4, 5, 6]);
    expect(parsed.issues.map((i) => [i.rowNumber, i.field, i.problem])).toEqual(
      [
        [2, 'tn_ved_code', 'invalid_text'],
        [2, 'description', 'required'],
        [2, 'commodity', 'unmapped_alias'],
        [2, 'unit', 'ambiguous_alias'],
        [2, 'total_quantity', 'negative_quantity'],
        [3, 'subcommodity', 'required'],
        [3, 'unit', 'invalid_text'],
        [3, 'total_quantity', 'required'],
        [4, 'total_quantity', 'invalid_quantity'],
        [5, 'total_quantity', 'invalid_quantity'],
        [6, 'kpved_code', 'unmapped_alias'],
        [6, 'tn_ved_code', 'unmapped_alias'],
        [6, 'subcommodity', 'unmapped_alias'],
      ],
    );
    expect(
      parsed.issues.find((i) => i.problem === 'negative_quantity')
        ?.sourceValues,
    ).toEqual({ total_quantity: { kind: 'text', value: '-0.00005400' } });
    expect(
      parsed.issues.find(
        (i) => i.rowNumber === 3 && i.field === 'total_quantity',
      )?.sourceValues,
    ).toEqual({ total_quantity: null });
    expect(
      parsed.issues.find((i) => i.rowNumber === 3 && i.field === 'unit')
        ?.sourceValues,
    ).toEqual({ unit: { kind: 'error', value: '#N/A' } });
    expect(JSON.stringify(parsed)).not.toMatch(/irrelevant|FPAL|1\+1/);
  });

  it('withholds calendar dates and elapsed time, preserving nearby numeric decimal precision', async () => {
    const bytes = await workbook(
      [
        row(new Date('2026-11-18T00:00:00.000Z')),
        row(0.25),
        row(123.456789012345),
        row('123.00000000000000000012'),
      ],
      header(),
      'consolidated',
      (sheet) => {
        sheet.getCell('J3').numFmt = '[h]:mm;[Red]-[h]:mm';
        sheet.getCell('J4').numFmt = '0.00000000000E+00 "days in fixture"';
      },
    );
    const parsed = await stageForecastWorkbook(bytes, 2031, approved);
    expect(parsed.withheldRows).toEqual([2, 3]);
    expect(parsed.issues).toMatchObject([
      {
        rowNumber: 2,
        field: 'total_quantity',
        problem: 'invalid_quantity',
        sourceValues: {
          total_quantity: {
            kind: 'date',
            value: expect.stringMatching(/^\d+$/),
          },
        },
      },
      {
        rowNumber: 3,
        field: 'total_quantity',
        problem: 'invalid_quantity',
        sourceValues: { total_quantity: { kind: 'date', value: '0.25' } },
      },
    ]);
    expect(parsed.acceptedLines.map((line) => line.totalQuantity)).toEqual([
      '123.456789012345',
      '123.00000000000000000012',
    ]);
  });

  it('inherits row and column default number formats; explicit usable numeric styles override them', async () => {
    const fixture = await workbook(
      [
        row(45123.25),
        row(0.75),
        row(3.5),
        row(5),
        row(6),
        row(7),
        row(8),
        row(9),
        row('0.00120'),
        row(11.5),
      ],
      header(),
      'consolidated',
      (sheet) => {
        sheet.getCell('J2').numFmt = '[h]:mm';
        sheet.getCell('J11').numFmt = '0.00000';
      },
    );
    const bytes = editConsolidatedXml(fixture, (initial) => {
      const dateStyle = initial.match(/<c r="J2" s="([0-9]+)">/)?.[1];
      if (!dateStyle) throw new Error('Missing synthetic time style');
      let xml = initial
        .replace(/<c r="J2" s="[0-9]+">/, '<c r="J2">')
        .replace(
          '<sheetData>',
          `<cols><col min="9" max="11" style="${dateStyle}"/></cols><sheetData>`,
        )
        .replace(
          '<c r="J4"><v>3.5</v>',
          '<c r="J4" s="0"><v>7.344567890123456789</v>',
        )
        .replace('<c r="J5">', '<c r="J5" s="65535">');
      const styleForRow = (rowNumber: number, attributes: string) => {
        xml = xml.replace(
          `<row r="${rowNumber}" `,
          `<row r="${rowNumber}" ${attributes} `,
        );
      };
      styleForRow(2, `s="${dateStyle}" customFormat="1"`);
      styleForRow(4, `s="${dateStyle}" customFormat="true"`);
      styleForRow(6, 's="0" customFormat="true"');
      styleForRow(7, 's="0" customFormat="false"');
      styleForRow(8, 's="65535" customFormat="true"');
      styleForRow(9, 'customFormat="true"');
      styleForRow(11, `s="${dateStyle}" customFormat="true"`);
      return xml;
    });
    const parsed = await stageForecastWorkbook(bytes, 2031, approved);
    expect(parsed.withheldRows).toEqual([2, 3, 5, 7, 8]);
    expect(
      parsed.issues.map(({ rowNumber, problem, sourceValues }) => [
        rowNumber,
        problem,
        sourceValues.total_quantity,
      ]),
    ).toEqual([
      [2, 'invalid_quantity', { kind: 'date', value: '45123.25' }],
      [3, 'invalid_quantity', { kind: 'date', value: '0.75' }],
      [5, 'invalid_quantity', { kind: 'unsupported', value: '5' }],
      [7, 'invalid_quantity', { kind: 'date', value: '7' }],
      [8, 'invalid_quantity', { kind: 'unsupported', value: '8' }],
    ]);
    expect(
      parsed.acceptedLines.map(({ rowNumber, totalQuantity }) => [
        rowNumber,
        totalQuantity,
      ]),
    ).toEqual([
      [4, '7.344567890123456789'],
      [6, '6'],
      [9, '9'],
      [10, '0.00120'],
      [11, '11.5'],
    ]);

    const unknownColumn = editConsolidatedXml(bytes, (xml) =>
      xml.replace(
        /<col min="9" max="11" style="[0-9]+"/,
        '<col min="9" max="11" style="65535"',
      ),
    );
    const withUnknownDefault = await stageForecastWorkbook(
      unknownColumn,
      2031,
      approved,
    );
    expect(
      withUnknownDefault.issues
        .slice(0, 2)
        .map(({ sourceValues }) => sourceValues.total_quantity?.kind),
    ).toEqual(['date', 'unsupported']); // Known row style wins; the otherwise unresolved column does not become General.
    expect(withUnknownDefault.acceptedLines[0]?.totalQuantity).toBe(
      '7.344567890123456789',
    );
  });

  it('keeps physical row evidence for implicit coordinates mixed with sparse explicit rows and columns', async () => {
    const first = row('2.12345678901234567890');
    first[0] = '001';
    first[1] = '001.02';
    first[2] = 'Synthetic KPVED description';
    const explicit = await workbook(
      [first],
      header(),
      'consolidated',
      (sheet) => {
        sheet.getRow(8).values = row('-0.00250');
        sheet.getRow(9).values = row(0);
        sheet.getCell('E10').value = 'Ignored source-only row';
      },
    );
    const implicit = editConsolidatedXml(explicit, (xml) =>
      xml
        .replace(/(<row) r="(?:1|2|9|10)"(?=[ >])/g, '$1')
        // Rows 1–2 are entirely implicit. On 8–9 D still jumps over empty A–C;
        // E and K still consume a position even though their values are ignored.
        .replace(/(<c) r="(?:[A-Z]+[12]|[EFGIJK][89])"(?=[ >])/g, '$1'),
    );
    const original = await stageForecastWorkbook(explicit, 2031, approved);
    const dataWithoutCellRefs = editConsolidatedXml(explicit, (xml) =>
      xml.replace(/(<c) r="[A-Z]+2"(?=[ >])/g, '$1'),
    );
    const [parsed, cellsImplicit] = await Promise.all([
      stageForecastWorkbook(implicit, 2031, approved),
      stageForecastWorkbook(dataWithoutCellRefs, 2031, approved),
    ]);
    expect(cellsImplicit).toEqual({
      ...original,
      source: cellsImplicit.source,
    });
    expect(parsed.source.sha256).not.toBe(original.source.sha256);
    expect(parsed).toEqual({ ...original, source: parsed.source });
    expect(parsed.sourceRows).toBe(3);
    expect(parsed.acceptedLines).toMatchObject([
      {
        rowNumber: 2,
        sourceId: '001',
        kpvedCode: '001.02',
        totalQuantity: '2.12345678901234567890',
      },
      { rowNumber: 9, sourceId: null, kpvedCode: null, totalQuantity: '0' },
    ]);
    expect(parsed.withheldRows).toEqual([8]);
    expect(parsed.issues).toEqual([
      {
        rowNumber: 8,
        field: 'total_quantity',
        problem: 'negative_quantity',
        sourceValues: {
          total_quantity: {
            kind: 'text',
            value: '-0.00250',
            canonicalLine: {
              version: 1,
              line: {
                sourceId: null,
                kpvedCode: null,
                kpvedName: null,
                kpvedEntryId: null,
                tnVedCode: '08481',
                commodityId: id(1),
                subcommodityId: id(2),
                description: 'General clean product description',
                unitId: id(3),
                totalQuantity: '-0.00250',
              },
            },
          },
        },
      },
    ]);
    expect(JSON.stringify(parsed)).not.toMatch(
      /Irrelevant|Ignored source-only/i,
    );
  });

  it('rejects structurally inconsistent coordinates even when an ignored cell is involved', async () => {
    const bytes = await workbook([row(1)]);
    const invalid: [string, (xml: string) => string][] = [
      ['duplicate ignored E', (xml) => xml.replace('<c r="F2"', '<c r="E2"')],
      [
        'goes back after skipping to an ignored column',
        (xml) =>
          xml
            .replace('<c r="I2"', '<c r="L2"')
            .replace('<c r="J2"', '<c r="K2"'),
      ],
      [
        'cell points at a different row',
        (xml) => xml.replace('<c r="K2"', '<c r="K1"'),
      ],
      [
        'row goes back to the inferred header',
        (xml) =>
          xml.replace('<row r="1"', '<row').replace('<row r="2"', '<row r="1"'),
      ],
      [
        'implicit column passes XFD',
        (xml) =>
          xml.replace(
            /<c r="K2"([^]*?)<\/row>/,
            '<c r="XFD2"$1<c><v>2</v></c></row>',
          ),
      ],
      [
        'implicit row passes 1048576',
        (xml) =>
          xml.replace('</sheetData>', '<row r="1048576"/><row/></sheetData>'),
      ],
      [
        'duplicate worksheet data',
        (xml) => xml.replace('<sheetData>', '<sheetData/><sheetData>'),
      ],
    ];
    for (const [label, edit] of invalid) {
      await expect(
        stageForecastWorkbook(editConsolidatedXml(bytes, edit), 2031, approved),
        label,
      ).rejects.toMatchObject({ code: 'invalid_forecast_xlsx' });
    }
  });

  it('takes the optional source ID only from A and ignores a copied heading in E on usable and withheld rows', async () => {
    const headings = header();
    headings[0] = null;
    headings[4] = 'id';
    const usable = row(2);
    usable[0] = 'Unheaded reference';
    usable[4] = 'Legacy FPAL reference';
    const withheld = row(null);
    withheld[4] = 'Second legacy FPAL reference';
    const parsed = await stageForecastWorkbook(
      await workbook([usable, withheld], headings),
      2031,
      approved,
    );
    expect(parsed.acceptedLines).toMatchObject([
      { rowNumber: 2, sourceId: null, totalQuantity: '2' },
    ]);
    expect(parsed.withheldRows).toEqual([3]);
    expect(parsed.issues).toEqual([
      {
        rowNumber: 3,
        field: 'total_quantity',
        problem: 'required',
        sourceValues: { total_quantity: null },
      },
    ]);
    expect(JSON.stringify(parsed)).not.toMatch(
      /Unheaded reference|legacy FPAL reference/i,
    );
  });

  it('requires a heading in its physical column even when a copy is present in E or an extra column', async () => {
    const headings = header();
    headings[1] = null;
    headings[4] = 'KPVED_code';
    headings[7] = null;
    headings[10] = 'Full Description';
    await expect(
      stageForecastWorkbook(await workbook([row(2)], headings), 2031, approved),
    ).rejects.toMatchObject({
      code: 'forecast_headers_invalid',
      fields: ['kpved_code', 'description'],
    });
  });

  it('requires the matching horizon heading and both optional-value KPVED headers, while source id is optional', async () => {
    const alternate = header(2035);
    alternate[0] = null;
    const bytes = await workbook([row(2.35)], alternate);
    expect(await stageForecastWorkbook(bytes, 2035, approved)).toMatchObject({
      horizonEndYear: 2035,
      acceptedLines: [{ sourceId: null, totalQuantity: '2.35' }],
    });
    await expect(
      stageForecastWorkbook(bytes, 2031, approved),
    ).rejects.toMatchObject({
      code: 'forecast_headers_invalid',
      fields: ['total_quantity'],
    });
    const malformed = header();
    malformed[2] = null;
    malformed[4] = 'Commodity name';
    await expect(
      stageForecastWorkbook(
        await workbook([row(1)], malformed),
        2031,
        approved,
      ),
    ).rejects.toMatchObject({
      code: 'forecast_headers_invalid',
      fields: ['kpved_name'],
    });
    await expect(
      stageForecastWorkbook(bytes, 2031.5, approved),
    ).rejects.toMatchObject({ code: 'forecast_horizon_invalid' });
    await expect(
      stageForecastWorkbook(
        await workbook([row(1)], header(), 'Not consolidated'),
        2031,
        approved,
      ),
    ).rejects.toMatchObject({ code: 'invalid_forecast_xlsx' });
  });
});

// FC-05, FC-10 / решение IMBC 01.12.2026. Synthetic rows only.
describe('approved 2026-12-01 forecast book', () => {
  const bookHeader = ['Total_Estimated_until_2031', 'Unit_of_Measure', 'filter', 'Commodity_group', 'KPVED_code', 'KPVED_name',
    'TNVED_code', 'FPAL_code', 'Commodity_name', 'Sub_commodity_name', 'Full_Description', 'id'];
  const bookRow = (over: Record<number, ExcelJS.CellValue> = {}) => {
    const value: ExcelJS.CellValue[] = ['7.5', 'Piece', 'skip', 'A', '001.02', 'Synthetic KPVED', '0848 19 999 9', 'FP-1',
      'Valves', 'Synthetic subcategory', 'Synthetic description', 'not-a-source-id'];
    for (const [index, cell] of Object.entries(over)) value[Number(index)] = cell;
    return value;
  };
  async function single(rows: ExcelJS.CellValue[][], columns: ExcelJS.CellValue[] = bookHeader, sheet = 'Лист1') {
    const book = new ExcelJS.Workbook();
    const target = book.addWorksheet(sheet);
    target.addRow(columns);
    for (const data of rows) target.addRow(data);
    return Buffer.from(await book.xlsx.writeBuffer());
  }
  it('finds columns by heading on the only sheet; keeps subcategory text, FPAL and group; normalizes grouped TN VED', async () => {
    const bytes = await single([bookRow(), bookRow({ 6: 'N/A' }), bookRow({ 0: -3, 9: 'Negative row' }), bookRow({ 7: null, 3: 'B' })]);
    const parsed = await stageForecastWorkbook(bytes, 2031, approved, true);
    expect(parsed).toMatchObject({ format: 'book', source: { sheet: 'Лист1' }, sourceRows: 4, withheldRows: [3, 4] });
    expect(parsed.preview).toMatchObject({ hasGroup: true, book: true });
    expect(parsed.sourceGroups).toEqual([{ rowNumber: 2, label: 'A' }, { rowNumber: 3, label: 'A' }, { rowNumber: 4, label: 'A' }, { rowNumber: 5, label: 'B' }]);
    expect(parsed.acceptedLines).toEqual([
      { rowNumber: 2, sourceId: null, kpvedCode: '001.02', kpvedName: 'Synthetic KPVED', kpvedEntryId: id(6), tnVedCode: '0848199999',
        commodityId: id(1), subcommodityId: null, description: 'Synthetic description', unitId: id(3), totalQuantity: '7.5',
        subcommodityName: 'Synthetic subcategory', fpalCode: 'FP-1' },
      expect.objectContaining({ rowNumber: 5, fpalCode: null, subcommodityName: 'Synthetic subcategory' }),
    ]);
    expect(parsed.issues.map((i) => [i.rowNumber, i.field, i.problem])).toEqual([[3, 'tn_ved_code', 'invalid_code'], [4, 'total_quantity', 'negative_quantity']]);
    // The isolated negative keeps its full book line for an explicit IMBC decision.
    expect(parsed.issues[1]!.sourceValues.total_quantity).toMatchObject({
      canonicalLine: { version: 1, line: { subcommodityId: null, subcommodityName: 'Negative row', fpalCode: 'FP-1', totalQuantity: '-3' } },
    });
    expect(parsed.issues[0]!.sourceValues.tn_ved_code).toMatchObject({ correctionDefaults: { values: { subcommodityName: 'Synthetic subcategory', subcommodityId: null } } });
    expect(JSON.stringify(parsed)).not.toContain('not-a-source-id');
    expect(JSON.stringify(parsed.preview)).not.toContain('FP-1');
    // No subcategory dictionary is consulted for the book.
    expect((await stageForecastWorkbook(bytes, 2031, { ...approved, subcommodities: [] })).acceptedLines).toHaveLength(2);
  });
  it('rejects a book without a required heading, a repeated heading, a wrong horizon or a broken FPAL/group', async () => {
    const missing = bookHeader.filter((h) => h !== 'Commodity_group');
    await expect(stageForecastWorkbook(await single([bookRow()], missing), 2031, approved)).rejects.toMatchObject({
      code: 'forecast_headers_invalid', fields: ['commodity_group'],
    });
    await expect(stageForecastWorkbook(await single([bookRow()], [...bookHeader, 'KPVED_code']), 2031, approved)).rejects.toMatchObject({
      code: 'forecast_headers_invalid', fields: ['kpved_code'],
    });
    await expect(stageForecastWorkbook(await single([bookRow()]), 2035, approved)).rejects.toMatchObject({
      code: 'forecast_headers_invalid', fields: ['total_quantity'],
    });
    await expect(stageForecastWorkbook(await single([bookRow({ 7: 'x'.repeat(201) })]), 2031, approved)).rejects.toMatchObject({ code: 'invalid_forecast_xlsx' });
    await expect(stageForecastWorkbook(await single([bookRow({ 3: 'G'.repeat(501) })]), 2031, approved)).rejects.toMatchObject({ code: 'invalid_forecast_xlsx' });
    // FPAL heading itself is optional.
    expect((await stageForecastWorkbook(await single([bookRow()], bookHeader.map((h) => (h === 'FPAL_code' ? 'note' : h))), 2031, approved)).acceptedLines[0])
      .toMatchObject({ fpalCode: null });
  });
  it('SME-06: derives the horizon from one approved heading; rejects missing, conflicting and duplicate years', async () => {
    const columns = ['Total_Estimated_until_2048', ...bookHeader.slice(1)];
    const bytes = await single([bookRow()], columns);
    expect(await readForecastBookReferences(bytes)).toEqual({horizonEndYear: 2048, values: await collectForecastBookValues(bytes, 2048)});
    for (const invalid of [columns.slice(1), [...columns, 'Total_Estimated_until_2031'], [...columns, columns[0]!]]) {
      await expect(readForecastBookReferences(await single([bookRow()], invalid))).rejects.toMatchObject({code:'forecast_headers_invalid', fields:['total_quantity']});
    }
  });
  it('collects the distinct book values for its reference step', async () => {
    const bytes = await single([bookRow(), bookRow({ 1: 'PCS', 4: '25.11.23', 5: 'Other KPVED', 8: 'Pipes' }), bookRow({ 6: '12' })]);
    expect(await collectForecastBookValues(bytes, 2031)).toEqual({
      commodities: ['Valves', 'Pipes'], units: ['Piece', 'PCS'],
      kpved: [{ code: '001.02', name: 'Synthetic KPVED' }, { code: '25.11.23', name: 'Other KPVED' }], tnVed: ['0848199999', '12'],
    });
    await expect(collectForecastBookValues(await workbook([row()]), 2031)).rejects.toMatchObject({ code: 'forecast_headers_invalid' });
  });
  it('FC-05: flags likely operator, project and brand names without blocking the row', async () => {
    const match = sensitiveMatcher(['Synthetic Operator LLP']);
    expect(match('Valve for the KASHAGAN field')).toBe('Kashagan');
    expect(match('Spare parts per NCOC standard')).toBe('NCOC');
    expect(match('Works for synthetic operator llp')).toBe('Synthetic Operator LLP');
    expect(match('Shell and tube exchanger')).toBe('Shell');
    // Ordinary words and parts of words are not names.
    expect(match('shell and tube exchanger, chevron packing, total length')).toBeUndefined();
    expect(match('Tengizneft? no: TCOs and Enigma')).toBeUndefined();
    const bytes = await single([bookRow({ 10: 'Seal kit as Chevron specifies' }), bookRow({ 9: 'Lukoil spare' })]);
    const parsed = await stageForecastWorkbook(bytes, 2031, approved, false, []);
    expect(parsed.sensitiveMatches).toEqual([
      { rowNumber: 2, field: 'description', term: 'Chevron' }, { rowNumber: 3, field: 'subcommodity', term: 'Lukoil' },
    ]);
    expect(parsed.acceptedLines).toHaveLength(2);
  });
});

describe('IMBC № 8: selection PDF', () => {
  it.each([['kk','Сұраныс болжамы','СЭҚ ТН'],['ru','Прогноз спроса','ТН ВЭД'],['en','Demand forecast','HS']])('renders all selected pages in %s, preserves exact quantities and excludes staff fields', async (locale,title,hs) => {
    const { forecastSelectionPdf } = await import('../src/modules/forecast/selection-pdf.js');
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const row = (n:number) => ({id:String(n), commodity:{id:'1',name:'Category B'}, subcommodity:{id:null,name:'Valve '+n},
      description:'Selected item '+n, groups:[],sourceGroup:'B', kpvedCode:null,kpvedName:null,tnVedCode:'01',hasApprovedManufacturerClassification:false,
      unit:{id:'1',name:'kg'},totalQuantity:'123456789012345678.0001',fpalCode:'STAFF-ONLY'});
    const page=(offset:number)=>({edition:{id:'edition',publishedAt:'2026-12-09T00:00:00Z',horizonEndYear:2031},total:101,offset,limit:100,
      items:Array.from({length:Math.min(100,101-offset)},(_,i)=>row(i+offset+1))});
    const offsets:number[]=[];const chunks:Buffer[]=[];
    for await(const chunk of forecastSelectionPdf(page(0), async offset=>{offsets.push(offset);return page(offset);},locale,new AbortController().signal))chunks.push(chunk);
    const task=getDocument({data:Uint8Array.from(Buffer.concat(chunks)),useSystemFonts:true}); const pdf=await task.promise;
    try {
      let text='';for(let i=1;i<=pdf.numPages;i++)text+=(await (await pdf.getPage(i)).getTextContent()).items.map(item=>'str' in item?item.str:'').join(' ')+' ';
      expect(text).toContain(title);expect(text).toContain(hs+': 01');
      expect(offsets).toEqual([100]);expect(text.match(/Selected item \d+/g)).toHaveLength(101);
      expect(text).toContain('Selected item 101');expect(text).toContain('123456789012345678.0001');expect(text).not.toContain('STAFF-ONLY');
    }finally{await task.destroy();}
  });
});
