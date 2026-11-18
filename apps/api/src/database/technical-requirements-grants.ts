import pg from 'pg';

export async function applyTechnicalRequirementsGrants(client: pg.PoolClient, role: string): Promise<void> {
  if (
    !(await client.query("select to_regclass('public.technical_requirements_product') is not null as present")).rows[0]
      ?.present
  )
    return;
  const name = pg.escapeIdentifier(role);
  await client.query(
    `revoke all on public.technical_requirements_product,public.technical_requirements_file from ${name}`,
  );
  // The existing invoker-rights file_has_references() scans the columns of every file FK.
  // Its boolean compatibility path needs only these three; no product/owner history is granted.
  await client.query(
    `grant select(file_object_id,file_version_id,organization_id) on public.technical_requirements_file to ${name}`,
  );
  await client.query(`grant execute on function
    public.technical_requirements_admin_read(uuid,uuid,uuid,uuid,int),
    public.technical_requirements_admin_product(uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,inet),
    public.technical_requirements_admin_upload_target(uuid,uuid,uuid),
    public.technical_requirements_admin_file(uuid,uuid,uuid,public.technical_requirements_kind,uuid,uuid,uuid,text,inet)
    to ${name}`);
  if (
    (
      await client.query(`select to_regprocedure(
      'public.technical_requirements_manufacturer_list(uuid,uuid,uuid,uuid,text,uuid,int,uuid,text)'
    ) is not null as present`)
    ).rows[0]?.present
  ) {
    await client.query(`grant execute on function
      public.technical_requirements_manufacturer_list(uuid,uuid,uuid,uuid,text,uuid,int,uuid,text),
      public.technical_requirements_manufacturer_render_binding(uuid,uuid,uuid,uuid,uuid,uuid)
      to ${name}`);
  }
  if (
    (
      await client.query(`select to_regprocedure(
      'public.technical_requirements_staff_list(uuid,uuid,uuid,uuid,text,uuid,int,uuid,text)'
    ) is not null as present`)
    ).rows[0]?.present
  ) {
    await client.query(`grant execute on function
      public.technical_requirements_staff_list(uuid,uuid,uuid,uuid,text,uuid,int,uuid,text),
      public.technical_requirements_staff_render_binding(uuid,uuid,uuid,uuid,uuid,uuid)
      to ${name}`);
  }

}
