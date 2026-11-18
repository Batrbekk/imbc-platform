import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { applyMigrations, type MigrationBound } from '../../src/database/migrator.js';
import { retireLegacyFileQueues } from '../../src/modules/files/legacy-file-queues.js';
import { reconcileLegacyFileStorage } from '../../src/modules/files/file-storage-reconciliation.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './absent-file-cutover-fixture.js';
import { verifyNativeCohort } from './native-cohort.js';

const folder = fileURLToPath(new URL('../../drizzle/', import.meta.url));
export const REQUESTS_RELEASE_ONE_BOUND = { untilTag: '0043_file_publication_pending' } as const;

export async function prepareOperatorRequestsDatabase(pool: pg.Pool) {
  await verifyNativeCohort(pool);
  await applyMigrations(pool, folder, undefined, {
    untilTag: '0032_file_cutover_prepare',
  });
  const drain = absentLegacyFixtureProcesses(pool);
  await retireLegacyFileQueues(pool, 'pgboss_auth_test', drain);
  const storage = new MissingLegacyFixtureStorage();
  await reconcileLegacyFileStorage(pool, storage, {
    filesBucket: 'requests-empty-private',
    legacyBucket: 'requests-empty-legacy',
    drain,
  });
  await applyMigrations(pool, folder, undefined, {
    untilTag: '0037_operator_cooperation',
  });
}

/** Keep the pre-Requests rows and use the release migrator, optionally to prove a historical boundary. */
export async function migrateOperatorRequests(pool: pg.Pool, bound?: MigrationBound) {
  await verifyNativeCohort(pool);
  await applyMigrations(pool, folder, undefined, bound);
}
