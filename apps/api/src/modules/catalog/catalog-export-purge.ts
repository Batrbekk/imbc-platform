import {sql} from 'drizzle-orm';
import type {Database} from '../../database/database.module.js';
import {boundLockWaits} from '../../database/lock-waits.js';
/** Existing subscription receipts retain history. Only proven expired objects in the dedicated export bucket are removed. */
export async function purgeLegacyCatalogExports(db:Database,exportBucket:string,filesBucket:string,
 remove:(bucket:string,key:string)=>Promise<void>,limit=100):Promise<{purged:number;skipped:number;failed:number}>{
 const result={purged:0,skipped:0,failed:0};
 if(!exportBucket||exportBucket===filesBucket)return result;
 const candidates=(await db.execute<{id:string}>(sql`select id from export_files where expires_at<=current_timestamp and object_key is not null order by expires_at,id limit ${Math.min(Math.max(limit,1),1000)}`)).rows;
 for(const {id}of candidates){
  try{const outcome=await db.transaction(async raw=>{const tx=raw as unknown as Database;await boundLockWaits(tx);
   const receipt=(await tx.execute<{bucket:string|null;key:string|null}>(sql`select bucket,object_key as key from export_files where id=${id} and expires_at<=current_timestamp and object_key is not null for update skip locked`)).rows[0];
   if(!receipt?.key||receipt.bucket!==exportBucket)return 'skipped';
   // A legacy key that is also claimed by a business version or an unexpired export is quarantined rather than deleted.
   if((await tx.execute(sql`select 1 from file_version where storage_key=${receipt.key} limit 1`)).rowCount||
      (await tx.execute(sql`select 1 from export_files where id<>${id} and bucket=${receipt.bucket} and object_key=${receipt.key} and expires_at>current_timestamp limit 1`)).rowCount)return 'skipped';
   await remove(receipt.bucket,receipt.key);
   await tx.execute(sql`update export_files set object_key=null,bucket=null where id=${id} and bucket=${receipt.bucket} and object_key=${receipt.key} and expires_at<=current_timestamp`);
   return 'purged';
  });result[outcome]++;}catch{result.failed++;}
 }
 return result;
}
