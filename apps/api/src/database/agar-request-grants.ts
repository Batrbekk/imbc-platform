import pg from 'pg';

export async function applyAgarRequestGrants(client: pg.PoolClient, role: string): Promise<void> {
  const found = await client.query<{ present: boolean }>(
    "select to_regclass('public.agar_cdp_request_evidence') is not null as present",
  );
  if (!found.rows[0]?.present) return;
  const name = pg.escapeIdentifier(role);
  await client.query(`revoke all on public.agar_cdp_request_evidence,public.product_line_requirements_product from ${name}`);
  await client.query(`grant execute on function
    public.agar_request_context(uuid,uuid,uuid,uuid,uuid),
    public.agar_request_replay(uuid,uuid,uuid,uuid,uuid,uuid,text),
    public.agar_request_submit(uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb,inet),
    public.agar_applicability_read(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,int),
    public.agar_applicability_decide(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,inet),
    public.agar_request_inbox(uuid,uuid,uuid,uuid,uuid,int) to ${name}`);
}
