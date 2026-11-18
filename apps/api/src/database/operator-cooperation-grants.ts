import type pg from 'pg';
export async function applyOperatorCooperationGrants(client:pg.PoolClient,role:string){
 const q='"'+role.replaceAll('"','""')+'"';
 if(!(await client.query("select to_regclass('public.works_with_mark')exists")).rows[0].exists)return;
 await client.query(`REVOKE ALL ON canonical_major_operator FROM ${q}`);
 await client.query(`GRANT SELECT ON canonical_major_operator TO ${q}`);
 await client.query(`REVOKE ALL ON major_operator_set_guard FROM ${q}`);
 await client.query(`GRANT EXECUTE ON FUNCTION lock_major_operator_set() TO ${q}`);
 await client.query(`REVOKE DELETE,TRUNCATE ON works_with_mark FROM ${q}`);
 await client.query(`REVOKE UPDATE,DELETE,TRUNCATE ON works_with_mark_change FROM ${q}`);
 for(const f of ['works_with_row_hash(jsonb)','works_with_native_row(jsonb)','works_with_view(jsonb,boolean)','works_with_major_count(uuid)','works_with_assert_actor(uuid,uuid,uuid,uuid,text)'])await client.query(`GRANT EXECUTE ON FUNCTION ${f} TO ${q}`);
}
