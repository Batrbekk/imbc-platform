import type pg from 'pg';

/** Root calls this within the common grant transaction after generic grants. Archives are never an application API. */
export async function applyFileCutoverGrants(client: pg.PoolClient, role: string): Promise<void> {
  const exists = await client.query<{ exists: boolean }>("select to_regclass('public.file_cutover_state') is not null as exists");
  if (!exists.rows[0]?.exists) return;
  const name = '"' + role.replaceAll('"', '""') + '"';
  await client.query(`REVOKE ALL ON file_scan_migration_archive,file_storage_reconciliation,file_scan_queue_archive FROM ${name}`);
  await client.query(`REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON file_cutover_state FROM ${name}`);
  await client.query(`GRANT SELECT ON file_cutover_state TO ${name}`);
  await client.query(`REVOKE UPDATE ON file_version FROM ${name}`);
  // PostgreSQL row locks require UPDATE privilege on at least one column. The native immutable-row
  // guard refuses every actual id/metadata mutation; this narrow column grant permits SELECT FOR SHARE.
  await client.query(`GRANT UPDATE(id) ON file_version TO ${name}`);
  await client.query(`GRANT EXECUTE ON FUNCTION file_content_available(uuid) TO ${name}`);
  const pending = await client.query<{ exists: boolean }>(
    "select to_regclass('public.file_publication_refresh_pending') is not null as exists",
  );
  if (pending.rows[0]?.exists) {
    await client.query(`REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON file_publication_refresh_pending FROM ${name}`);
    await client.query(`GRANT EXECUTE ON FUNCTION file_publication_complete(uuid,uuid) TO ${name}`);
  }
  const continuity = await client.query<{ exists: boolean }>(
    "select to_regclass('public.file_survey_availability') is not null as exists",
  );
  if (continuity.rows[0]?.exists) {
    await client.query(`REVOKE ALL ON file_survey_availability FROM ${name}`);
    await client.query(`GRANT EXECUTE ON FUNCTION file_publication_survey_covers_cutoff(uuid,uuid,date,timestamptz) TO ${name}`);
  }
}
