import { nativeContext } from './support/native-cohort.js';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgBoss } from 'pg-boss';
import type { Database } from '../src/database/database.module.js';
import { AuditService } from '../src/common/audit.service.js';
import { FileScanJob } from './legacy-scan-runtime/file-scan.job.js';
import { retireLegacyFileQueues } from '../src/modules/files/legacy-file-queues.js';
import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../src/database/migrator.js';
import { applyAppRoleGrants } from '../src/database/app-role.js';
import { applyFileCutoverGrants } from '../src/database/file-cutover-grants.js';
import { reconcileLegacyFileStorage, LegacyFileDrainRequired } from '../src/modules/files/file-storage-reconciliation.js';
import { ObjectStorageError, type ObjectStorage } from '../src/modules/files/object-storage.js';
import { openTestPool, resetDatabase } from './support/database.js';

const folder = fileURLToPath(new URL('../drizzle', import.meta.url));
const through = (pool: pg.Pool, untilTag: string) => applyMigrations(pool, folder, undefined, { untilTag });
class LeaseProof {
  active=0;
  async assertDrained(){ if(this.active!==0)throw new Error('Actual old callback/IO is still active'); }
  async track<T>(run:()=>Promise<T>):Promise<T>{this.active++;try{return await run()}finally{this.active--}}
}
const absentLegacy = new LeaseProof();
class Bytes implements ObjectStorage {
  data = new Map<string, Buffer>(); fail = false;
  async put(bucket: string, key: string, bytes: Buffer) { this.data.set(bucket + '/' + key, Buffer.from(bytes)); }
  async get(bucket: string, key: string) {
    if (this.fail) throw new ObjectStorageError('get', 'TimeoutError');
    const bytes = this.data.get(bucket + '/' + key);
    if (!bytes) throw new ObjectStorageError('get', 'NoSuchKey');
    return Readable.from(Buffer.from(bytes));
  }
  async copy(from: string, key: string, to: string) { const bytes = this.data.get(from + '/' + key); if (!bytes) throw new ObjectStorageError('copy', 'NoSuchKey'); this.data.set(to + '/' + key, Buffer.from(bytes)); }
  async remove(bucket: string, key: string) { this.data.delete(bucket + '/' + key); }
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('073fe16 actual bounded shared migrator/archive/storage cutover', () => {
  let pool: pg.Pool;
  beforeAll(() => { if (new URL(process.env.TEST_DATABASE_URL!).port !== String(nativeContext().port)) throw new Error('Verified disposable native database required'); pool = openTestPool(); });
  beforeEach(() => resetDatabase(pool));
  afterAll(() => pool?.end());
  const legacy = async (states: string[], prepare=true) => {
    await through(pool, '0031_canonical_imbc_records');
    const org = (await pool.query("insert into organizations(name,type) values('Cutover fixture','manufacturer') returning id")).rows[0].id;
    const body = Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n'), checksum = createHash('sha256').update(body).digest('hex');
    const rows = [] as { id: string; key: string; state: string }[];
    for (const state of states) {
      const object = (await pool.query("insert into file_object(organization_id,purpose,data_class) values($1,'document_file','b_manufacturer') returning id", [org])).rows[0].id;
      const key = randomUUID(), row = (await pool.query(`insert into file_version(file_object_id,version_number,original_name,byte_size,
        declared_media_type,detected_media_type,checksum,storage_key,scan_state,rejection_reason)
        values($1,1,'original.pdf',$2,'application/pdf','application/pdf',$3,$4,$5,$6) returning id`,
      [object, body.length, checksum, key, state, state === 'rejected' ? 'malware' : null])).rows[0]; rows.push({ ...row, key, state });
    }
    const original = (await pool.query('select id,to_jsonb(v) as row from file_version v order by id')).rows;
    if(prepare)await through(pool, '0032_file_cutover_prepare'); return { rows, body, checksum, original };
  };
  const recordRetirement = () => retireLegacyFileQueues(pool,'pgboss_auth_test',absentLegacy);

  it('fresh bounded33 shared migration completes without external storage and all active scan columns/types are absent', async () => {
    await through(pool, '0033_file_cutover_final'); await through(pool, '0033_file_cutover_final');
    expect((await pool.query("select phase from file_cutover_state")).rows[0].phase).toBe('finalized');
    expect((await pool.query("select column_name from information_schema.columns where table_name='file_version' and column_name in ('scan_state','scanned_at','rejection_reason')")).rows).toHaveLength(0);
    expect((await pool.query("select to_regtype('scan_state') as scan,to_regtype('file_rejection_reason') as reason")).rows[0]).toEqual({ scan: null, reason: null });
    expect((await pool.query("select count(*)::int n from drizzle.__drizzle_migrations")).rows[0].n).toBe(34);
    await expect(through(pool, '0032_file_cutover_prepare')).rejects.toThrow('exceeds requested migration bound');
    await expect(through(pool, 'untrusted/path')).rejects.toThrow('Invalid migration bound');
    await expect(through(pool, '9999_unknown')).rejects.toThrow('Unknown migration bound');
  });
  it('prepare stops at the same hash/journal boundary and final atomically refuses incomplete or transient legacy observations', async () => {
    const fixture = await legacy(['passed']);
    expect((await pool.query("select count(*)::int n from drizzle.__drizzle_migrations")).rows[0].n).toBe(33);
    await expect(applyMigrations(pool, folder)).rejects.toMatchObject({ cause: { code: '23514' } });
    expect((await pool.query("select scan_state from file_version where id=$1", [fixture.rows[0]!.id])).rows[0].scan_state).toBe('passed');
    const bytes = new Bytes(); bytes.fail = true; await recordRetirement();
    const result = await reconcileLegacyFileStorage(pool, bytes, { filesBucket: 'files', legacyBucket: 'old-private', drain: absentLegacy });
    expect(result.results.storage_unavailable).toBe(1);
    await expect(applyMigrations(pool, folder)).rejects.toMatchObject({ cause: { code: '23514' } });
    bytes.fail = false; await bytes.put('files', fixture.rows[0]!.key, fixture.body);
    await reconcileLegacyFileStorage(pool, bytes, { filesBucket: 'files', legacyBucket: 'old-private', drain: absentLegacy });
    await applyMigrations(pool, folder); expect((await pool.query('select file_content_available($1) available', [fixture.rows[0]!.id])).rows[0].available).toBe(true);
  });
  it('actual checked bytes preserve passed/pending/rejected history without fake scan success or source deletion', async () => {
    const fixture = await legacy(['passed', 'pending', 'rejected']), bytes = new Bytes();
    await bytes.put('files', fixture.rows[0]!.key, fixture.body); await bytes.put('old-private', fixture.rows[1]!.key, fixture.body); await recordRetirement();
    const result = await reconcileLegacyFileStorage(pool, bytes, { filesBucket: 'files', legacyBucket: 'old-private', drain: absentLegacy });
    expect(result.results).toMatchObject({ verified: 2, missing: 1 });
    expect(bytes.data.has('old-private/' + fixture.rows[1]!.key)).toBe(true);
    await applyMigrations(pool, folder); await applyMigrations(pool, folder);
    expect((await pool.query('select original_row as row from file_scan_migration_archive order by version_id')).rows).toEqual(fixture.original.map(row => ({ row: row.row })));
    for (const [index, row] of fixture.rows.entries()) expect((await pool.query('select file_content_available($1) available', [row.id])).rows[0].available).toBe(index < 2);
    expect((await pool.query("select count(*)::int n from audit_entries where action='file.scan_rejected'")).rows[0].n).toBe(0);
    await expect(pool.query("update file_scan_migration_archive set original_scan_state='passed'")).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query("delete from file_storage_reconciliation")).rejects.toMatchObject({ code: '23514' });
  });
  it('lost destination-copy acknowledgment preserves both bytes, blocks final and resumes by complete destination verification',async()=>{
    const fixture=await legacy(['pending']),bytes=new Bytes();await bytes.put('old-private',fixture.rows[0]!.key,fixture.body);await recordRetirement();
    const original=bytes.copy.bind(bytes);bytes.copy=async(from,key,to)=>{await original(from,key,to);throw new ObjectStorageError('copy','LostAck')};
    const interrupted=await reconcileLegacyFileStorage(pool,bytes,{filesBucket:'files',legacyBucket:'old-private',drain:absentLegacy});expect(interrupted.results.storage_unavailable).toBe(1);
    expect(bytes.data.has('files/'+fixture.rows[0]!.key)).toBe(true);expect(bytes.data.has('old-private/'+fixture.rows[0]!.key)).toBe(true);
    await expect(applyMigrations(pool,folder)).rejects.toMatchObject({cause:{code:'23514'}});
    bytes.copy=async()=>{throw new Error('Already correct destination must not be recopied')};const resumed=await reconcileLegacyFileStorage(pool,bytes,{filesBucket:'files',legacyBucket:'old-private',drain:absentLegacy});expect(resumed.results.verified).toBe(1);
    await applyMigrations(pool,folder);expect((await pool.query('select file_content_available($1)available',[fixture.rows[0]!.id])).rows[0].available).toBe(true);
    expect(bytes.data.has('old-private/'+fixture.rows[0]!.key)).toBe(true);
  });
  it('a successful observation for different current key or owner cannot satisfy final provenance coverage',async()=>{
    const fixture=await legacy(['passed']),bytes=new Bytes();await bytes.put('files',fixture.rows[0]!.key,fixture.body);await recordRetirement();
    await reconcileLegacyFileStorage(pool,bytes,{filesBucket:'files',legacyBucket:'old-private',drain:absentLegacy});
    await pool.query('update file_version set storage_key=$2 where id=$1',[fixture.rows[0]!.id,randomUUID()]);
    await expect(applyMigrations(pool,folder)).rejects.toMatchObject({cause:{code:'23514'}});
    expect((await pool.query('select phase from file_cutover_state')).rows[0].phase).toBe('prepared');
    await pool.query('update file_version set storage_key=$2 where id=$1',[fixture.rows[0]!.id,fixture.rows[0]!.key]);
    const object=(await pool.query('select file_object_id from file_version where id=$1',[fixture.rows[0]!.id])).rows[0].file_object_id;
    await pool.query('update file_object set purge_requested_at=clock_timestamp() where id=$1',[object]);
    await expect(applyMigrations(pool,folder)).rejects.toMatchObject({cause:{code:'23514'}});
    expect((await pool.query('select phase from file_cutover_state')).rows[0].phase).toBe('prepared'); // Purge claims are irreversible; do not bypass the original guard.
  });
  it('mandatory supervisor drain refusal cannot become a storage outcome or perform any transfer', async () => {
    const fixture = await legacy(['pending']), bytes = new Bytes(); await bytes.put('old-private', fixture.rows[0]!.key, fixture.body);
    await expect(reconcileLegacyFileStorage(pool, bytes, { filesBucket: 'files', legacyBucket: 'old-private', drain: { assertDrained: async () => { throw new Error('Actual legacy callback still live'); } } })).rejects.toBeInstanceOf(LegacyFileDrainRequired);
    expect(bytes.data.has('files/' + fixture.rows[0]!.key)).toBe(false);
    expect((await pool.query('select count(*)::int n from file_storage_reconciliation')).rows[0].n).toBe(0);
  });
  it('exact archive checksum/size guard and real restricted-role privileges refuse fabricated coverage/old scanner writes', async () => {
    const fixture = await legacy(['pending']), archive = (await pool.query('select original_row_hash from file_scan_migration_archive')).rows[0];
    for (const [id, hash, size, checksum] of [[randomUUID(), archive.original_row_hash, fixture.body.length, fixture.checksum],
      [fixture.rows[0]!.id, 'a'.repeat(64), fixture.body.length, fixture.checksum], [fixture.rows[0]!.id, archive.original_row_hash, fixture.body.length + 1, fixture.checksum]] as const)
      await expect(pool.query(`insert into file_storage_reconciliation(version_id,original_row_hash,result,destination_bucket,observed_byte_size,observed_checksum,checked_at)
        values($1,$2,'verified','files',$3,$4,clock_timestamp())`, [id, hash, size, checksum])).rejects.toMatchObject({ code: '23514' });
    const role = 'imbc_cutover_' + randomUUID().replaceAll('-', ''), password = randomUUID(); let restricted: pg.Pool | undefined;
    try {
      await pool.query(`create role ${pg.escapeIdentifier(role)} login password ${pg.escapeLiteral(password)}`); await applyAppRoleGrants(pool, role);
      const client = await pool.connect(); try { await client.query('begin'); await applyFileCutoverGrants(client, role); await client.query('commit'); } finally { client.release(); }
      const url = new URL(process.env.TEST_DATABASE_URL!); url.username = role; url.password = password; restricted = new pg.Pool({ connectionString: url.href });
      await expect(restricted.query('select * from file_scan_migration_archive')).rejects.toMatchObject({ code: '42501' });
      await expect(restricted.query("update file_version set scan_state='passed' where id=$1", [fixture.rows[0]!.id])).rejects.toMatchObject({ code: '42501' });
      await expect(restricted.query('update file_version set storage_verified_at=clock_timestamp()')).rejects.toMatchObject({ code: '42501' });
      await expect(restricted.query("update file_cutover_state set legacy_drained_at=clock_timestamp()")).rejects.toMatchObject({ code: '42501' });
    } finally { await restricted?.end(); await pool.query(`drop owned by ${pg.escapeIdentifier(role)}`); await pool.query(`drop role ${pg.escapeIdentifier(role)}`); }
  });
  for(const clean of [true,false])it('actual old '+(clean?'passed':'rejected')+' callback paused AFTER real decision COMMIT before destructive IO blocks transfer/retirement/final',async()=>{
    const fixture=await legacy(['pending'],false), bytes=new Bytes(), proof=new LeaseProof();
    await bytes.put('files',fixture.rows[0]!.key,fixture.body);await bytes.put('old-private',fixture.rows[0]!.key,fixture.body);
    const boss=new PgBoss({connectionString:process.env.TEST_DATABASE_URL!,schema:'pgboss_auth_test',supervise:false,schedule:false});
    await boss.start();await boss.createQueue('file-scan');await boss.createQueue('file-scan-sweep');
    await boss.send('file-scan',{fileVersionId:fixture.rows[0]!.id});await boss.schedule('file-scan-sweep','*/15 * * * *');
    let entered!:()=>void,release!:()=>void;const barrier=new Promise<void>(resolve=>{entered=resolve}),wait=new Promise<void>(resolve=>{release=resolve});
    const remove=bytes.remove.bind(bytes);let paused=false;
    bytes.remove=async(bucket,key)=>{if(!paused){paused=true;entered();await wait}await remove(bucket,key)};
    const database=drizzle(pool) as Database;
    const scanner=new FileScanJob(database,bytes,{scan:async body=>{for await(const _chunk of body){}return clean?{clean:true}:{clean:false,signature:'Legacy-Fixed-Signature'}}},
      {S3_BUCKET_QUARANTINE:'old-private',S3_BUCKET_FILES:'files'},new AuditService(database),boss,{});
    const running=proof.track(()=>scanner.run({fileVersionId:fixture.rows[0]!.id}));
    try{
      await barrier;
      // This is past the real PostgreSQL COMMIT; a queue cancel or the future column fence cannot abort discard.
      expect((await pool.query('select scan_state from file_version where id=$1',[fixture.rows[0]!.id])).rows[0].scan_state).toBe(clean?'passed':'rejected');
      await through(pool,'0032_file_cutover_prepare');
      await expect(reconcileLegacyFileStorage(pool,bytes,{filesBucket:'files',legacyBucket:'old-private',drain:proof})).rejects.toBeInstanceOf(LegacyFileDrainRequired);
      await expect(retireLegacyFileQueues(pool,'pgboss_auth_test',proof)).rejects.toBeInstanceOf(LegacyFileDrainRequired);
      await expect(applyMigrations(pool,folder)).rejects.toMatchObject({cause:{code:'23514'}});
      expect((await pool.query('select count(*)::int n from file_storage_reconciliation')).rows[0].n).toBe(0);
      expect(bytes.data.has('files/'+fixture.rows[0]!.key)).toBe(true);
      release();expect(await running).toBe(clean?'passed':'rejected');await boss.stop({graceful:true});
      const originalQueues=(await pool.query("select count(*)::int n from pgboss_auth_test.queue where name in ('file-scan','file-scan-sweep')")).rows[0].n;
      const retirement=await retireLegacyFileQueues(pool,'pgboss_auth_test',proof);expect(retirement.retired).toBe(originalQueues);expect(retirement.archived).toBeGreaterThanOrEqual(4);
      const result=await reconcileLegacyFileStorage(pool,bytes,{filesBucket:'files',legacyBucket:'old-private',drain:proof});expect(result.results[clean?'verified':'missing']).toBe(1);
      await applyMigrations(pool,folder);
      expect((await pool.query('select file_content_available($1) available',[fixture.rows[0]!.id])).rows[0].available).toBe(clean);
      expect((await pool.query('select original_scan_state from file_scan_migration_archive')).rows[0].original_scan_state).toBe(clean?'passed':'rejected');
      await expect(pool.query('delete from file_scan_queue_archive')).rejects.toMatchObject({code:'23514'});
    }finally{release();await running.catch(()=>undefined);await boss.stop({graceful:true});}
  });

});
