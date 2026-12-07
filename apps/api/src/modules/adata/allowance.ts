/**
 * Квота Adata (IMBC-07): один БИН — один запрос из 3 000 в месяц. Счётчик периода — наша защита,
 * не остаток Adata: token-info не читается.
 */
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { PLATFORM_TZ } from '../../jobs/queues.js';

/** IMBC-07: «resets on 4 December 2026». Допущение: сброс ежемесячно 4-го числа. */
export const ADATA_ALLOWANCE_RESET_DAY = 4;

const almatyDate = new Intl.DateTimeFormat('en-US', {
  timeZone: PLATFORM_TZ,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/** Начало периода `YYYY-MM-DD` по Asia/Almaty (DATA-08): 4-е этого месяца с 4-го числа, иначе 4-е предыдущего. */
export function allowancePeriodStart(at: Date): string {
  const part = (type: 'year' | 'month' | 'day') =>
    Number(almatyDate.formatToParts(at).find((p) => p.type === type)!.value);
  let year = part('year');
  let month = part('month');
  if (part('day') < ADATA_ALLOWANCE_RESET_DAY) {
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(ADATA_ALLOWANCE_RESET_DAY).padStart(2, '0')}`;
}

/** Serialize decisions about the shared queue before taking any profile or provider locks. */
export const ADATA_DISPATCH_LOCK = 2146711149;
export const lockAdataAdmission = (tx: Pick<Database, 'execute'>) =>
  tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(ADATA_DISPATCH_LOCK))},0)`);

/** Only take this lock when posting a real queue intent or transitioning it to paid; no change to login/read-only paths. */
export const lockAdataBudget = (tx: Pick<Database,'execute'>) =>
  tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(ADATA_DISPATCH_LOCK))},1)`);

/** Both provider workers charge the same period. Known journal runs already have an external attempt. */
export async function adataQueueUsage(tx: Pick<Database, 'execute'>, period: string) {
  return (await tx.execute<{ used: number; queued: number }>(sql`
    select coalesce((select used from adata_allowance where period_start=${period}::date),0)::int used,
      ((select count(*) from external_check_attempt a join external_check c on c.id=a.external_check_id
         where c.connector='adata' and a.state='queued' and a.request_sent_at is null)
       + (select count(*) from sme_diligence_run where profile_id is null and attempt_id is null
         and state='queued' and sent_at is null))::int queued`)).rows[0]!;
}

/** Атомарный резерв единицы квоты периода: true — единица взята. При limit <= 0 — false без записи. */
export async function reserveAllowance(tx: Pick<Database, 'execute'>, period: string, limit: number, intent?: {attemptId:string}|{journalId:string}): Promise<boolean> {
  if (limit <= 0) return false;
  let ceiling = limit;
  if (intent) {
    await lockAdataBudget(tx);
    // Historical databases retain their original worker behavior until migration 0138 is installed.
    const installed=(await tx.execute(sql`select to_regclass('public.adata_bulk_priority') is not null ok`)).rows[0]?.ok;
    if (installed) {
      const a='attemptId' in intent?intent.attemptId:null, j='journalId' in intent?intent.journalId:null;
      const priority=(await tx.execute<{own:boolean; waiting:number}>(sql`
        with pending as (
          select h.attempt_id, h.journal_id from adata_bulk_priority h
          left join external_check_attempt a on a.id=h.attempt_id
          left join sme_diligence_run j on j.id=h.journal_id
          where h.period_start=${period}::date and (
            (a.state='queued' and a.request_sent_at is null and a.requested_at=h.requested_at)
            or (j.state='queued' and j.sent_at is null)))
        select exists(select 1 from pending where attempt_id=${a}::uuid or journal_id=${j}::uuid) own,
          (select count(*) from pending)::int waiting`)).rows[0]!;
      if (!priority.own) ceiling -= priority.waiting;
    }
  }
  if (ceiling <= 0) return false;
  const result = await tx.execute(sql`
    insert into adata_allowance (period_start, used) values (${period}, 1)
    on conflict (period_start) do update set used = adata_allowance.used + 1, updated_at = now()
    where adata_allowance.used < ${ceiling}
    returning used`);
  return result.rows.length > 0;
}
