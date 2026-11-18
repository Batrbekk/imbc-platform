import pg from 'pg';

export async function applyForecastIntakeGrants(
  client: pg.PoolClient,
  role: string,
) {
  if (
    !(
      await client.query(
        "select to_regclass('forecast_intake_source') is not null present",
      )
    ).rows[0]?.present
  )
    return;
  const name = pg.escapeIdentifier(role);
  await client.query(`revoke all on forecast_intake_source from ${name}`);
  if (
    (
      await client.query(
        "select to_regclass('public.forecast_preparation_approval') is not null present",
      )
    ).rows[0]?.present
  ) {
    await client.query(
      `revoke all on forecast_preparation_approval from ${name}`,
    );
    await client.query(
      `revoke execute on function forecast_intake_reference(uuid,uuid,jsonb) from ${name}`,
    );
    await client.query(`grant execute on function forecast_preparation_reference(uuid,uuid,text,integer,jsonb),
      forecast_preparation_approve(uuid,uuid,text,integer,integer,jsonb,text,text,inet),
      forecast_preparation_codes(uuid,uuid,uuid,text,integer,integer,jsonb),
      forecast_intake_lookup(uuid,uuid,uuid,text,integer,integer,jsonb),
      forecast_intake_stage(uuid,uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet) to ${name}`);
    return;
  }
  await client.query(`grant execute on function forecast_intake_lookup(uuid,uuid,text,integer,jsonb),
    forecast_intake_reference(uuid,uuid,jsonb),
    forecast_intake_stage(uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet) to ${name}`);
}
