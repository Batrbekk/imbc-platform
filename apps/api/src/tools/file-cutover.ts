import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { z } from 'zod';
import { applyMigrations } from '../database/migrator.js';
import { databaseErrorSummary } from '../database/pg-errors.js';
import { DockerLegacyFileDrain } from '../modules/files/legacy-file-drain.js';
import { retireLegacyFileQueues } from '../modules/files/legacy-file-queues.js';
import { reconcileLegacyFileStorage } from '../modules/files/file-storage-reconciliation.js';
import { createS3Client, S3ObjectStorage } from '../modules/files/object-storage.js';

/** Controlled owner tool for one captured Docker cohort; never an application endpoint. */
export async function runFileCutover(phase: 'prepare'|'reconcile'|'final', containers: readonly string[], source: NodeJS.ProcessEnv) {
  const settings=z.object({FILE_CUTOVER_DATABASE_URL:z.url(),PGBOSS_SCHEMA:z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).default('pgboss')}).parse(source);
  const pool=new pg.Pool({connectionString:settings.FILE_CUTOVER_DATABASE_URL,max:2});
  const drain=new DockerLegacyFileDrain(containers),folder=fileURLToPath(new URL('../../drizzle',import.meta.url));
  try {
    if(phase==='prepare') {
      await drain.stopAndDrain();
      await applyMigrations(pool,folder,undefined,{untilTag:'0032_file_cutover_prepare'});
      const queues=await retireLegacyFileQueues(pool,settings.PGBOSS_SCHEMA,drain);
      return {phase,queues};
    }
    await drain.assertDrained();
    if(phase==='final') {
      await applyMigrations(pool,folder,undefined,{untilTag:'0033_file_cutover_final'});
      await drain.assertDrained();return {phase};
    }
    const storageSettings=z.object({S3_ENDPOINT:z.url(),S3_REGION:z.string().default('us-east-1'),S3_ACCESS_KEY:z.string().min(1),S3_SECRET_KEY:z.string().min(1),
      S3_BUCKET_FILES:z.string().min(1),FILE_CUTOVER_LEGACY_BUCKET:z.string().min(1)}).parse(source);
    const client=createS3Client({endpoint:storageSettings.S3_ENDPOINT,region:storageSettings.S3_REGION,accessKeyId:storageSettings.S3_ACCESS_KEY,secretAccessKey:storageSettings.S3_SECRET_KEY});
    try {
      await retireLegacyFileQueues(pool,settings.PGBOSS_SCHEMA,drain);
      const result=await reconcileLegacyFileStorage(pool,new S3ObjectStorage(client),{filesBucket:storageSettings.S3_BUCKET_FILES,legacyBucket:storageSettings.FILE_CUTOVER_LEGACY_BUCKET,drain});
      return {phase,...result};
    } finally {client.destroy()}
  }finally{await pool.end()}
}

// Command arguments contain only an explicit phase and captured container IDs, never credentials/keys.
if(process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1]) {
  const [phase,flag,list,...extra]=process.argv.slice(2);
  if(!['prepare','reconcile','final'].includes(phase??'')||flag!=='--containers'||!list||extra.length){
    process.stderr.write('Expected prepare|reconcile|final --containers exact-id[,exact-id]\n');process.exitCode=1;
  }else runFileCutover(phase as 'prepare'|'reconcile'|'final',list.split(','),process.env).then(
    result=>process.stdout.write(JSON.stringify(result)+'\n'),
    error=>{process.stderr.write(JSON.stringify(databaseErrorSummary(error)??{error:'file_cutover_failed'})+'\n');process.exitCode=1},
  );
}
