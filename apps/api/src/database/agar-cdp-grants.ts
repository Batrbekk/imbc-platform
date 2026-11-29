import pg from 'pg';
/** Apply inside Root's app-role GRANT transaction; immutable native operation/history is append-only. */
export async function applyAgarCdpGrants(client:pg.PoolClient,role:string):Promise<void>{
 const exists=await client.query("select to_regclass('public.agar_cdp_record') is not null as exists");if(!exists.rows[0]?.exists)return;
 const quoted=pg.escapeIdentifier(role);
 await client.query(`REVOKE UPDATE,DELETE,TRUNCATE ON TABLE agar_cdp_operation FROM ${quoted}`);
 await client.query(`REVOKE DELETE,TRUNCATE ON TABLE agar_cdp_record FROM ${quoted}`);
 if((await client.query("select to_regclass('public.sme_agar_decision') is not null ok")).rows[0]?.ok){
  await client.query(`REVOKE ALL ON public.sme_agar_decision FROM ${quoted}`);
  await client.query(`GRANT EXECUTE ON FUNCTION public.sme_agar_field(uuid,uuid,uuid,uuid),public.sme_agar_save_decision(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) TO ${quoted}`);
 }
}
