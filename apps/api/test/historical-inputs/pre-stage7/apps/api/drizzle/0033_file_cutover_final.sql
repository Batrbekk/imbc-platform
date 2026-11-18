-- Final cutover is refused until exact original versions have explicit checked storage outcomes.
LOCK TABLE file_version IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE ns text; remains boolean;
BEGIN
 -- Inspect every installed real PgBoss schema, including non-default release configuration.
 FOR ns IN SELECT DISTINCT n.nspname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
   WHERE p.proname='delete_queue' AND p.pronargs=1 AND p.proargtypes[0]='text'::regtype LOOP
   IF to_regclass(format('%I.queue',ns)) IS NOT NULL THEN
     EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.queue WHERE name=ANY($1))',ns)
       INTO remains USING ARRAY['scan-file','file-scan','file-scan-sweep'];
     IF remains THEN RAISE EXCEPTION 'Legacy file queues require archived retirement before final cutover' USING ERRCODE='23514'; END IF;
   END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM file_scan_migration_archive) AND NOT EXISTS(SELECT 1 FROM file_cutover_state c
   WHERE c.id='073fe16' AND c.phase='prepared' AND c.legacy_queues_retired_at>=c.prepared_at
     AND c.legacy_drained_at>=coalesce((SELECT max(checked_at) FROM file_storage_reconciliation),c.prepared_at)) THEN
   RAISE EXCEPTION 'Legacy file process IO drain and queue retirement require explicit proof' USING ERRCODE='23514';
 END IF;
 IF EXISTS(SELECT 1 FROM file_scan_migration_archive a
   LEFT JOIN file_version v ON v.id=a.version_id AND v.file_object_id=a.file_object_id
   LEFT JOIN file_object f ON f.id=a.file_object_id
   LEFT JOIN LATERAL(SELECT * FROM file_storage_reconciliation r WHERE r.version_id=a.version_id
     ORDER BY r.checked_at DESC,r.id DESC LIMIT 1) r ON true
   WHERE v.id IS NULL OR f.id IS NULL OR r.id IS NULL OR r.result='storage_unavailable'
     OR r.original_row_hash IS DISTINCT FROM a.original_row_hash
     OR (to_jsonb(v)-'storage_verified_at') IS DISTINCT FROM a.original_row
     OR to_jsonb(f) IS DISTINCT FROM a.file_object_row
     OR a.original_row_hash IS DISTINCT FROM encode(sha256(convert_to(a.original_row::text,'UTF8')),'hex')
     OR a.file_object_row_hash IS DISTINCT FROM encode(sha256(convert_to(a.file_object_row::text,'UTF8')),'hex')
     OR (r.result='verified' AND (r.observed_checksum IS DISTINCT FROM v.checksum OR r.observed_byte_size IS DISTINCT FROM v.byte_size))) THEN
   RAISE EXCEPTION 'Every legacy file requires an exact final storage reconciliation outcome' USING ERRCODE='23514';
 END IF;
END $$;
--> statement-breakpoint
UPDATE file_version v SET storage_verified_at=CASE WHEN r.result='verified' THEN r.checked_at ELSE NULL END
FROM file_scan_migration_archive a JOIN LATERAL(SELECT * FROM file_storage_reconciliation r WHERE r.version_id=a.version_id
 ORDER BY r.checked_at DESC,r.id DESC LIMIT 1) r ON true WHERE v.id=a.version_id;
--> statement-breakpoint
UPDATE file_cutover_state SET phase='finalized',finalized_at=clock_timestamp() WHERE id='073fe16' AND phase='prepared';

