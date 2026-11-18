import { sql, type SQL } from 'drizzle-orm';

/** Exact owner and purpose predicates are supplied by each section's scoped subquery. */
export const fileJoins = (owner: SQL, revision: SQL, purposes: SQL) => sql`
  LEFT JOIN file_object f ON f.id=${owner} AND f.organization_id=p.organization_id
    AND f.data_class='b_manufacturer' AND f.purge_requested_at IS NULL AND f.purpose::text=ANY(${purposes})
  LEFT JOIN revision_file_version capture ON capture.section_revision_id=${revision}
    AND capture.organization_id=p.organization_id AND capture.file_object_id=f.id
  LEFT JOIN file_version v ON v.id=capture.file_version_id AND v.file_object_id=f.id`;

export const fileMetadata = (id: SQL) => sql`jsonb_build_object(
  'fileId',${id},'versionId',v.id,'versionNumber',v.version_number,'originalName',v.original_name,
  'byteSize',v.byte_size,'mediaType',coalesce(v.detected_media_type,v.declared_media_type),
  'contentAvailable',v.storage_verified_at IS NOT NULL,'canDownload',v.storage_verified_at IS NOT NULL)`;

export const itemIsVerified = (item: SQL, document: boolean) => sql`
  JOIN review_decision item ON item.id=profile_review_effective_decision(p.profile_id,p.organization_id,NULL,
    ${document ? sql`NULL::uuid` : item},${document ? item : sql`NULL::uuid`},NULL) AND item.outcome='verified'
  LEFT JOIN review_decision file_decision ON file_decision.id=profile_review_effective_decision(
    p.profile_id,p.organization_id,NULL,NULL,NULL,v.id)`;

export const verifiedFile = (revision: SQL) => sql`v.id IS NOT NULL AND file_decision.outcome IS DISTINCT FROM 'rejected'
  AND (file_decision.outcome='verified' OR profile_review_effective_section_acceptance(
    profile_review_effective_decision(p.profile_id,p.organization_id,${revision}),${revision},p.profile_id,p.organization_id))`;

export const reportMetadata = sql`jsonb_build_object(
  'visitStartedOn',q.visit_started_on,'visitEndedOn',q.visit_ended_on,'expiresOn',q.expires_on,
  'report',jsonb_build_object('fileId',f.id,'versionId',v.id,'versionNumber',v.version_number,'originalName',v.original_name,
    'byteSize',v.byte_size,'mediaType',v.detected_media_type,'contentAvailable',true,'canDownload',true,
    'uploadedAt',to_char(v.uploaded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')))`;
