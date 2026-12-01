import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  applyTestPublication,
  planTestPublication,
  revertTestPublication,
} from './modules/initial-import/test-publication.js';

export const TEST_PUBLISH_MODES = ['plan', 'apply', 'revert'] as const;
export type TestPublishMode = (typeof TEST_PUBLISH_MODES)[number];
export const TEST_PUBLISH_USAGE = 'Expected: plan | apply | revert (DATABASE_URL required)';

/** Exactly one mode; nothing else is accepted, so a typo never reaches the database. */
export function parseTestPublishMode(args: readonly string[]): TestPublishMode {
  const [mode] = args;
  if (args.length !== 1 || !(TEST_PUBLISH_MODES as readonly string[]).includes(mode!))
    throw new Error(TEST_PUBLISH_USAGE);
  return mode as TestPublishMode;
}

/**
 * One-off stand command (MIG-09/10, owner's decision of 01.12.2026): publish the initial import's drafts for acceptance
 * testing and revert them before the real launch. `plan` only reads. Output is numbers only: no BIN, name or value.
 * No mail, notification, queue job or news item is created (modules/initial-import/test-publication.ts).
 */
export async function testPublishImportedCli(args: readonly string[], env: NodeJS.ProcessEnv = process.env) {
  const mode = parseTestPublishMode(args);
  if (!env.DATABASE_URL) throw new Error(TEST_PUBLISH_USAGE);
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
  try {
    if (mode === 'plan') return await planTestPublication(pool);
    if (mode === 'apply') return await applyTestPublication(pool);
    return await revertTestPublication(pool);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await testPublishImportedCli(process.argv.slice(2)), null, 1));
  } catch (error) {
    // Profile data and connection details are withheld; only our own fixed message is printed.
    console.error(
      error instanceof Error && error.message === TEST_PUBLISH_USAGE
        ? error.message
        : 'Test publication command failed. Profile data and connection details withheld.',
    );
    process.exitCode = 1;
  }
}
