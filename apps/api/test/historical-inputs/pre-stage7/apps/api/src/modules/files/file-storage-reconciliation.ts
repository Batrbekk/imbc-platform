import type pg from 'pg';
import { FileReadBudget, StoredContentCorrupt, verifyStoredContent } from './file-content.js';
import { detectMediaType } from './file-type.js';
import { ObjectStorageError, type ObjectStorage } from './object-storage.js';

/** Mandatory supervisor boundary: queue cancellation cannot prove a callback beyond COMMIT has stopped. */
export interface LegacyFileDrain { assertDrained(): Promise<void> }
export class LegacyFileDrainRequired extends Error { constructor() { super('Legacy file process and IO drain must be confirmed'); } }
const assertDrain = async (drain: LegacyFileDrain) => {
  try { await drain.assertDrained(); } catch { throw new LegacyFileDrainRequired(); }
};
type Result = 'verified' | 'missing' | 'checksum_mismatch' | 'size_mismatch' | 'type_unavailable' | 'storage_unavailable';
type Captured = {
  versionId: string; fileObjectId: string; originalRowHash: string;
  originalRow: { storage_key: string; byte_size: number; checksum: string; detected_media_type: string | null };
  fileObjectRow: { purpose: string };
};
type Observation = { result: Result; byteSize: number | null; checksum: string | null };

/** Controlled owner tool, never an application endpoint/provider. It reads private archive keys without publishing them. */
export async function reconcileLegacyFileStorage(
  pool: pg.Pool, storage: ObjectStorage,
  input: { filesBucket: string; legacyBucket: string; drain: LegacyFileDrain; budget?: FileReadBudget },
): Promise<{ checked: number; results: Record<Result, number> }> {
  const rows = (await pool.query<Captured>(`select version_id as "versionId",file_object_id as "fileObjectId",
    original_row_hash as "originalRowHash",original_row as "originalRow",file_object_row as "fileObjectRow"
    from file_scan_migration_archive order by version_id`)).rows;
  const results: Record<Result, number> = { verified: 0, missing: 0, checksum_mismatch: 0, size_mismatch: 0, type_unavailable: 0, storage_unavailable: 0 };
  const budget = input.budget ?? new FileReadBudget();
  if (rows.length) await assertDrain(input.drain);
  for (const row of rows) {
    await assertDrain(input.drain);
    let release: (() => void) | undefined, sourceBucket: string | null = null, observation: Observation;
    try {
      release = budget.acquire('controlled-file-reconciliation', Number(row.originalRow.byte_size));
      const target = await observe(storage, input.filesBucket, row);
      if (target.result === 'verified') observation = target;
      else if (target.result === 'storage_unavailable') observation = target;
      else {
        const source = await observe(storage, input.legacyBucket, row);
        if (source.result !== 'verified') observation = source.result === 'missing' && target.result !== 'missing' ? target : source;
        else {
          sourceBucket = input.legacyBucket;
          await assertDrain(input.drain);
          await storage.copy(input.legacyBucket, row.originalRow.storage_key, input.filesBucket);
          await assertDrain(input.drain);
          observation = await observe(storage, input.filesBucket, row);
        }
      }
    } catch (error) {
      if (error instanceof LegacyFileDrainRequired) throw error;
      // Missing/corruption are explicit observations; unknown transport failures never become missing or fake success.
      if (error instanceof StoredContentCorrupt) observation = corrupt(error);
      else observation = { result: 'storage_unavailable', byteSize: null, checksum: null };
    } finally { release?.(); }
    await assertDrain(input.drain);
    const client = await pool.connect();
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      // Captured owner/key/size/hash still name the same version before the immutable observation is recorded.
      const match = await client.query<{ valid: boolean }>(`select (to_jsonb(v)-'storage_verified_at')=a.original_row
        and to_jsonb(f)=a.file_object_row as valid from file_scan_migration_archive a
        join file_version v on v.id=a.version_id and v.file_object_id=a.file_object_id
        join file_object f on f.id=v.file_object_id where a.version_id=$1 and a.original_row_hash=$2
        for share of v,f`, [row.versionId, row.originalRowHash]);
      if (match.rows[0]?.valid !== true) throw new Error('Legacy storage version changed from archived provenance');
      await client.query(`insert into file_storage_reconciliation(version_id,original_row_hash,result,source_bucket,destination_bucket,
        observed_byte_size,observed_checksum,checked_at) values($1,$2,$3,$4,$5,$6,$7,clock_timestamp())`,
      [row.versionId, row.originalRowHash, observation.result, sourceBucket, input.filesBucket, observation.byteSize, observation.checksum]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK').catch(() => { broken = new Error('File reconciliation transaction outcome unavailable'); }); throw error; }
    finally { client.release(broken); }
    results[observation.result]++;
  }
  if (rows.length) {
    await assertDrain(input.drain);
    await pool.query("update file_cutover_state set legacy_drained_at=clock_timestamp() where id='073fe16' and phase='prepared'");
  }
  // The former source bytes are deliberately retained until final checked registration/operational cleanup.
  return { checked: rows.length, results };
}

async function observe(storage: ObjectStorage, bucket: string, row: Captured): Promise<Observation> {
  try {
    const expected = { byteSize: Number(row.originalRow.byte_size), checksum: row.originalRow.checksum };
    // Generated exports have their own content contract. The generic read does not impose an upload-type gate.
    const uploadedPurpose = row.fileObjectRow.purpose !== 'export';
    const body = await verifyStoredContent(storage, bucket, row.originalRow.storage_key, expected, uploadedPurpose);
    if (uploadedPurpose) {
      const detected = await detectMediaType(body!);
      if (!detected || detected !== row.originalRow.detected_media_type)
        return { result: 'type_unavailable', byteSize: expected.byteSize, checksum: expected.checksum };
    }
    return { result: 'verified', byteSize: expected.byteSize, checksum: expected.checksum };
  } catch (error) {
    if (error instanceof StoredContentCorrupt) return corrupt(error);
    if (error instanceof ObjectStorageError && error.missing) return { result: 'missing', byteSize: null, checksum: null };
    return { result: 'storage_unavailable', byteSize: null, checksum: null };
  }
}
const corrupt = (error: StoredContentCorrupt): Observation => ({
  result: error.kind === 'checksum' ? 'checksum_mismatch' : 'size_mismatch',
  byteSize: error.observedByteSize, checksum: error.observedChecksum,
});
