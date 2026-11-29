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
  if ((await client.query("select to_regclass('public.portal_nda_document') is not null as installed")).rows[0]?.installed) {
    await client.query(`REVOKE ALL ON public.portal_nda_document,public.portal_nda_staff_acceptance FROM ${name}`);
    await client.query(`GRANT SELECT ON public.portal_nda_document TO ${name}`);
    await client.query(`GRANT SELECT(id,nda_version_id,account_id,organization_id,accepted_at,locale) ON public.portal_nda_staff_acceptance TO ${name}`);
    await client.query(`REVOKE EXECUTE ON FUNCTION public.publish_nda_version(uuid,uuid,integer,text) FROM ${name}`);
    await client.query(`GRANT EXECUTE ON FUNCTION public.portal_nda_write(uuid,uuid,uuid,integer,text,jsonb,text,boolean,date,date),
      public.portal_nda_remove(uuid,uuid,uuid,integer),public.portal_nda_publish(uuid,uuid,uuid,integer,integer,uuid),
      public.portal_nda_staff_accept(uuid,uuid,integer,inet,text) TO ${name}`);
  }
}
