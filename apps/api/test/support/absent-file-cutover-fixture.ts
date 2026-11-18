import type pg from 'pg';
import type { LegacyFileDrain } from '../../src/modules/files/file-storage-reconciliation.js';
import { ObjectStorageError, type ObjectStorage } from '../../src/modules/files/object-storage.js';

/** These two migration suites never instantiate a legacy worker, scanner or callback.
 * This proof is limited to their reset disposable DB/empty fixture storage, not an operational supervisor proof.
 * It intentionally performs no migration, queue-state UPDATE or reconciliation-row INSERT itself. */
export function absentLegacyFixtureProcesses(pool: pg.Pool): LegacyFileDrain {
  return {
    async assertDrained() {
      const { rows } = await pool.query<{ schema: string | null }>(
        "select to_regnamespace('pgboss')::text as schema union all select to_regnamespace('pgboss_auth_test')::text",
      );
      // resetDatabase removed both queue schemas before these suites created any PgBoss instance.
      if (rows.some((row) => row.schema !== null))
        throw new Error('Absence proof requires the fixture to have no legacy worker/queue process');
    },
  };
}

/** Actual private fixture store contains no byte objects: reads observe NoSuchKey, never invented success.
 * All legacy DB file rows came from metadata-only seedProfileGraph and have no physical byte fixture. */
export class MissingLegacyFixtureStorage implements ObjectStorage {
  readonly reads: { bucket: string; key: string }[] = [];
  async put(): Promise<void> { throw new Error('The migration absence fixture must not register bytes'); }
  async get(bucket: string, key: string): Promise<never> {
    this.reads.push({ bucket, key });
    throw new ObjectStorageError('get', 'NoSuchKey');
  }
  async copy(): Promise<void> { throw new Error('Missing fixture bytes cannot be copied'); }
  async remove(): Promise<void> { throw new Error('The migration fixture never purges bytes'); }
}
