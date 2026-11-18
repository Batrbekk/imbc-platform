import pg from 'pg';

export async function applyNdaPublicationGrants(client: pg.PoolClient, role: string): Promise<void> {
  const { rows } = await client.query<{ ready: boolean }>(
    "select to_regprocedure('public.publish_nda_version(uuid,uuid,integer,text)') is not null as ready",
  );
  if (!rows[0]?.ready) return; // Retain exact release 1 grants for explicitly bounded migration tools.
  const name = pg.escapeIdentifier(role);
  await client.query(`REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.nda_version FROM ${name}`);
  // CurrentNdaService and registration use SELECT FOR SHARE. PostgreSQL needs an UPDATE
  // privilege on one column for row locks; the native immutable-row guard denies changing it.
  await client.query(`GRANT UPDATE(id) ON public.nda_version TO ${name}`);
  await client.query(`REVOKE ALL ON public.nda_publication_operation FROM ${name}`);
  await client.query(`GRANT SELECT(nda_version_id,previous_version_number) ON public.nda_publication_operation TO ${name}`);
  await client.query(`GRANT EXECUTE ON FUNCTION public.publish_nda_version(uuid,uuid,integer,text) TO ${name}`);
}
