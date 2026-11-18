import {fileURLToPath} from 'node:url';
import type pg from 'pg';
import {applyMigrations} from '../../src/database/migrator.js';
/** Exact real post34→35 boundary; no disposable draft numbering or altered historical SQL. */
export async function migrateOperatorNotesDraft(pool:pg.Pool,withNotes=true):Promise<void>{
 const source=fileURLToPath(new URL('../../drizzle/',import.meta.url));
 await applyMigrations(pool,source,undefined,{untilTag:withNotes?'0035_operator_notes':'0034_agar_cdp_records'});
}
