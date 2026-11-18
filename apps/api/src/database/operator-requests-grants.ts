import type pg from "pg";
/** Additive after candidate39; all historical prefixes retain the original grant path. */
export async function applyOperatorRequestsGrants(
  client: pg.PoolClient,
  role: string,
): Promise<void> {
  if (
    !(
      await client.query(
        "select to_regclass('public.imbc_request')is not null as exists",
      )
    ).rows[0]?.exists
  )
    return;
  const q = '"' + role.replaceAll('"', '""') + '"';
  await client.query(
    `REVOKE DELETE,TRUNCATE ON imbc_request,operator_request FROM ${q}`,
  );
  await client.query(
    `REVOKE UPDATE,DELETE,TRUNCATE ON operator_request_party,request_operation,request_notification_outbox FROM ${q}`,
  );
  await client.query(
    `REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON request_legacy_capture,request_legacy_mapping FROM ${q}`,
  );
  for (const f of [
    "request_record_hash(jsonb)",
    "request_native_row(jsonb,text)",
    "request_expected_view(jsonb,text,text,uuid,uuid)",
    "request_identity_snapshot_lock()",
    "request_lock_notice_rule(text)",
    "request_assert_actor(request_operation)",
    "request_operation_seal()",
    "request_row_guard()",
    "request_party_guard()",
    "request_operation_complete()",
    "request_append_only()",
    "request_notification_guard()",
  ])
    await client.query(`GRANT EXECUTE ON FUNCTION ${f} TO ${q}`);
}
