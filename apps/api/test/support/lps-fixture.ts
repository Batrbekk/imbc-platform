import type pg from 'pg';
import { verifyNativeCohort } from './native-cohort.js';

/** Start the next case with an empty live register, preserving prior fixture history and source links. */
export async function archiveLpsFixtureRows(
  pool: pg.Pool,
  actorId: string,
  fixtureCreatorIds: readonly string[],
): Promise<void> {
  await verifyNativeCohort(pool);
  const client = await pool.connect();
  try {
    await client.query('begin');
    // Applied import migrations retain references and history for these entities. Archive active
    // entries before companies, using the same deletion state as the LPS service.
    for (const table of ['lps_entry', 'lps_company']) {
      await client.query(
        `update ${table} set deleted_at=now(), deleted_by=$1, updated_at=now(), updated_by=$1
         where deleted_at is null and created_by=any($2::uuid[])`,
        [actorId, fixtureCreatorIds],
      );
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}
