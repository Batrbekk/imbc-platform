import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readRoster } from '../src/database/agar-roster-import.js';

const header = 'bin,year,status,source';
const line = '000000000001,2026,under_assessment,"decision, ""42"""';

// OPR-04: report physical spreadsheet locations, without exposing the input text or the database identity.
describe('owner AGAR roster input', () => {
  it('keeps physical line numbers after empty rows and Excel empty columns', async () => {
    const rows = await readRoster(Buffer.from(['', header, '', ',,,', line].join('\r\n')));
    expect(rows).toEqual([
      { row: 5, bin: '000000000001', year: 2026, status: 'under_assessment', source: 'decision, "42"' },
    ]);
  });
  it.each([
    [line, 'duplicate_bin_year'],
    ['not a BIN,2026,ceased,decision', 'invalid_row'],
    ['000000000002,2026,ceased,"incomplete', 'invalid_csv'],
    ['000000000002,2026,ceased,"private\nreference"', 'invalid_csv'],
  ])('locates errors after previously valid input', async (invalid, reason) => {
    await expect(readRoster(Buffer.from([header, '', line, ',,,', invalid].join('\n')))).rejects.toMatchObject({
      reason,
      row: 5,
    });
  });
  it.each(['bin;year;status;source', '"БИН";"год";"статус";"источник"'])(
    'recognizes a semicolon header',
    async (first) => {
      await expect(readRoster(Buffer.from('\n' + first + '\n'))).rejects.toMatchObject({
        reason: 'use_comma_delimiter',
        row: 2,
      });
    },
  );
  it('runs the actual --apply CLI through a filesystem symlink and rejects an empty input', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agar-cli-link-'));
    try {
      const alias = join(dir, 'owner-import.ts'),
        input = join(dir, 'empty.csv');
      symlinkSync(fileURLToPath(new URL('../src/database/agar-roster-import.ts', import.meta.url)), alias);
      writeFileSync(input, '');
      const child = spawnSync(process.execPath, [alias, '--apply', '--database', 'synthetic', input], {
        encoding: 'utf8',
      });
      expect(child.status).toBe(2);
      expect(JSON.parse(child.stdout)).toEqual({ applied: false, error: 'file_size' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('rejects an unsupported CLI runtime before opening the input or connecting', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agar-node-version-'));
    try {
      const preload = join(dir, 'version.mjs');
      writeFileSync(preload, "Object.defineProperty(process.versions,'node',{value:'20.18.0'});");
      const tool = fileURLToPath(new URL('../src/database/agar-roster-import.ts', import.meta.url));
      const child = spawnSync(
        process.execPath,
        ['--import', pathToFileURL(preload).href, tool, '--check', '--database', 'synthetic', join(dir, 'absent.csv')],
        { encoding: 'utf8' },
      );
      expect(child.status).toBe(2);
      expect(JSON.parse(child.stdout)).toMatchObject({ applied: false, error: 'unsupported_node_version' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
