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
  if ((await client.query("select to_regprocedure('public.portal_director_overview(uuid,uuid,uuid,text)') is not null installed")).rows[0]?.installed) {
    await client.query(`GRANT EXECUTE ON FUNCTION public.portal_director_overview(uuid,uuid,uuid,text) TO ${q}`);
  }
  if ((await client.query("select to_regclass('public.portal_inquiry') is not null installed")).rows[0]?.installed) {
    await client.query(`REVOKE ALL ON portal_inquiry,portal_inquiry_message,portal_inquiry_read,portal_inquiry_attachment,portal_inquiry_command,portal_inquiry_list_snapshot FROM ${q}`);
    for (const fn of [
      'portal_inquiry_recipients(uuid,uuid,text,text)', 'portal_inquiry_rows(uuid,uuid,uuid)', 'portal_inquiry_messages_for(uuid,uuid,uuid)', 'portal_inquiry_can_reply(uuid,uuid,uuid)',
      'portal_inquiry_snapshot(uuid,uuid,pg_snapshot)', 'portal_inquiry_mark(uuid,uuid,uuid,integer,boolean)', 'portal_inquiry_mark_all(uuid,uuid,timestamptz)',
      'portal_inquiry_register_file(uuid,uuid,uuid,text,text,integer,text,text)', 'portal_inquiry_file(uuid,uuid,uuid,uuid)',
      'portal_inquiry_create(uuid,uuid,uuid,jsonb)', 'portal_inquiry_prepare(uuid,uuid,uuid,uuid,jsonb)', 'portal_inquiry_append(uuid,uuid,uuid,uuid,jsonb)',
    ]) await client.query(`GRANT EXECUTE ON FUNCTION ${fn} TO ${q}`);
    if ((await client.query("select to_regprocedure('public.admin_audit_inquiry_number(uuid,uuid)') is not null installed")).rows[0]?.installed)
      await client.query(`GRANT EXECUTE ON FUNCTION public.admin_audit_inquiry_number(uuid,uuid) TO ${q}`);
    // P1-03 (0116): the author discards an own unsent upload; installed only after that migration.
    if ((await client.query("select to_regprocedure('public.portal_inquiry_discard_file(uuid,uuid,uuid)') is not null installed")).rows[0]?.installed)
      await client.query(`GRANT EXECUTE ON FUNCTION public.portal_inquiry_discard_file(uuid,uuid,uuid) TO ${q}`);
  }
}