--> statement-breakpoint
CREATE OR REPLACE FUNCTION stage3_content_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item jsonb; revision uuid; parent uuid; i integer; n integer;
BEGIN
  -- Both OLD and NEW matter: reparenting must not extract a row from frozen history.
  n := CASE WHEN TG_OP='UPDATE' THEN 2 ELSE 1 END;
  FOR i IN 1..n LOOP
    item := CASE WHEN TG_OP='DELETE' OR (TG_OP='UPDATE' AND i=1) THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
    IF TG_ARGV[0]='direct' THEN revision := (item->>'section_revision_id')::uuid;
    ELSE
      parent := (item->>TG_ARGV[2])::uuid;
      EXECUTE format('SELECT section_revision_id FROM %I WHERE id=$1', TG_ARGV[1]) INTO revision USING parent;
    END IF;
    IF revision IS NULL THEN RAISE EXCEPTION 'stage 3: content parent not found' USING ERRCODE='23503'; END IF;
    PERFORM stage3_assert_content_mutable(revision, (item->>'organization_id')::uuid, NULLIF(TG_ARGV[3],''));
  END LOOP;
  IF TG_TABLE_NAME='revision_file_version' AND TG_OP <> 'DELETE' THEN
    -- Lock the file in the same revision -> file order as submission and replacement.
    PERFORM 1 FROM file_object WHERE id=NEW.file_object_id FOR SHARE;
    PERFORM v.id FROM file_version v JOIN file_object f ON f.id=v.file_object_id
      WHERE v.id=NEW.file_version_id AND v.file_object_id=NEW.file_object_id AND f.organization_id=NEW.organization_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'stage 3: snapshot version not found' USING ERRCODE='23503'; END IF;
    IF NOT file_content_available(NEW.file_version_id) THEN
      RAISE EXCEPTION 'stage 3: snapshot content is unavailable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION profile_review_decision_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE assignment review_assignment%ROWTYPE;
