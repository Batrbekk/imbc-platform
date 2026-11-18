import type pg from 'pg';
import { LegacyFileDrainRequired, type LegacyFileDrain } from './file-storage-reconciliation.js';

export const LEGACY_FILE_QUEUES = ['scan-file','file-scan','file-scan-sweep'] as const;
const drain = async (proof: LegacyFileDrain) => { try { await proof.assertDrained(); } catch { throw new LegacyFileDrainRequired(); } };
/** Owner-only controlled release operation. Preserve full rows before the real PgBoss delete_queue function. */
export async function retireLegacyFileQueues(pool: pg.Pool, schema: string, proof: LegacyFileDrain): Promise<{ archived: number; retired: number }> {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Invalid queue schema');
  await drain(proof);
  const client = await pool.connect(); let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    await client.query("select pg_advisory_xact_lock(7301611, 7)");
    const phase = (await client.query("select phase from file_cutover_state where id='073fe16' for update")).rows[0]?.phase;
    if (phase !== 'prepared') throw new Error('Queue retirement requires exact prepared cutover');
    const present = (await client.query('select to_regclass($1) as queue', [schema + '.queue'])).rows[0]?.queue;
    let archived = 0, retired = 0;
    if (present) {
      for (const table of ['queue','schedule','job'] as const) {
        const result = await client.query(`insert into file_scan_queue_archive(schema_name,queue_name,object_kind,object_id,original_row,original_row_hash)
          select $1,row.name,$2,${table === 'job' ? 'row.id::text' : 'row.name'},to_jsonb(row),
            encode(sha256(convert_to(to_jsonb(row)::text,'UTF8')),'hex')
          from "${schema}".${table} row where row.name=any($3::text[])
          on conflict do nothing`, [schema,table,LEGACY_FILE_QUEUES]);
        archived += result.rowCount ?? 0;
      }
      await drain(proof);
      for (const name of LEGACY_FILE_QUEUES) {
        const exists = (await client.query(`select 1 from "${schema}".queue where name=$1`, [name])).rowCount;
        if (exists) { await client.query(`select "${schema}".delete_queue($1)`, [name]); retired++; }
      }
      for (const table of ['queue','schedule','job'] as const)
        if ((await client.query(`select 1 from "${schema}".${table} where name=any($1::text[]) limit 1`, [LEGACY_FILE_QUEUES])).rowCount)
          throw new Error('Legacy file queue retirement incomplete');
    }
    await drain(proof);
    await client.query("update file_cutover_state set legacy_queues_retired_at=clock_timestamp() where id='073fe16'");
    await client.query('COMMIT'); return { archived, retired };
  } catch (error) { await client.query('ROLLBACK').catch(() => { broken = new Error('Queue retirement outcome unavailable'); }); throw error; }
  finally { client.release(broken); }
}
