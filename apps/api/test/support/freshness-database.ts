import {fileURLToPath} from 'node:url';
import type pg from 'pg';
import {assertNativeTestUrl,nativeContext,verifyNativeCohort} from './native-cohort.js';
import {prepareOperatorVisitsDatabase,migrateOperatorVisits} from './operator-visits-database.js';
import {applyMigrations} from '../../src/database/migrator.js';
import {absentLegacyFixtureProcesses,MissingLegacyFixtureStorage} from './absent-file-cutover-fixture.js';
import {retireLegacyFileQueues} from '../../src/modules/files/legacy-file-queues.js';
import {reconcileLegacyFileStorage} from '../../src/modules/files/file-storage-reconciliation.js';
import {applyFreshnessGrants} from '../../src/database/freshness-grants.js';
/** This candidate tests exact0–37 followed by actual controlled candidate38 migrator/journal; no frozen prefix changes and no external owner fixture. */
export async function prepareFreshnessDatabase(pool:pg.Pool,mode:'current'|'smtp'='current',beforeExpand?:(pool:pg.Pool)=>Promise<void>) {
 assertNativeTestUrl(process.env.TEST_DATABASE_URL);if(nativeContext().mode!==mode)throw new Error('Freshness current disposable native cohort required');
 await verifyNativeCohort(pool,true);
 if(mode==='current'){await prepareOperatorVisitsDatabase(pool);await migrateOperatorVisits(pool);}
 else {
  const folder=fileURLToPath(new URL('../../drizzle/',import.meta.url));await applyMigrations(pool,folder,undefined,{untilTag:'0032_file_cutover_prepare'});
  const drain=absentLegacyFixtureProcesses(pool);await retireLegacyFileQueues(pool,'pgboss_auth_test',drain);
  await reconcileLegacyFileStorage(pool,new MissingLegacyFixtureStorage(),{filesBucket:'stage7-empty-private',legacyBucket:'stage7-empty-legacy',drain});
  await applyMigrations(pool,folder,undefined,{untilTag:'0036_operator_visits'});
 }
 await applyMigrations(pool,fileURLToPath(new URL('../../drizzle/',import.meta.url)),undefined,{untilTag:'0037_operator_cooperation'});

 if(beforeExpand)await beforeExpand(pool);
 const before=await pool.query("select hash from drizzle.__drizzle_migrations order by created_at");
 await applyMigrations(pool,fileURLToPath(new URL('../../drizzle/',import.meta.url)),undefined,{untilTag:'0038_quarterly_lifecycle'});
 const after=await pool.query("select hash from drizzle.__drizzle_migrations order by created_at");
 if(JSON.stringify(before.rows)!==JSON.stringify(after.rows.slice(0,before.rows.length))||after.rows.length!==before.rows.length+1) throw new Error('Only the exact candidate38 journal entry may append to unchanged0–37');
 return {journalEntries:after.rowCount,policyRows:(await pool.query('select count(*)::int n from policy_rule')).rows[0].n};
}
export async function grantFreshnessRole(pool:pg.Pool,role:string){const c=await pool.connect();try{await applyFreshnessGrants(c,role);}finally{c.release();}}
