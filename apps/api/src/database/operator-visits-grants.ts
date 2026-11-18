import pg from "pg";
export const OPERATOR_VISIT_FUNCTIONS = [
  "operator_visit_row_hash(jsonb)",
  "operator_visit_native_row(jsonb)",
  "operator_visit_view(jsonb,boolean)",
  "operator_visit_assert_actor(uuid,uuid,uuid,uuid,text)",
  "operator_visit_seal()",
  "operator_visit_row_guard()",
  "operator_visit_operation_complete()",
  "operator_visit_append_only()",
] as const;
/** Expand-only: callable at all older retained migration boundaries. */
export async function applyOperatorVisitsGrants(
  client: pg.PoolClient,
  role: string,
): Promise<void> {
  if (
    !(
      await client.query(
        "select to_regclass('public.operator_visit_mark') is not null as exists",
      )
    ).rows[0]?.exists
  )
    return;
  const quoted = pg.escapeIdentifier(role);
  await client.query(
    `REVOKE DELETE,TRUNCATE ON operator_visit_mark FROM ${quoted}`,
  );
  await client.query(
    `REVOKE UPDATE,DELETE,TRUNCATE ON operator_visit_operation FROM ${quoted}`,
  );
  for (const signature of OPERATOR_VISIT_FUNCTIONS)
    await client.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${quoted}`);
}
