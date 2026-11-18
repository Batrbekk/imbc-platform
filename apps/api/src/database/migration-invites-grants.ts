import pg from 'pg';
export async function applyMigrationInvitesGrants(client: pg.PoolClient, role: string): Promise<void> {
  if (!(await client.query("select to_regclass('migration_invitation_run') is not null present")).rows[0]?.present) return;
  const name = pg.escapeIdentifier(role);
  await client.query(`revoke update,delete,truncate on migration_invitation_run,migration_invitation_recipient,migration_invitation_event from ${name}`);
  await client.query(`grant execute on function migration_invite_identity_fence(boolean),migration_invite_authority(uuid),migration_invite_current_batch(uuid),migration_invite_plan(uuid,uuid,uuid) to ${name}`);
}
