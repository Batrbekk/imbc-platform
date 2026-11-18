import { nativeContext, verifyNativeCohort } from './native-cohort.js';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { applyMigrations } from '../../src/database/migrator.js';
import { absentLegacyFixtureProcesses, MissingLegacyFixtureStorage } from './absent-file-cutover-fixture.js';
import { retireLegacyFileQueues } from '../../src/modules/files/legacy-file-queues.js';
import { reconcileLegacyFileStorage } from '../../src/modules/files/file-storage-reconciliation.js';
/** Verified disposable current_native fixture only. Real prepare/drain/observations/finalize, with honestly empty legacy private store. */
export async function prepareOperatorCooperationDatabase(pool: pg.Pool) {
  const u = new URL(process.env.TEST_DATABASE_URL!);
  if (u.hostname !== '127.0.0.1' || u.port !== String(nativeContext().port) || u.pathname !== '/imbc_auth_test')
    throw new Error('Verified disposable native cooperation fixture required');
  await verifyNativeCohort(pool);
  const folder = fileURLToPath(new URL('../../drizzle/', import.meta.url));
  await applyMigrations(pool, folder, undefined, {
    untilTag: '0032_file_cutover_prepare',
  });
  const drain = absentLegacyFixtureProcesses(pool);
  const queues = await retireLegacyFileQueues(pool, 'pgboss_auth_test', drain),
    storage = new MissingLegacyFixtureStorage();
  const observations = await reconcileLegacyFileStorage(pool, storage, {
    filesBucket: 'cooperation-empty-private',
    legacyBucket: 'cooperation-empty-legacy',
    drain,
  });
  await applyMigrations(pool, folder, undefined, {
    untilTag: '0036_operator_visits',
  });
  return { queues, observations, reads: storage.reads };
}
export async function migrateOperatorCooperation(pool: pg.Pool) {
  return applyMigrations(pool, fileURLToPath(new URL('../../drizzle/', import.meta.url)), undefined, {
    untilTag: '0037_operator_cooperation',
  });
}