BEGIN
  -- Close/reassignment waits for this decision, and the post-wait read observes its final assignee.
  SELECT * INTO assignment FROM review_assignment WHERE id=NEW.review_assignment_id FOR UPDATE;
  IF assignment.closed_at IS NOT NULL OR assignment.expert_id IS DISTINCT FROM NEW.expert_id THEN
    RAISE EXCEPTION 'decision requires the current open assigned expert' USING ERRCODE='23514';
  END IF;
  IF NEW.decided_at < assignment.received_at THEN RAISE EXCEPTION 'decision predates submission' USING ERRCODE='23514'; END IF;
  PERFORM a.id FROM user_accounts a JOIN organizations o ON o.id=a.organization_id
    WHERE a.id=NEW.expert_id AND a.role='expert' AND a.state='active' AND o.type='imbc' FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'decision actor must be an active IMBC expert' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM review_assignment_section m JOIN section_revision r ON r.id=m.section_revision_id
      WHERE m.review_assignment_id=NEW.review_assignment_id AND m.profile_section_id=NEW.profile_section_id
        AND m.section_revision_id=NEW.subject_revision_id AND m.organization_id=NEW.organization_id
        AND m.review_required AND r.state<>'working' AND r.submitted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'decision requires this exact changed frozen assignment subject' USING ERRCODE='23514';
  END IF;
  IF NEW.certificate_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM certificate
      WHERE id=NEW.certificate_id AND section_revision_id=NEW.subject_revision_id AND organization_id=NEW.organization_id AND NOT not_held) THEN
    RAISE EXCEPTION 'certificate decision is outside exact map or is an ISO absence declaration' USING ERRCODE='23514';
  END IF;
  IF NEW.document_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM document
      WHERE id=NEW.document_id AND section_revision_id=NEW.subject_revision_id AND organization_id=NEW.organization_id) THEN
    RAISE EXCEPTION 'document decision is outside exact map' USING ERRCODE='23514';
  END IF;
  IF NEW.file_version_id IS NOT NULL THEN
    PERFORM v.id FROM revision_file_version f JOIN file_version v ON v.id=f.file_version_id AND v.file_object_id=f.file_object_id
      WHERE f.section_revision_id=NEW.subject_revision_id AND f.organization_id=NEW.organization_id
        AND f.file_object_id=NEW.file_object_id AND f.file_version_id=NEW.file_version_id AND v.storage_verified_at IS NOT NULL FOR SHARE OF v;
    IF NOT FOUND THEN RAISE EXCEPTION 'file decision must use the exact registered captured version in the map' USING ERRCODE='23514'; END IF;
  END IF;
  -- Never trust supplied decidedAt, UUID order or a caller decision_order for effective latest outcome.
  -- Sequence allocation happens AFTER assignment lock/validation, cache=1, and is globally monotonic.
  NEW.decision_order := nextval('profile_review_decision_order_seq');
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION diligence_report_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE binding record; old_json jsonb=CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) ELSE '{}'::jsonb END;
BEGIN
  -- All file objects are locked in UUID order, matching the upload replacement/cleanup parent lock.
  PERFORM 1 FROM file_object f WHERE f.id IN (NEW.report_file_id,NEW.enhanced_report_file_id) ORDER BY f.id FOR SHARE;
  FOR binding IN SELECT NEW.report_file_id AS file_id,NEW.report_file_version_id AS version_id,'due_diligence_report' AS purpose,
      old_json->>'report_file_id' AS old_file,old_json->>'report_file_version_id' AS old_version
    UNION ALL SELECT NEW.enhanced_report_file_id,NEW.enhanced_report_file_version_id,'enhanced_due_diligence_report',
      old_json->>'enhanced_report_file_id',old_json->>'enhanced_report_file_version_id'
  LOOP
    IF binding.file_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM file_object f JOIN file_version v ON v.file_object_id=f.id
      WHERE f.id=binding.file_id AND f.organization_id=NEW.organization_id AND f.data_class='c_imbc'
        AND f.purpose::text=binding.purpose AND f.purge_requested_at IS NULL AND v.id=binding.version_id AND v.storage_verified_at IS NOT NULL
        AND ((binding.old_file=binding.file_id::text AND binding.old_version=binding.version_id::text)
          OR v.version_number=(SELECT max(version_number) FROM file_version WHERE file_object_id=f.id))) THEN
      RAISE EXCEPTION 'Invalid diligence report owner/version' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION profile_review_unlock_revision_retained(p_source uuid,p_revision uuid,p_profile uuid,p_org uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM review_assignment a
    JOIN review_assignment_section m ON m.review_assignment_id=a.id AND m.profile_id=a.profile_id AND m.organization_id=a.organization_id
    JOIN section_revision r ON r.id=m.section_revision_id AND r.profile_section_id=m.profile_section_id AND r.organization_id=m.organization_id
    WHERE a.id=p_source AND a.profile_id=p_profile AND a.organization_id=p_org
      AND a.close_reason='manufacturer_unlock' AND a.closed_at IS NOT NULL
      AND m.section_revision_id=p_revision AND r.state<>'working' AND r.submitted_at IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM revision_file_version f
        JOIN file_version v ON v.id=f.file_version_id AND v.file_object_id=f.file_object_id
        JOIN file_object o ON o.id=f.file_object_id AND o.organization_id=f.organization_id
        WHERE f.section_revision_id=p_revision AND f.organization_id=p_org
          AND (v.storage_verified_at IS NULL OR o.purge_requested_at IS NOT NULL)))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION site_survey_record_view(p_row jsonb) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN p_row IS NULL OR p_row='null'::jsonb THEN 'null'::jsonb ELSE
    jsonb_build_object('id',r.id,'profileId',r.profile_id,'organizationId',r.organization_id,
      'visitStartedOn',r.visit_started_on,'visitEndedOn',r.visit_ended_on,'result',r.result,
      'reportFileId',r.file_object_id,'reportFileVersionId',r.file_version_id,'reportFileVersionNumber',v.version_number,
      'expiresOn',r.expires_on,'comment',r.comment,'source',r.source,'recordedBy',r.recorded_by,
      'recordedAt',to_char(r.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'updatedAt',to_char(r.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'needsReconciliation',false,'recordedByName',a.full_name,
      'report',CASE WHEN r.file_object_id IS NULL THEN NULL ELSE jsonb_build_object(
        'fileId',r.file_object_id,'versionId',v.id,'versionNumber',v.version_number,'originalName',v.original_name,
        'byteSize',v.byte_size,'mediaType',v.detected_media_type,'contentAvailable',v.storage_verified_at IS NOT NULL AND f.purge_requested_at IS NULL,
        'uploadedAt',to_char(v.uploaded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'canDownload',v.storage_verified_at IS NOT NULL AND f.purge_requested_at IS NULL) END) END
  FROM jsonb_populate_record(NULL::site_survey_record,coalesce(nullif(p_row,'null'::jsonb),'{}'::jsonb)) r
  LEFT JOIN file_object f ON f.id=r.file_object_id AND f.organization_id=r.organization_id
    AND f.purpose='site_survey_report' AND f.data_class='c_imbc'
  LEFT JOIN file_version v ON v.id=r.file_version_id AND v.file_object_id=f.id
  LEFT JOIN user_accounts a ON a.id=r.recorded_by
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION site_survey_operation_seal() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE entry record; actual_before jsonb; after_row site_survey_record%ROWTYPE;
  before_state jsonb; after_state jsonb; report record;
BEGIN
  IF NEW.view_contract_version IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'New survey operation requires the current receipt contract' USING ERRCODE='23514';
  END IF;
  PERFORM site_survey_assert_actor(NEW.actor_id,NEW.organization_id,false);
  PERFORM 1 FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id
    WHERE p.id=NEW.profile_id AND p.organization_id=NEW.organization_id AND o.type='manufacturer'
    FOR NO KEY UPDATE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Survey manufacturer scope does not exist' USING ERRCODE='23514'; END IF;
  SELECT a.*,a.xmin::text AS insert_xid INTO entry FROM audit_entries a WHERE a.id=NEW.audit_entry_id;
  IF NOT FOUND OR entry.organization_id IS DISTINCT FROM NEW.organization_id
    OR entry.user_id IS DISTINCT FROM NEW.actor_id OR entry.object_type IS DISTINCT FROM 'site_survey_record'
    OR entry.object_id IS DISTINCT FROM NEW.survey_record_id::text OR entry.outcome IS DISTINCT FROM 'ok'
    OR entry.action IS DISTINCT FROM NEW.action
    OR entry.diff->>'operationId' IS DISTINCT FROM NEW.id::text
    OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user' OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.actor_id::text
    OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text
    OR entry.insert_xid::numeric IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296)
    OR entry.diff->>'requestFingerprint' IS DISTINCT FROM NEW.request_fingerprint THEN
    RAISE EXCEPTION 'Invalid transaction-bound survey audit operation' USING ERRCODE='23514';
  END IF;
  SELECT to_jsonb(r) INTO actual_before FROM site_survey_record r
    WHERE r.id=NEW.survey_record_id AND r.profile_id=NEW.profile_id AND r.organization_id=NEW.organization_id
    FOR NO KEY UPDATE;
  before_state=entry.diff->'before'; after_state=entry.diff->'after';
  IF before_state IS DISTINCT FROM coalesce(actual_before,'null'::jsonb)
    OR jsonb_typeof(after_state) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Survey before snapshot differs from current record' USING ERRCODE='23514';
  END IF;
  after_row=jsonb_populate_record(NULL::site_survey_record,after_state);
  IF to_jsonb(after_row) IS DISTINCT FROM after_state OR after_row.id IS DISTINCT FROM NEW.survey_record_id
    OR after_row.profile_id IS DISTINCT FROM NEW.profile_id OR after_row.organization_id IS DISTINCT FROM NEW.organization_id
    OR after_row.updated_at IS NULL OR after_row.recorded_at IS NULL OR entry.at IS DISTINCT FROM after_row.updated_at THEN
    RAISE EXCEPTION 'Invalid complete scoped survey after snapshot' USING ERRCODE='23514';
  END IF;
  IF NEW.action='site_survey.updated' THEN
    IF actual_before IS NULL OR (after_state - ARRAY['visit_started_on','visit_ended_on','result','file_object_id',
      'file_version_id','expires_on','comment','updated_at']) IS DISTINCT FROM
      (actual_before - ARRAY['visit_started_on','visit_ended_on','result','file_object_id',
        'file_version_id','expires_on','comment','updated_at'])
      OR after_row.updated_at<=(actual_before->>'updated_at')::timestamptz THEN
      RAISE EXCEPTION 'Survey update changes immutable provenance or clock' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.action='site_survey.created' THEN
    IF actual_before IS NOT NULL OR after_row.source IS DISTINCT FROM 'expert'::survey_source
      OR after_row.recorded_by IS DISTINCT FROM NEW.actor_id OR after_row.recorded_at IS DISTINCT FROM after_row.updated_at
      OR NEW.idempotency_key IS NULL THEN
      RAISE EXCEPTION 'Invalid expert survey creation' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.action='site_survey.legacy_import' THEN
    -- Fully reconciled migration facts only. Unknown legacy dates/source/pins stay in the old table.
    IF actual_before IS NOT NULL OR after_row.source IS DISTINCT FROM 'migration'::survey_source THEN
      RAISE EXCEPTION 'Invalid canonical survey migration intent' USING ERRCODE='23514';
    END IF;
  ELSE RAISE EXCEPTION 'Unknown survey operation' USING ERRCODE='23514'; END IF;
  NEW.before_record_hash=site_survey_row_hash(before_state);
  NEW.after_record_hash=site_survey_row_hash(after_state);
  NEW.before_file_object_id=(before_state->>'file_object_id')::uuid;
  NEW.before_file_version_id=(before_state->>'file_version_id')::uuid;
  NEW.after_file_object_id=after_row.file_object_id;
  NEW.after_file_version_id=after_row.file_version_id;
  -- Normalized old/new FKs keep replaced reports retained independently of JSON audit.
  PERFORM 1 FROM file_object WHERE id IN (NEW.before_file_object_id,NEW.after_file_object_id) ORDER BY id FOR SHARE;
  IF EXISTS(SELECT 1 FROM file_object WHERE id IN (NEW.before_file_object_id,NEW.after_file_object_id)
      AND purge_requested_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Survey report is already claimed for purge' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM file_version WHERE id IN (NEW.before_file_version_id,NEW.after_file_version_id) ORDER BY id FOR SHARE;
  IF after_row.file_object_id IS NOT NULL THEN
    SELECT f.organization_id,f.purpose,f.data_class,v.storage_verified_at,v.detected_media_type,v.byte_size INTO report
      FROM file_object f JOIN file_version v ON v.file_object_id=f.id
      WHERE f.id=after_row.file_object_id AND v.id=after_row.file_version_id;
    IF NOT FOUND OR report.organization_id IS DISTINCT FROM NEW.organization_id
      OR report.purpose IS DISTINCT FROM 'site_survey_report'::file_purpose OR report.data_class IS DISTINCT FROM 'c_imbc'::data_class
      OR report.storage_verified_at IS NULL OR report.byte_size NOT BETWEEN 1 AND 26214400
      OR report.detected_media_type IS NULL OR report.detected_media_type NOT IN ('application/pdf','image/jpeg','image/png',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') THEN
      RAISE EXCEPTION 'Survey report is not exact registered signed evidence' USING ERRCODE='23514';
    END IF;
  END IF;
  IF entry.diff->'beforeView' IS DISTINCT FROM site_survey_record_view(before_state)
    OR entry.diff->'afterView' IS DISTINCT FROM site_survey_record_view(after_state) THEN
    RAISE EXCEPTION 'Survey immutable receipt differs from its complete row' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

--> statement-breakpoint
DROP INDEX "file_version_pending_idx";--> statement-breakpoint
ALTER TABLE "site_survey_operation" ALTER COLUMN "view_contract_version" SET DEFAULT 2;--> statement-breakpoint
ALTER TABLE "file_version" DROP COLUMN "scan_state";--> statement-breakpoint
ALTER TABLE "file_version" DROP COLUMN "scanned_at";--> statement-breakpoint
ALTER TABLE "file_version" DROP COLUMN "rejection_reason";--> statement-breakpoint
ALTER TABLE "site_survey_operation" ADD CONSTRAINT "survey_operation_view_contract_ck" CHECK ("site_survey_operation"."view_contract_version" in (1,2));--> statement-breakpoint
DROP TYPE "public"."file_rejection_reason";--> statement-breakpoint
DROP TYPE "public"."scan_state";