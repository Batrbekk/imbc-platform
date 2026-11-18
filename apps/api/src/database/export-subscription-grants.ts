import pg from 'pg';

export async function applyExportSubscriptionGrants(client: pg.PoolClient, role: string): Promise<void> {
  const installed = await client.query("select to_regclass('subscription_run') is not null as present");
  if (!installed.rows[0]?.present) return;
  const quoted = pg.escapeIdentifier(role);
  await client.query(`REVOKE ALL ON export_subscriptions, subscription_run, export_files FROM ${quoted}`);
  // Preserve the legacy purge and the common file FK reference guard without granting account or filter data.
  await client.query(`GRANT SELECT (id, bucket, object_key, expires_at, file_object_id, file_version_id), UPDATE (bucket, object_key)
    ON export_files TO ${quoted}`);
  await client.query(`GRANT EXECUTE ON FUNCTION
    export_subscription_create(uuid,uuid,uuid,text,jsonb,export_format,subscription_period,uuid,uuid),
    export_subscription_change(uuid,uuid,uuid,text,uuid,uuid), export_subscription_list(uuid,uuid,uuid,integer,boolean,uuid,uuid),
    export_subscription_runs(uuid,uuid,uuid,uuid,integer,uuid,uuid), export_subscription_delivery(uuid,uuid,uuid),
    export_subscription_record_failure(uuid,uuid,uuid,timestamptz,text) TO ${quoted}`);
}
