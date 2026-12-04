import pg from 'pg';
/** Full map/card writes use one scoped atomic writer; accepted scalar hooks keep their narrow columns. */
export async function applyCatalogGrants(client:pg.PoolClient,role:string):Promise<void>{
  if(!(await client.query("select to_regclass('catalog_projection_section') is not null as present")).rows[0]?.present)return;
  const name=pg.escapeIdentifier(role);
  await client.query(`REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON catalog_projection_section,catalog_profile_facet FROM ${name}`);
  await client.query(`REVOKE INSERT,UPDATE,TRUNCATE ON catalog_visible FROM ${name}`);
  await client.query(`GRANT UPDATE(site_surveyed,works_with_count,update_status,pending_changes,refreshed_at) ON catalog_visible TO ${name}`);
  await client.query(`GRANT EXECUTE ON FUNCTION catalog_acquire_policy_snapshot_lock(),catalog_release_policy_snapshot_lock() TO ${name}`);
  await client.query(`GRANT EXECUTE ON FUNCTION catalog_replace_projection(uuid,uuid,jsonb,jsonb,jsonb) TO ${name}`);
  // 0121: the cache of the projection guard is written only by its SECURITY DEFINER reader and input triggers.
  if((await client.query("select to_regprocedure('public.catalog_projection_current_cached(uuid)') is not null as present")).rows[0]?.present){
    await client.query(`REVOKE ALL ON catalog_projection_input_version,catalog_projection_epoch,catalog_projection_check FROM ${name}`);
    await client.query(`GRANT EXECUTE ON FUNCTION catalog_projection_current_cached(uuid) TO ${name}`);
    // Release step, as the owner: a guard body changed since the last reset discards every stored result; the same
    // bodies under new pg_proc rows (restore) are recorded again. Until then the reader runs the full check (fail-closed).
    await client.query('select catalog_projection_cache_sync()');
  }
}
