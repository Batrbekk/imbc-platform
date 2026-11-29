import { sql } from 'drizzle-orm';

/** The audit emitter and the presentation dictionary must name the same public event object. */
export const ADATA_ATTEMPT_AUDIT_OBJECT = 'external_check_attempt';

/** ADM-06 health signal. No account, attempt ID, provider payload or company data leaves this reader. */
export const lastAdataObservation = sql`select
  case when state='received' then 'accepted' when state in ('polling','queued') then 'working' else 'unavailable' end as status,
  coalesce(completed_at,request_sent_at,requested_at) as at
  from external_check_attempt where not is_test_data
  order by coalesce(completed_at,request_sent_at,requested_at) desc,id desc limit 1`;
