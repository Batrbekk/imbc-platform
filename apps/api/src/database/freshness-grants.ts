import type pg from 'pg';
const tables=['profile_update_status','update_confirmation','update_status_event','quarterly_notice_outbox','quarterly_mail_attempt','certificate_expiry_schedule','certificate_expiry_notice','certificate_expiry_delivery','certificate_expiry_batch','quarterly_review_applied','quarterly_review_decision_applied','certificate_expiry_attempt','activity_snapshot','activity_snapshot_count'];
const calls=['quarterly_view(uuid)','quarterly_tick(uuid)','quarterly_confirm(uuid,uuid,bigint,integer,section_kind,uuid,text)','quarterly_accepted_review(uuid,uuid)','quarterly_review_new_decisions(uuid,jsonb)','quarterly_sync_certificates(uuid,uuid)','quarterly_expiry_state(uuid)','quarterly_reserve(uuid)','quarterly_delivery_guard(uuid,uuid)','quarterly_start_attempt(uuid,uuid)','quarterly_finish_attempt(uuid,uuid,text)','quarterly_accept_delivery(uuid)','quarterly_certificate_due()','quarterly_certificate_recipients(uuid)','quarterly_certificate_prepare(text)','quarterly_certificate_guard(uuid)','quarterly_certificate_accept(uuid)','quarterly_today()','quarterly_clock()','quarterly_date(date,integer)','quarterly_notice_current(uuid)','quarterly_certificate_start(uuid,uuid)','quarterly_certificate_finish(uuid,uuid,text)','quarterly_certificate_dispatch_guard(uuid,uuid)','quarterly_recipients(uuid)','quarterly_activity_snapshot(snapshot_period)','quarterly_reconcile_mail(text,uuid)'];
/** Native lifecycle functions own writes and exact audit facts; runtime cannot rewrite their history. */
export async function applyFreshnessGrants(client: pg.PoolClient,role:string):Promise<void> {
 const name= '"'+role.replaceAll('"','""')+'"';
 if (!(await client.query("select to_regclass('profile_update_status') is not null as exists")).rows[0]?.exists) return;
 for(const table of tables) await client.query(`REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON ${table} FROM ${name}; GRANT SELECT ON ${table} TO ${name}`);
 const functions=await client.query<{signature:string}>("select p.oid::regprocedure::text signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'quarterly_%'");
 for(const {signature} of functions.rows) await client.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${name}`);
 for(const signature of calls) await client.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${name}`);
}
