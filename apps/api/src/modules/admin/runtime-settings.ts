import { adminFileFormats, adminRuntimeSettings, type AdminRuntimeSettings } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import type { AuthContext } from '../auth/auth.types.js';

const baseline = (): AdminRuntimeSettings => ({version: 0, maxFileMb: 25, formats: [...adminFileFormats], idleMinutes: 30});
const installed = new WeakSet<Database>();
export async function readRuntimeSettings(db:Database,required=false):Promise<AdminRuntimeSettings>{
  if(!installed.has(db)){
    const {rows}=await db.execute<{present:boolean}>(sql`select to_regclass('public.portal_runtime_settings') is not null as present`);
    // A schema predating 0085 has no editable policy. A lost row or database outage must never re-enable a format.
    if(!rows[0]?.present){if(required)throw new Error('Portal settings migration missing');return baseline();}
    installed.add(db);
  }
  const {rows}=await db.execute(sql`select version,max_file_mb as "maxFileMb",formats,idle_minutes as "idleMinutes" from public.portal_runtime_settings where singleton`);
  return adminRuntimeSettings.parse(rows[0]);
}
// Authorization lives on the server. Nothing in the browser cookie or client-supplied auth metadata supplies limits.
const policyReaders=new WeakMap<AuthContext,()=>Promise<AdminRuntimeSettings>>();
export const bindUploadPolicy=(auth:AuthContext,db:Database)=>{policyReaders.set(auth,()=>readRuntimeSettings(db));};
/** Re-read after the network body is parsed: limits may have changed since the session guard ran. */
export const uploadSettings=async(auth:AuthContext):Promise<AdminRuntimeSettings>=>await policyReaders.get(auth)?.()??baseline();
