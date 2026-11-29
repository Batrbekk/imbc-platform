-- MFR-DEVELOPMENT / IMBC-25 / GEN-08: retain public pointers, check the private review state behind the profile lock.
CREATE OR REPLACE FUNCTION public.agar_request_context(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,p_stable uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p manufacturer_profile%ROWTYPE; l product_line%ROWTYPE; m product_line_requirements_product%ROWTYPE;
 existing_row agar_cdp_record%ROWTYPE; pin jsonb; match_found boolean=false;
BEGIN
 PERFORM agar_request_actor(p_actor,p_org,p_expected_actor,p_expected_org,'maker');
 SELECT * INTO p FROM manufacturer_profile WHERE organization_id=p_org FOR NO KEY UPDATE;
 IF p.id IS NULL OR p.status<>'verified' OR p.verified_at IS NULL
  OR public.manufacturer_portal_lifecycle(p.id,p.organization_id) NOT IN ('verified','pending_changes')
 THEN RETURN jsonb_build_object('profileId',p.id,'status','profile_not_verified'); END IF;
 l=agar_request_current_line(p.id,p_org,p_stable);
 IF l.id IS NULL THEN RETURN jsonb_build_object('profileId',p.id,'status','product_not_current'); END IF;
 SELECT * INTO existing_row FROM agar_cdp_record WHERE product_line_identity_id=p_stable AND profile_id=p.id
  AND organization_id=p_org FOR NO KEY UPDATE;
 IF existing_row.kind='cdp' OR existing_row.requested_by_manufacturer
 THEN RETURN jsonb_build_object('profileId',p.id,'status','already_recorded'); END IF;
 FOR m IN SELECT * FROM product_line_requirements_product
    WHERE product_line_identity_id=p_stable AND organization_id=p_org AND approved_product_line_id=l.id
      AND revoked_at IS NULL ORDER BY technical_requirements_product_id FOR SHARE
 LOOP
   match_found=true;
   pin=agar_request_lock_str(m.technical_requirements_product_id);
   IF pin IS NOT NULL THEN
    RETURN jsonb_build_object('profileId',p.id,'status','eligible','facts',
      pin||jsonb_build_object('actorId',p_actor,'organizationId',p_org,'profileId',p.id,
       'verifiedAt',to_char(p.verified_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
       'stableProductId',p_stable,'sectionRevisionId',l.section_revision_id,'productLineId',l.id,
       'approvedMappingId',m.approval_id,'technicalProductId',m.technical_requirements_product_id));
   END IF;
 END LOOP;
 RETURN jsonb_build_object('profileId',p.id,'status',CASE WHEN match_found THEN 'no_current_str' ELSE 'no_current_match' END);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.agar_request_replay(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,p_stable uuid,p_key uuid,
 p_fingerprint text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE remembered agar_cdp_operation%ROWTYPE;
BEGIN
 PERFORM agar_request_actor(p_actor,p_org,p_expected_actor,p_expected_org,'maker');
 IF p_key IS NULL OR NOT coalesce(p_fingerprint ~ '^[0-9a-f]{64}$',false) THEN RAISE EXCEPTION 'Invalid AGAR key' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('agar:manufacturer-request:'||p_actor::text||':'||p_key::text,0));
 SELECT * INTO remembered FROM agar_cdp_operation WHERE actor_id=p_actor AND idempotency_key=p_key;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF remembered.action IS DISTINCT FROM 'agar_cdp.requested' OR remembered.organization_id IS DISTINCT FROM p_org
  OR remembered.request_fingerprint IS DISTINCT FROM p_fingerprint OR NOT EXISTS(
    SELECT 1 FROM agar_cdp_request_evidence e WHERE e.operation_id=remembered.id AND e.record_id=remembered.record_id
     AND e.organization_id=p_org AND e.product_line_identity_id=p_stable)
 THEN RAISE EXCEPTION 'AGAR idempotency conflict' USING ERRCODE='PAG05'; END IF;
 PERFORM 1 FROM public.manufacturer_profile WHERE id=remembered.profile_id AND organization_id=p_org FOR NO KEY UPDATE;
 IF NOT FOUND OR public.manufacturer_portal_lifecycle(remembered.profile_id,p_org) NOT IN ('verified','pending_changes')
 THEN RAISE EXCEPTION 'AGAR eligibility changed' USING ERRCODE='PAG02'; END IF;
 RETURN agar_request_safe_receipt(remembered);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.site_survey_request_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE entry record; profile_status profile_status; organization_name text;
BEGIN
  PERFORM site_survey_assert_actor(NEW.requested_by,NEW.organization_id,true);
  SELECT p.status,o.name INTO profile_status,organization_name FROM manufacturer_profile p
    JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
    WHERE p.id=NEW.profile_id AND p.organization_id=NEW.organization_id FOR NO KEY UPDATE OF p;
  IF NOT FOUND OR profile_status IS DISTINCT FROM 'verified'::profile_status
    OR public.manufacturer_portal_lifecycle(NEW.profile_id,NEW.organization_id) NOT IN ('verified','pending_changes') THEN
    RAISE EXCEPTION 'Survey request requires an own verified manufacturer profile' USING ERRCODE='23514';
  END IF;
  SELECT a.*,a.xmin::text AS insert_xid INTO entry FROM audit_entries a WHERE a.id=NEW.audit_entry_id;
  IF NOT FOUND OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text
    OR entry.insert_xid::numeric IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296)
    OR entry.user_id IS DISTINCT FROM NEW.requested_by OR entry.organization_id IS DISTINCT FROM NEW.organization_id
    OR entry.action IS DISTINCT FROM 'site_survey.requested' OR entry.object_type IS DISTINCT FROM 'site_survey_request'
    OR entry.object_id IS DISTINCT FROM NEW.id::text OR entry.outcome IS DISTINCT FROM 'ok'
    OR entry.at IS DISTINCT FROM NEW.requested_at OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user'
    OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.requested_by::text
    OR entry.diff->'before' IS DISTINCT FROM 'null'::jsonb OR entry.diff->'after' IS DISTINCT FROM to_jsonb(NEW)
    OR entry.diff->'afterView' IS DISTINCT FROM jsonb_build_object('id',NEW.id,'profileId',NEW.profile_id,
      'organizationId',NEW.organization_id,'organizationName',organization_name,'requestedBy',NEW.requested_by,
      'requestedAt',to_char(NEW.requested_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) THEN
    RAISE EXCEPTION 'Invalid complete transaction-bound survey request audit' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
