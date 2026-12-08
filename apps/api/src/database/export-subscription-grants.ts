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
  if (!(await client.query("select to_regclass('export_subscription_attempt') is not null as present")).rows[0]?.present) return;
  await client.query(`REVOKE ALL ON export_subscription_attempt, export_subscription_notice, export_subscription_policy_epoch FROM ${quoted}`);
  // Terminal failures in 0054 go through an owned attempt; retain the 0052 routine internally for atomic history insertion.
  await client.query(`REVOKE EXECUTE ON FUNCTION export_subscription_record_failure(uuid,uuid,uuid,timestamptz,text) FROM ${quoted}`);
  await client.query(`GRANT EXECUTE ON FUNCTION export_subscription_policy_sha(uuid,uuid), export_subscription_due(integer),
    export_subscription_claim(uuid,uuid,uuid), export_subscription_upload_gate(uuid,uuid,uuid),
    export_subscription_upload_record(uuid,uuid,uuid,bigint,text,integer,timestamptz,text,boolean,boolean),
    export_subscription_publish(uuid,uuid,uuid), export_subscription_fail_attempt(uuid,uuid,uuid,text),
    export_subscription_notice_candidates(integer), export_subscription_notice_open(uuid), export_subscription_notice_finish(uuid), export_subscription_notice_defer(uuid),
    export_subscription_expired_candidates(integer), export_subscription_expired_remove_claim(uuid),
    export_subscription_abandoned_candidates(integer), export_subscription_abandoned_remove_claim(uuid),
    export_subscription_purge_defer(uuid,boolean) TO ${quoted}`);
  if ((await client.query("select to_regclass('portal_export_request') is not null as present")).rows[0]?.present) {
    await client.query(`REVOKE ALL ON portal_export_request,portal_subscription_edit FROM ${quoted}`);
    await client.query(`GRANT EXECUTE ON FUNCTION portal_export_edit(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,export_format,subscription_period),
      portal_export_allocate(uuid,uuid,uuid,uuid,uuid,text,export_format,jsonb),portal_export_fail(uuid,uuid,uuid),
      portal_export_publish(uuid,uuid,uuid,bigint,text,integer,timestamptz,boolean,boolean),portal_export_workspace(uuid,uuid,uuid,uuid,jsonb),portal_export_history(uuid,uuid,uuid,uuid,jsonb) TO ${quoted}`);
    // P1-08 (0116): the edit records the request address in the journal.
    if ((await client.query("select to_regprocedure('portal_export_edit(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,export_format,subscription_period,inet)') is not null as present")).rows[0]?.present)
      await client.query(`GRANT EXECUTE ON FUNCTION portal_export_edit(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,export_format,subscription_period,inet) TO ${quoted}`);
  }
  if ((await client.query("select to_regprocedure('export_subscription_notice_v2(uuid)') is not null as present")).rows[0]?.present)
    await client.query(`GRANT EXECUTE ON FUNCTION export_subscription_notice_v2(uuid) TO ${quoted}`);
  // OPR-04: only the established application role can create or claim with a persisted match rule.
  if ((await client.query("select to_regprocedure('export_subscription_claim_v2(uuid,uuid,uuid)') is not null as present")).rows[0]?.present) {
    await client.query(`GRANT EXECUTE ON FUNCTION
      export_subscription_create(uuid,uuid,uuid,text,jsonb,export_format,subscription_period,uuid,uuid,text),
      export_subscription_claim_v2(uuid,uuid,uuid), export_subscription_due_v2(integer,boolean) TO ${quoted}`);
  }
  if (!(await client.query("select to_regclass('export_subscription_pause_warning') is not null as present")).rows[0]?.present) return;
  await client.query(`REVOKE ALL ON export_subscription_pause_warning FROM ${quoted}`);
  await client.query(`GRANT EXECUTE ON FUNCTION export_subscription_warning_candidates(boolean,timestamptz,uuid,integer),
    export_subscription_warning_open(uuid,uuid,timestamptz), export_subscription_warning_finish(uuid),
    export_subscription_warning_defer(uuid,uuid,timestamptz) TO ${quoted}`);
}
