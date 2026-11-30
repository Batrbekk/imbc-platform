import { sql } from 'drizzle-orm';
import { policyForTransaction } from '../../common/policy.js';
import type { FileReadRule,FileReadDecision } from '../files/file-access.js';
import type {Database} from '../../database/database.module.js';
import type {DataClass,FilePurpose} from '@imbc/contracts';
import { readCurrentCompanySurvey } from './site-survey-company.js';

/** Only the exact currently public survey report; no staff history or actor impersonation. */
export async function catalogPublicSurveyReportDecision(tx:Database,file:{id:string;organizationId:string|null;purpose:FilePurpose;dataClass:DataClass}):Promise<FileReadDecision>{
  if(file.organizationId===null||file.purpose!=='site_survey_report'||file.dataClass!=='c_imbc')return {allowed:false};
  const profiles=(await tx.execute<{profileId:string}>(sql`select id as "profileId" from manufacturer_profile where organization_id=${file.organizationId}`)).rows;
  if(profiles.length!==1)return {allowed:false};
  const current40=(await tx.execute<{present:boolean}>(sql`select to_regclass('public.catalog_projection_section') is not null as present`)).rows[0]?.present===true;
  if(current40&&!(await tx.execute<{valid:boolean}>(sql`select catalog_projection_current(${profiles[0]!.profileId}) as valid`)).rows[0]?.valid)return {allowed:false};
  const current=await readCurrentCompanySurvey(tx,{profileId:profiles[0]!.profileId,organizationId:file.organizationId});
  return current?.report.fileId===file.id&&current.report.versionId!==null?{allowed:true,versions:[current.report.versionId]}:{allowed:false};
}

/** GEN-09/13: staff sees exact current/history pins; operator/observer only today's company-page report. */
export const siteSurveyReportReadRule: FileReadRule = async ({ tx, auth, file }) => {
  if (file.organizationId === null || file.purpose !== 'site_survey_report' || file.dataClass !== 'c_imbc')
    return { allowed: false };
  const actor = (await tx.execute<{ role: typeof auth.user.role; organizationId: string; type: string }>(sql`
    select a.role,a.organization_id as "organizationId",o.type from user_accounts a join organizations o on o.id=a.organization_id
    where a.id=${auth.user.id} and a.state='active'`)).rows[0];
  if (!actor || actor.role !== auth.user.role || actor.organizationId !== auth.user.organizationId) return { allowed: false };
  const policy = await policyForTransaction(tx);
  if (['expert','director'].includes(actor.role) && actor.type === 'imbc'
    && policy.can(actor.role, 'imbc_records.read', 'c_imbc') === 'all') {
    const versions = (await tx.execute<{ id: string }>(sql`
      select v.id from file_version v where v.file_object_id=${file.id} and v.storage_verified_at is not null and (
        exists(select 1 from site_survey_record r where r.organization_id=${file.organizationId}
          and r.file_object_id=${file.id} and r.file_version_id=v.id)
        or exists(select 1 from site_survey_operation op where op.organization_id=${file.organizationId}
          and ((op.before_file_object_id=${file.id} and op.before_file_version_id=v.id)
            or (op.after_file_object_id=${file.id} and op.after_file_version_id=v.id)))) order by v.id`)).rows;
    return versions.length ? { allowed: true, versions: versions.map(v => v.id) } : { allowed: false };
  }
  // Delta v1.4 (owner decision 30.11.2026): the administrator reads the company page, so only today's report too.
  if (actor.role === 'administrator' && actor.type === 'imbc' && policy.can(actor.role, 'catalog.search') === 'all'
    && policy.can(actor.role, 'profile.read') === 'all') return catalogPublicSurveyReportDecision(tx,file);
  if (!['operator','observer'].includes(actor.role) || actor.type !== actor.role
    || policy.can(actor.role, 'catalog.search') !== 'visible') return { allowed: false };
  return catalogPublicSurveyReportDecision(tx,file);
};
