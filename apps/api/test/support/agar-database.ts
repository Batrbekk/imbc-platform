import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { applyMigrations } from '../../src/database/migrator.js';
export async function migrateAgarDraft(pool:pg.Pool,withAgar=true):Promise<void>{
 await applyMigrations(pool,fileURLToPath(new URL('../../drizzle/',import.meta.url)),undefined,{untilTag:withAgar?'0034_agar_cdp_records':'0033_file_cutover_final'});
}
