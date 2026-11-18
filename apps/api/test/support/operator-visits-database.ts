import { assertNativeTestUrl, nativeContext, verifyNativeCohort } from "./native-cohort.js";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { applyMigrations } from "../../src/database/migrator.js";
import {
  absentLegacyFixtureProcesses,
  MissingLegacyFixtureStorage,
} from "./absent-file-cutover-fixture.js";
import { retireLegacyFileQueues } from "../../src/modules/files/legacy-file-queues.js";
import { reconcileLegacyFileStorage } from "../../src/modules/files/file-storage-reconciliation.js";
/** Fresh captured current native cohort only. Real prepare/drain/observations/finalize, with honestly empty legacy private store. */
export async function prepareOperatorVisitsDatabase(pool: pg.Pool) {
  assertNativeTestUrl(process.env.TEST_DATABASE_URL);
  if (nativeContext().mode !== "current")
    throw new Error("Visits require the current verified disposable native cohort");
  await verifyNativeCohort(pool, true);
  const folder = fileURLToPath(new URL("../../drizzle/", import.meta.url));
  await applyMigrations(pool, folder, undefined, {
    untilTag: "0032_file_cutover_prepare",
  });
  const drain = absentLegacyFixtureProcesses(pool);
  const queues = await retireLegacyFileQueues(pool, "pgboss_auth_test", drain),
    storage = new MissingLegacyFixtureStorage();
  const observations = await reconcileLegacyFileStorage(pool, storage, {
    filesBucket: "visits-empty-private",
    legacyBucket: "visits-empty-legacy",
    drain,
  });
  await applyMigrations(pool, folder, undefined, {
    untilTag: "0035_operator_notes",
  });
  return { queues, observations, reads: storage.reads };
}
export async function migrateOperatorVisits(pool: pg.Pool) {
  assertNativeTestUrl(process.env.TEST_DATABASE_URL);
  if (nativeContext().mode !== "current")
    throw new Error("Visits require the current verified disposable native cohort");
  await verifyNativeCohort(pool, true);
  return applyMigrations(
    pool,
    fileURLToPath(new URL("../../drizzle/", import.meta.url)),
    undefined,
    { untilTag: "0036_operator_visits" },
  );
}
