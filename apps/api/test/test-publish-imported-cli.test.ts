import { describe, expect, it } from 'vitest';
import {
  parseTestPublishMode,
  testPublishImportedCli,
  TEST_PUBLISH_MODES,
  TEST_PUBLISH_USAGE,
} from '../src/test-publish-imported-cli.js';

// MIG-09/10, owner's decision 01.12.2026: the one-off stand command accepts exactly one of three modes.
describe('test-publish-imported: разбор режима', () => {
  it('принимает ровно plan, apply и revert', () => {
    expect(TEST_PUBLISH_MODES).toEqual(['plan', 'apply', 'revert']);
    for (const mode of TEST_PUBLISH_MODES) expect(parseTestPublishMode([mode])).toBe(mode);
  });

  it('отказывает без режима, с лишним аргументом, в другом регистре и с опечаткой', () => {
    for (const args of [
      [],
      ['plan', 'apply'],
      ['apply', '--force'],
      ['PLAN'],
      ['Apply'],
      ['aply'],
      ['dry-run'],
      [''],
      [' plan'],
    ])
      expect(() => parseTestPublishMode(args)).toThrow(TEST_PUBLISH_USAGE);
  });

  it('без DATABASE_URL ничего не открывает и печатает только подсказку', async () => {
    for (const mode of TEST_PUBLISH_MODES)
      await expect(testPublishImportedCli([mode], {})).rejects.toThrow(TEST_PUBLISH_USAGE);
    await expect(
      testPublishImportedCli(['revert', 'now'], { DATABASE_URL: 'postgres://invalid.invalid/x' }),
    ).rejects.toThrow(TEST_PUBLISH_USAGE);
  });
});
