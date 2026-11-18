import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import type { SiteSurveyScope } from './survey-state.js';

/** Caller holds the profile lock and has reconciled its current publication generation. */
export async function obsoleteSiteSurveyNotices(
  tx: Database,
  scope: SiteSurveyScope,
  current: { generation: string; siteSurveyed: boolean },
): Promise<number> {
  if (!/^\d+$/.test(current.generation)) throw new Error('Invalid Survey publication generation');
  const result = await tx.execute(sql`
    update site_survey_notice_outbox set state='obsolete',dispatch_id=null,notification_job_id=null,
      resolved_at=clock_timestamp(),last_attempt_at=clock_timestamp(),last_outcome='obsolete'
    where profile_id=${scope.profileId} and organization_id=${scope.organizationId}
      and state in ('pending','queued')
      and (generation<>${current.generation}::bigint or not ${current.siteSurveyed})
    returning id`);
  return result.rows.length;
}
