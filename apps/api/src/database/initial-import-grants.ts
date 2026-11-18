import pg from 'pg';
/** Preserve runtime append-only evidence even under the broad app-role base grant. */
export async function applyInitialImportGrants(client: pg.PoolClient, role: string) {
  const present = await client.query<{ present: boolean }>("select to_regclass('import_batch') is not null present");
  if (!present.rows[0]?.present) return;
  const name = pg.escapeIdentifier(role);
  await client.query(
    `revoke update,delete,truncate on import_batch,import_row,import_resolution,import_attestation,import_apply_run,import_target,import_source_link,import_cooperation_fact,import_pdf_map_batch,import_pdf_map_row,import_pdf_map_resolution from ${name}`,
  );
  // PostgreSQL requires UPDATE on at least one column to take a FOR SHARE row lock.
  // The 0041 immutable triggers still reject every attempted UPDATE, including a no-op on id.
  await client.query(
    `grant update (id) on import_batch,import_row,import_pdf_map_batch,import_pdf_map_row to ${name}`,
  );
  const lps = await client.query<{ present: boolean }>(
    "select to_regclass('lps_source_resolution') is not null present",
  );
  if (lps.rows[0]?.present) {
    await client.query(`revoke update,delete,truncate on lps_source_resolution from ${name}`);
    await client.query(`revoke insert,update,delete,truncate on lps_entry_source from ${name}`);
  }
}
