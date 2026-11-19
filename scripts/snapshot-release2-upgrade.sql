\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL statement_timeout = '15s';

-- Only accept a freshly owned synthetic database. This check runs before any
-- fixture table access. The caller still owns endpoint and writer isolation.
SELECT current_database() ~ '^imbc_r2_upgrade_[a-f0-9]{16}$'
  AND :'lab_nonce' ~ '^[a-f0-9]{32}$'
  AND current_database() = 'imbc_r2_upgrade_' || left(:'lab_nonce', 16)
  AND coalesce(shobj_description(oid, 'pg_database') = 'imbc:r1-upgrade-fixture:' || :'lab_nonce', false)
  AS fixture_database
FROM pg_database WHERE datname = current_database() \gset
\if :fixture_database
\else
SELECT 'not a marked synthetic upgrade database'::integer;
\endif

WITH frozen(name, body) AS (
  SELECT 'accounts', to_jsonb(t) FROM public.user_accounts t
  UNION ALL SELECT 'profiles', to_jsonb(t) FROM public.manufacturer_profile t
  UNION ALL SELECT 'sections', to_jsonb(t) FROM public.profile_section t
  UNION ALL SELECT 'sectionRevisions', to_jsonb(t) FROM public.section_revision t
  UNION ALL SELECT 'catalog', to_jsonb(t) FROM public.catalog_visible t
  UNION ALL SELECT 'catalogSectionLinks', to_jsonb(t) FROM public.catalog_projection_section t
  UNION ALL SELECT 'catalogFacets', to_jsonb(t) FROM public.catalog_profile_facet t
  UNION ALL SELECT 'dueDiligence', to_jsonb(t) FROM public.due_diligence_record t
  UNION ALL SELECT 'files', to_jsonb(t) FROM public.file_object t
  UNION ALL SELECT 'fileVersions', to_jsonb(t) FROM public.file_version t
  UNION ALL SELECT 'survey', to_jsonb(t) FROM public.site_survey_record t
  UNION ALL SELECT 'surveyOperations', to_jsonb(t) FROM public.site_survey_operation t
  UNION ALL SELECT 'surveyPublication', to_jsonb(t) FROM public.site_survey_publication_state t
  UNION ALL SELECT 'surveyOutbox', to_jsonb(t) FROM public.site_survey_notice_outbox t
  UNION ALL SELECT 'legacyImbcSource', to_jsonb(t) FROM public.imbc_requests t
  UNION ALL SELECT 'legacyOperatorSource', to_jsonb(t) FROM public.operator_requests t
  UNION ALL SELECT 'legacyCaptures', to_jsonb(t) FROM public.request_legacy_capture t
  UNION ALL SELECT 'legacyMappings', to_jsonb(t) FROM public.request_legacy_mapping t
  UNION ALL SELECT 'imbcRequests', to_jsonb(t) FROM public.imbc_request t
  UNION ALL SELECT 'operatorRequests', to_jsonb(t) FROM public.operator_request t
  UNION ALL SELECT 'operatorParties', to_jsonb(t) FROM public.operator_request_party t
  UNION ALL SELECT 'requestOperations', to_jsonb(t) FROM public.request_operation t
  UNION ALL SELECT 'requestOutbox', to_jsonb(t) FROM public.request_notification_outbox t
  UNION ALL SELECT 'policyRules', to_jsonb(t) FROM public.policy_rule t
  UNION ALL SELECT 'ndaVersions', to_jsonb(t) FROM public.nda_version t
  UNION ALL SELECT 'accountNda', to_jsonb(t) FROM public.account_nda_acceptance t
  UNION ALL SELECT 'profileNda', to_jsonb(t) FROM public.nda_acceptance t
  UNION ALL SELECT 'ndaBridge', to_jsonb(t) FROM public.nda_acceptance_bridge t
  UNION ALL SELECT 'audit', to_jsonb(t) FROM public.audit_entries t
  UNION ALL SELECT 'queueJobs', to_jsonb(t) FROM pgboss.job t
), row_hash AS (
  SELECT name, encode(sha256(convert_to(body::text, 'UTF8')), 'hex') AS value FROM frozen
), groups AS (
  SELECT name, jsonb_build_object(
    'count', count(*), 'sha256',
    encode(sha256(convert_to(string_agg(value, '' ORDER BY value COLLATE "C"), 'UTF8')), 'hex')
  ) AS result
  FROM row_hash GROUP BY name
), fixture AS (
  SELECT
    :'verified_profile_id'::uuid AS verified_id,
    :'draft_profile_id'::uuid AS draft_id,
    :'maker_account_id'::uuid AS account_id,
    :'draft_account_id'::uuid AS draft_account_id,
    :'section_revision_ids'::jsonb AS revisions,
    :'initial_nda_version'::integer AS nda_version,
    :'survey_id'::uuid AS survey_id,
    :'survey_object_id'::uuid AS survey_object_id,
    :'survey_version_id'::uuid AS survey_version_id,
    :'survey_sha256'::text AS survey_sha256,
    :'operator_request_id'::uuid AS request_id
)
SELECT jsonb_build_object(
  'schema', 'imbc.release2-upgrade-snapshot.v1',
  'database', jsonb_build_object(
    'name', current_database(),
    'oid', (SELECT oid::text FROM pg_database WHERE datname = current_database()),
    'systemId', (SELECT system_identifier::text FROM pg_catalog.pg_control_system()),
    'majorVersion', current_setting('server_version_num')::integer / 10000
  ),
  'journal', (SELECT jsonb_agg(jsonb_build_array(id, hash, created_at::text) ORDER BY id) FROM drizzle.__drizzle_migrations),
  'groups', (SELECT jsonb_object_agg(name, result) FROM groups),
  'checks', jsonb_build_object(
    'verifiedVisible', EXISTS (
      SELECT 1 FROM public.manufacturer_profile p
      JOIN public.catalog_visible c ON c.profile_id = p.id AND c.organization_id = p.organization_id
      JOIN public.due_diligence_record d ON d.profile_id = p.id AND d.organization_id = p.organization_id
      WHERE p.id = f.verified_id AND p.status = 'verified' AND d.result = 'green'
        AND public.catalog_projection_current(p.id)
    ),
    'draftHidden', f.draft_id <> f.verified_id AND EXISTS (
      SELECT 1 FROM public.manufacturer_profile p WHERE p.id = f.draft_id AND p.status = 'draft'
      AND NOT EXISTS (SELECT 1 FROM public.catalog_visible c WHERE c.profile_id = p.id)
    ),
    'sevenVerifiedSections', jsonb_typeof(f.revisions) = 'object'
      AND 7 = (SELECT count(*) FROM jsonb_object_keys(f.revisions))
      AND 7 = (
      SELECT count(*) FROM public.profile_section s
      JOIN public.catalog_projection_section c ON c.profile_section_id = s.id AND c.kind = s.kind
        AND c.section_revision_id = s.verified_revision_id AND c.profile_id = s.profile_id
        AND c.organization_id = s.organization_id
      WHERE s.profile_id = f.verified_id AND f.revisions->>s.kind::text = s.verified_revision_id::text
    ),
    'catalogRegionFacet', EXISTS (
      SELECT 1 FROM public.catalog_profile_facet t
      JOIN public.catalog_visible c ON c.profile_id = t.profile_id AND c.organization_id = t.organization_id
      WHERE t.profile_id = f.verified_id AND t.facet = 'region' AND t.code <> ''
    ),
    'surveyReportBound', EXISTS (
      SELECT 1 FROM public.site_survey_record s
      JOIN public.file_version v ON v.id = s.file_version_id AND v.file_object_id = s.file_object_id
      JOIN public.catalog_visible c ON c.profile_id = s.profile_id AND c.organization_id = s.organization_id
      JOIN public.site_survey_operation o ON o.survey_record_id = s.id AND o.profile_id = s.profile_id
        AND o.organization_id = s.organization_id
      WHERE s.id = f.survey_id AND s.profile_id = f.verified_id AND s.result = 'yes' AND s.source = 'expert'
        AND v.id = f.survey_version_id AND v.file_object_id = f.survey_object_id
        AND c.site_surveyed AND v.byte_size > 0 AND v.checksum = f.survey_sha256
        AND f.survey_sha256 ~ '^[a-f0-9]{64}$'
    ),
    'surveyNoticeLinked', EXISTS (
      SELECT 1 FROM public.site_survey_notice_outbox n
      JOIN public.site_survey_publication_state s ON s.profile_id = n.profile_id
        AND s.organization_id = n.organization_id AND s.generation = n.generation
      WHERE n.survey_record_id = f.survey_id AND n.profile_id = f.verified_id
        AND s.site_surveyed AND n.generation >= 1
    ),
    'currentRequestLinked', EXISTS (
      SELECT 1 FROM public.operator_request r
      JOIN public.operator_request_party p ON p.operator_request_id = r.id
      JOIN public.request_operation o ON o.operator_request_id = r.id
      WHERE r.id = f.request_id AND r.profile_id = f.verified_id AND r.status = 'open' AND r.legacy_source_id IS NULL
    ),
    'legacyMappedAndUnresolved', EXISTS (
      SELECT 1 FROM public.request_legacy_mapping m
      JOIN public.request_legacy_capture c USING (source_table, source_id)
      JOIN public.operator_request r ON r.id = m.operator_request_id AND r.legacy_source_id = c.source_id
        AND r.legacy_source_hash = c.original_hash
      JOIN public.operator_request_party p ON p.operator_request_id = r.id
      WHERE c.source_table = 'operator_requests' AND c.original_record->>'profile_id' = r.profile_id::text
        AND c.original_record->>'free_text' = 'Synthetic linked legacy request ' || :'lab_nonce'
        AND r.profile_id <> f.verified_id AND r.profile_id <> f.draft_id
    ) AND EXISTS (
      SELECT 1 FROM public.request_legacy_mapping m
      JOIN public.request_legacy_capture c USING (source_table, source_id)
      WHERE c.source_table = 'imbc_requests' AND m.imbc_request_id IS NULL AND m.operator_request_id IS NULL
        AND c.original_record->>'subject' = 'Synthetic unresolved R1 ' || :'lab_nonce'
        AND m.issue_codes = ARRAY['timestamp_invalid']::text[]
    ),
    'currentFixtureNdaLinked', f.nda_version = 1 AND f.account_id <> f.draft_account_id AND NOT EXISTS (
      SELECT 1 FROM (VALUES (f.verified_id, f.account_id), (f.draft_id, f.draft_account_id)) x(profile_id, account_id)
      WHERE NOT EXISTS (
        SELECT 1 FROM public.account_nda_acceptance a
        JOIN public.nda_version v ON v.id = a.nda_version_id
        JOIN public.manufacturer_profile p ON p.id = x.profile_id AND p.organization_id = a.organization_id
        WHERE a.user_account_id = x.account_id AND v.is_current AND v.version_number = f.nda_version
          AND (
            EXISTS (SELECT 1 FROM public.nda_acceptance n
              WHERE n.profile_id = p.id AND n.organization_id = p.organization_id
                AND n.nda_version_id = v.id AND n.account_nda_acceptance_id = a.id)
            OR EXISTS (SELECT 1 FROM public.nda_acceptance_bridge b
              WHERE b.profile_id = p.id AND b.organization_id = p.organization_id
                AND b.nda_version_id = v.id AND b.account_nda_acceptance_id = a.id)
          )
      )
    ),
    'quiescentFixtureQueue', EXISTS (
      SELECT 1 FROM public.request_operation o
      JOIN public.request_notification_outbox n ON n.operation_id = o.id
      JOIN pgboss.job j ON j.data->>'eventKey' = n.event_key AND j.data->>'rule' = n.rule
        AND j.data #>> '{related,type}' = 'request_operation'
        AND j.data #>> '{related,id}' = o.id::text
      WHERE o.operator_request_id = f.request_id AND o.action = 'operator_request.sent'
        AND n.rule = 'NOT-13' AND j.name = 'notify' AND j.state IN ('created','retry')
        AND j.data->>'profileId' = f.verified_id::text
    ) AND NOT EXISTS (SELECT 1 FROM pgboss.job WHERE state = 'active'),
    'restrictedAppRole', EXISTS (
      SELECT 1 FROM pg_roles r JOIN pg_database d ON d.datname = current_database()
      WHERE r.rolname = 'imbc_app' AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls
        AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
        AND r.oid <> d.datdba AND has_database_privilege(r.oid, d.oid, 'CONNECT')
        AND has_schema_privilege(r.oid, 'public', 'USAGE')
        AND NOT has_schema_privilege(r.oid, 'public', 'CREATE')
        AND has_table_privilege(r.oid, 'public.audit_entries', 'INSERT')
        AND NOT has_table_privilege(r.oid, 'public.audit_entries', 'UPDATE')
        AND NOT has_table_privilege(r.oid, 'public.audit_entries', 'DELETE')
        AND NOT has_table_privilege(r.oid, 'public.audit_entries', 'TRUNCATE')
    )
  )
) FROM fixture f;
ROLLBACK;
