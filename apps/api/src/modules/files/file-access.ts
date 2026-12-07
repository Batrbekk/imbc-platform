import { lpsAttachmentReadRule } from '../lps/lps-project-attachment.js';
import { operatorVisitFileReadRule } from '../operator-visits/visit-files.js';
import { type DataClass, type FilePurpose } from '@imbc/contracts';
import { sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { policyForTransaction } from '../../common/policy.js';
import type { AuthContext } from '../auth/auth.types.js';
import { orgChartSampleReadRule } from './org-chart-sample.rules.js';
import { manufacturerFileOwners } from './file-owner.js';
import { diligenceReportReadRule } from '../due-diligence/report-files.js';
import { agarCdpReportReadRule } from '../agar-cdp/agar-cdp-files.js';
import { siteSurveyReportReadRule } from '../site-survey/site-survey-files.js';

/** Allowed selection, not just a boolean: a frozen owner must never fall back to the global latest version. */
export type FileReadDecision =
  { allowed: false } | { allowed: true; versions: 'latest' } | { allowed: true; versions: readonly string[] };

/**
 * Право прочитать файл — то же, что у записи, которой он принадлежит (GEN-09): правило по назначению файла.
 * `tx` — единый снимок чтения для записи-владельца и выбора разрешённой версии.
 */
export type FileReadRule = (ctx: {
  tx: Database;
  auth: AuthContext;
  file: { id: string; organizationId: string | null; purpose: FilePurpose; dataClass: DataClass };
}) => Promise<FileReadDecision>;

/**
 * Own manufacturer files include unattached upload previews. SME/director require a saved owner, including
 * Draft; working owners permit latest, frozen owners only their captured version IDs (GEN-09, DATA-05).
 * A future frozen-section DTO requests its snapshot version explicitly; this generic own-file route is a preview.
 * No submitted_at cutoff: a later scan or replacement cannot create evidence for an already frozen revision.
 */
export async function manufacturerFileDecision(tx: Database, user: AuthContext['user'],
  file: { id: string; organizationId: string | null; purpose: FilePurpose; dataClass: DataClass }): Promise<FileReadDecision> {
  if (file.organizationId === null || file.dataClass !== 'b_manufacturer') return { allowed: false };
  const policy=await policyForTransaction(tx);
  const scope = policy.can(user.role, 'profile.read');


  // MAN-36 expressly grants every registered own upload, including unbound candidates and earlier versions.
  if (scope === 'own') return file.organizationId === user.organizationId
    ? { allowed: true, versions: 'latest' } : { allowed: false };
  if (scope !== 'all')
    return { allowed: false };
  const owners = await manufacturerFileOwners(tx, { ...file, organizationId: file.organizationId });
  if (owners.some((owner) => owner.state === 'working' && owner.submittedAt === null))
    return { allowed: true, versions: 'latest' };
  const { rows } = await tx.execute<{ id: string }>(sql`
    select distinct pin.id from (
      select v.file_version_id as id from revision_file_version v
      where v.section_revision_id = any(${sql.param(owners.map((owner) => owner.sectionRevisionId))}::uuid[])
        and v.organization_id = ${file.organizationId} and v.file_object_id = ${file.id}
      union
      select h.file_version_id from profile_file_history h
      join section_revision r on r.id=h.section_revision_id and r.organization_id=h.organization_id
      join profile_section s on s.id=r.profile_section_id and s.organization_id=r.organization_id
      join manufacturer_profile p on p.id=s.profile_id and p.organization_id=s.organization_id
      where h.organization_id=${file.organizationId} and h.file_object_id=${file.id}
        and ${file.purpose}=any(case s.kind::text
          when 'main_information' then array['company_logo']
          when 'personnel' then array['organisation_chart','cv']
          when 'products' then array['unified_register_extract']
          when 'production' then array['production_photo']
          when 'certificates' then array['certificate_file','conformity_certificate']
          when 'documents' then array['document_file'] else array[]::text[] end)
    ) pin join file_version actual on actual.id=pin.id and actual.file_object_id=${file.id}`);
  return rows.length === 0 ? { allowed: false } : { allowed: true, versions: rows.map((row) => row.id) };
}
/** The same exact public owner/version graph is shared by UI sessions and separately authenticated pull credentials. */
export async function catalogManufacturerFileDecision(tx:Database,file:{id:string;organizationId:string|null;purpose:FilePurpose;dataClass:DataClass}):Promise<FileReadDecision>{
 if(file.organizationId===null||file.dataClass!=='b_manufacturer')return{allowed:false};
    const owners=await manufacturerFileOwners(tx,{...file,organizationId:file.organizationId});
    const allowed:string[]=[];
    for(const owner of owners){
      const row=(await tx.execute<{id:string}>(sql`select pin.file_version_id as id from catalog_projection_section m
        join revision_file_version pin on pin.section_revision_id=m.section_revision_id and pin.organization_id=m.organization_id and pin.file_object_id=${file.id}
        where m.section_revision_id=${owner.sectionRevisionId} and m.organization_id=${file.organizationId} and m.kind=${owner.kind}::section_kind
          and catalog_projection_current(m.profile_id)
          and (m.kind not in ('certificates','documents') or
            (m.kind='certificates' and exists(select 1 from catalog_verified_certificate c where c.profile_id=m.profile_id
              and c.certificate_id=${owner.ownerId} and c.verified and not c.not_held and c.file_version_id=pin.file_version_id)) or
            (m.kind='documents' and exists(select 1 from document doc join review_decision item on item.id=profile_review_effective_decision(m.profile_id,m.organization_id,null,null,doc.id,null)
              left join review_decision fd on fd.id=profile_review_effective_decision(m.profile_id,m.organization_id,null,null,null,pin.file_version_id)
              where doc.id=${owner.ownerId} and doc.section_revision_id=m.section_revision_id and doc.organization_id=m.organization_id and item.outcome='verified'
                and fd.outcome is distinct from 'rejected' and (fd.outcome='verified' or profile_review_effective_section_acceptance(profile_review_effective_decision(m.profile_id,m.organization_id,m.section_revision_id),m.section_revision_id,m.profile_id,m.organization_id)))))`)).rows[0];
      if(row)allowed.push(row.id);
    }
    return allowed.length?{allowed:true,versions:[...new Set(allowed)]}:{allowed:false};
}
export const manufacturerFileRule: FileReadRule = ({ tx, auth, file }) => manufacturerFileDecision(tx, auth.user, file);

/** Назначение, правило которого ещё не построено своим этапом: файл не читает никто. */
export const denyAll: FileReadRule = async () => ({ allowed: false });

/**
 * Правило на каждое из 15 назначений `file_purpose`; по умолчанию — отказ. `organisation_chart_sample` —
 * `orgChartSampleReadRule` (ADM-11, MAN-19, `org-chart-sample.rules.ts`); свои правила заменят этапы 5–8 —
 * отчёты IMBC, оператора, AGAR/CDP и выгрузки.
 */
export const FILE_READ_RULES: Record<FilePurpose, FileReadRule> = {
  company_logo: manufacturerFileRule,
  organisation_chart: manufacturerFileRule,
  cv: manufacturerFileRule,
  unified_register_extract: manufacturerFileRule,
  conformity_certificate: manufacturerFileRule,
  production_photo: manufacturerFileRule,
  certificate_file: manufacturerFileRule,
  document_file: manufacturerFileRule,
  site_survey_report: siteSurveyReportReadRule,
  due_diligence_report: diligenceReportReadRule,
  enhanced_due_diligence_report: diligenceReportReadRule,
  operator_visit_file: operatorVisitFileReadRule,
  technical_requirements: denyAll,
  forecast_commodity_pdf: denyAll,
  lps_project_attachment: lpsAttachmentReadRule,
  agar_cdp_report: agarCdpReportReadRule,
  organisation_chart_sample: orgChartSampleReadRule,
  export: denyAll,
};
