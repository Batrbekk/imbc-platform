import pg from 'pg';
/** Root registers this inside the existing common app-role GRANT transaction. */
export async function applyOperatorNotesGrants(client:pg.PoolClient,role:string):Promise<void>{
 if(!(await client.query("select to_regclass('public.operator_note') is not null as exists")).rows[0]?.exists)return;
 const quoted=pg.escapeIdentifier(role);
 await client.query(`REVOKE DELETE,TRUNCATE ON operator_note FROM ${quoted}`);
 await client.query(`REVOKE UPDATE,DELETE,TRUNCATE ON operator_note_operation FROM ${quoted}`);
 for(const signature of ['operator_note_valid_body(text)','operator_note_row_hash(jsonb)','operator_note_native_row(jsonb)',
  'operator_note_view(jsonb)','operator_note_visible_profile(uuid,uuid)','operator_note_assert_actor(uuid,uuid,uuid,uuid)',
  'operator_note_seal()','operator_note_row_guard()','operator_note_operation_complete()','operator_note_append_only()'])
   await client.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${quoted}`);
}
