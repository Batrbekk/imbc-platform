import type pg from 'pg';
/** Synthetic owner-only setup; not historical delivery evidence or a runtime writer. */
export async function setFreshnessFixtureState(pool: pg.Pool, profileId: string, input: { anchorOn?: string; state?: 'active' | 'outdated' | 'unresponsive' }) {
 const client=await pool.connect();
 try {
  await client.query('begin');
  await client.query('select id from manufacturer_profile where id=$1 for no key update',[profileId]);
  await client.query(`update profile_update_status set anchor_on=coalesce($2::date,anchor_on),
   current_quarter_on=quarterly_date(coalesce($2::date,anchor_on),quarter_index),
   state=coalesce($3::update_status,state) where profile_id=$1`,[profileId,input.anchorOn??null,input.state??null]);
  await client.query('select quarterly_mirror($1)',[profileId]);
  await client.query('commit');
 } catch(error) { await client.query('rollback'); throw error; } finally { client.release(); }
}
