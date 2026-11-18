import pg from 'pg';

/** Same GRANT transaction as the canonical AGAR helper; previous schema boundaries remain supported. */
export async function applyAgarCdpTier3Grants(client: pg.PoolClient, role: string): Promise<void> {
  const available = (await client.query<{ available: boolean }>(`
    select to_regclass('public.catalog_tier3_product') is not null
      and to_regprocedure('public.agar_cdp_expected_tier3(uuid)') is not null as available`)).rows[0]?.available;
  if (!available) return;
  const name = pg.escapeIdentifier(role);
  await client.query(`REVOKE UPDATE, TRUNCATE ON catalog_tier3_product FROM ${name}`);
  const functions = [
    'agar_cdp_verified_graph_valid(uuid)',
    'agar_cdp_expected_tier3(uuid)',
    'agar_cdp_refresh_tier3(uuid)',
    'agar_cdp_sync_tier3_trigger()',
    'agar_cdp_tier3_row_guard()',
    'agar_cdp_tier3_final_guard()',
  ];
  for (const signature of functions)
    await client.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${name}`);
}
