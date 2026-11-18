ALTER TYPE "public"."agar_cdp_source" ADD VALUE 'manufacturer_request';--> statement-breakpoint
CREATE TABLE "agar_cdp_request_evidence" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"record_id" uuid NOT NULL,
	"product_line_identity_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"verified_section_revision_id" uuid NOT NULL,
	"product_line_id" uuid NOT NULL,
	"mapping_approval_id" uuid NOT NULL,
	"str_attachment_id" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agar_cdp_request_evidence_record_uq" UNIQUE("record_id")
);
--> statement-breakpoint
CREATE TABLE "product_line_requirements_product" (
	"product_line_identity_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"technical_requirements_product_id" uuid NOT NULL,
	"approved_product_line_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"approved_by" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"revoked_by" uuid,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "product_line_requirements_product_pk" PRIMARY KEY("product_line_identity_id","technical_requirements_product_id"),
	CONSTRAINT "product_line_requirements_approval_uq" UNIQUE("approval_id"),
	CONSTRAINT "product_line_requirements_revocation_ck" CHECK (("product_line_requirements_product"."revoked_by" is null)=("product_line_requirements_product"."revoked_at" is null)
      and "product_line_requirements_product"."revoked_at" >= "product_line_requirements_product"."approved_at")
);
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" DROP CONSTRAINT "agar_cdp_operation_action_ck";--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" DROP CONSTRAINT "agar_cdp_operation_before_ck";--> statement-breakpoint
ALTER TABLE "agar_cdp_request_evidence" ADD CONSTRAINT "agar_cdp_request_evidence_verified_section_revision_id_section_revision_id_fk" FOREIGN KEY ("verified_section_revision_id") REFERENCES "public"."section_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agar_cdp_request_evidence" ADD CONSTRAINT "agar_cdp_request_evidence_mapping_approval_id_audit_entries_id_fk" FOREIGN KEY ("mapping_approval_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agar_cdp_request_evidence" ADD CONSTRAINT "agar_cdp_request_evidence_str_attachment_id_technical_requirements_file_id_fk" FOREIGN KEY ("str_attachment_id") REFERENCES "public"."technical_requirements_file"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agar_cdp_request_evidence" ADD CONSTRAINT "agar_cdp_request_evidence_operation_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."agar_cdp_operation"("id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "agar_cdp_request_evidence" ADD CONSTRAINT "agar_cdp_request_evidence_product_fk" FOREIGN KEY ("product_line_id","product_line_identity_id","organization_id") REFERENCES "public"."product_line"("id","identity_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_line_requirements_product" ADD CONSTRAINT "product_line_requirements_product_technical_requirements_product_id_technical_requirements_product_id_fk" FOREIGN KEY ("technical_requirements_product_id") REFERENCES "public"."technical_requirements_product"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_line_requirements_product" ADD CONSTRAINT "product_line_requirements_product_approval_id_audit_entries_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_line_requirements_product" ADD CONSTRAINT "product_line_requirements_product_approved_by_user_accounts_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_line_requirements_product" ADD CONSTRAINT "product_line_requirements_product_revoked_by_user_accounts_id_fk" FOREIGN KEY ("revoked_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_line_requirements_product" ADD CONSTRAINT "product_line_requirements_identity_fk" FOREIGN KEY ("product_line_identity_id","organization_id") REFERENCES "public"."product_line_identity"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_line_requirements_product" ADD CONSTRAINT "product_line_requirements_approved_line_fk" FOREIGN KEY ("approved_product_line_id","product_line_identity_id","organization_id") REFERENCES "public"."product_line"("id","identity_id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_action_ck" CHECK ("agar_cdp_operation"."action" in ('agar_cdp.created','agar_cdp.updated','agar_cdp.migrated','agar_cdp.requested'));--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_before_ck" CHECK (("agar_cdp_operation"."action"='agar_cdp.requested' or
    ("agar_cdp_operation"."action" in ('agar_cdp.created','agar_cdp.migrated'))=("agar_cdp_operation"."before_record" is null))
    and ("agar_cdp_operation"."before_record" is null)=("agar_cdp_operation"."before_record_hash" is null));--> statement-breakpoint
ALTER TABLE "agar_cdp_record" ADD CONSTRAINT "agar_cdp_record_request_origin_ck" CHECK ("agar_cdp_record"."source"::text<>'manufacturer_request' or
    ("agar_cdp_record"."kind"='agar' and "agar_cdp_record"."requested_by_manufacturer" and "agar_cdp_record"."recorded_by" is null));
--> statement-breakpoint
-- The product designation and STR pin are internal Class F evidence, not the manufacturer's response.
CREATE FUNCTION agar_request_actor(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,p_lane text)
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actual_role text; action_code text; condition_code text;
BEGIN
 PERFORM forecast_require_read_committed();
 SELECT a.role::text INTO actual_role FROM user_accounts a JOIN organizations o ON o.id=a.organization_id
 WHERE a.id=p_actor AND a.organization_id=p_org AND a.state='active'
  AND ((p_lane='maker' AND a.role='manufacturer' AND o.type='manufacturer')
    OR (p_lane IN ('sme-read','sme-edit') AND a.role='expert' AND o.type='imbc'))
 FOR SHARE OF a,o;
 IF NOT FOUND THEN RAISE EXCEPTION 'AGAR access denied' USING ERRCODE='42501'; END IF;
 IF p_expected_actor IS DISTINCT FROM p_actor OR p_expected_org IS DISTINCT FROM p_org
 THEN RAISE EXCEPTION 'AGAR account changed' USING ERRCODE='PAG01'; END IF;
 action_code=CASE p_lane WHEN 'maker' THEN 'tier.request' WHEN 'sme-read' THEN 'imbc_records.read' ELSE 'imbc_records.edit' END;
 condition_code=CASE p_lane WHEN 'maker' THEN 'own_organisation' ELSE 'none' END;
 LOCK TABLE policy_rule IN SHARE MODE;
 IF NOT EXISTS(SELECT 1 FROM policy_rule WHERE role::text=actual_role AND action=action_code AND data_class='c_imbc'
      AND condition::text=condition_code AND effect='allow')
  OR EXISTS(SELECT 1 FROM policy_rule WHERE role::text=actual_role AND action=action_code AND data_class='c_imbc'
      AND (condition::text<>condition_code OR effect='deny'))
 THEN RAISE EXCEPTION 'AGAR access denied' USING ERRCODE='42501'; END IF;
 -- Setup reads product names/groups and STR availability from Class F; even the approval
 -- outcome can disclose that a Class F technical product exists. The same lock holds both grants.
 IF p_lane='sme-edit' AND (
   NOT EXISTS(SELECT 1 FROM policy_rule WHERE role='expert' AND action='forecast.read' AND data_class='f_forecast'
     AND condition='none' AND effect='allow')
   OR EXISTS(SELECT 1 FROM policy_rule WHERE role='expert' AND action='forecast.read' AND data_class='f_forecast'
     AND (condition<>'none' OR effect='deny'))
 ) THEN RAISE EXCEPTION 'AGAR applicability access denied' USING ERRCODE='42501'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_request_current_line(p_profile uuid,p_org uuid,p_stable uuid)
RETURNS product_line LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s profile_section%ROWTYPE; v section_revision%ROWTYPE; l product_line%ROWTYPE;
BEGIN
 SELECT * INTO s FROM profile_section WHERE profile_id=p_profile AND organization_id=p_org AND kind='products' FOR SHARE;
 IF s.verified_revision_id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO v FROM section_revision WHERE id=s.verified_revision_id AND profile_section_id=s.id
  AND organization_id=p_org AND state='verified' FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO l FROM product_line WHERE identity_id=p_stable AND organization_id=p_org AND section_revision_id=v.id FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM product_line_identity WHERE id=p_stable AND organization_id=p_org AND profile_id=p_profile FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN l;
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_request_lock_str(p_product uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE owner_id uuid; attachment technical_requirements_file%ROWTYPE; registered record;
BEGIN
 SELECT p.organization_id INTO owner_id FROM technical_requirements_product p
 JOIN organizations o ON o.id=p.organization_id AND o.type='imbc'
 JOIN dictionary_entry g ON g.id=p.commodity_group_id AND g.retired_at IS NULL
 JOIN dictionary d ON d.id=g.dictionary_id AND d.code='commodity_group'
 WHERE p.id=p_product AND p.retired_at IS NULL FOR SHARE OF p,o,g,d;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT * INTO attachment FROM technical_requirements_file
  WHERE technical_requirements_product_id=p_product AND organization_id=owner_id AND kind='str' AND removed_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 PERFORM 1 FROM file_object WHERE id=attachment.file_object_id AND organization_id=owner_id
  AND purpose='technical_requirements' AND data_class='f_forecast' AND purge_requested_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT id,checksum,storage_verified_at INTO registered FROM file_version
  WHERE id=attachment.file_version_id AND file_object_id=attachment.file_object_id
   AND storage_verified_at IS NOT NULL AND detected_media_type='application/pdf'
   AND checksum ~ '^[0-9a-f]{64}$' AND byte_size BETWEEN 1 AND 26214400 FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 RETURN jsonb_build_object('attachmentId',attachment.id,'versionId',registered.id,'checksum',registered.checksum,
   'storageVerifiedAt',to_char(registered.storage_verified_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_request_context(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,p_stable uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p manufacturer_profile%ROWTYPE; l product_line%ROWTYPE; m product_line_requirements_product%ROWTYPE;
 existing_row agar_cdp_record%ROWTYPE; pin jsonb; match_found boolean=false;
BEGIN
 PERFORM agar_request_actor(p_actor,p_org,p_expected_actor,p_expected_org,'maker');
 SELECT * INTO p FROM manufacturer_profile WHERE organization_id=p_org FOR NO KEY UPDATE;
 IF p.id IS NULL OR p.status<>'verified' OR p.verified_at IS NULL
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
CREATE FUNCTION agar_request_approval_json(m product_line_requirements_product)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN m.approval_id IS NULL THEN NULL ELSE jsonb_build_object(
  'id',m.approval_id,'approvedProductLineId',m.approved_product_line_id,
  'approvedAt',to_char(m.approved_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'revokedAt',to_char(m.revoked_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END
$$;
--> statement-breakpoint
CREATE FUNCTION agar_request_mapping_seal() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE event audit_entries%ROWTYPE; original jsonb;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Retain AGAR mapping history' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
  original=to_jsonb(OLD);
  IF (NEW.product_line_identity_id,NEW.organization_id,NEW.technical_requirements_product_id)
    IS DISTINCT FROM (OLD.product_line_identity_id,OLD.organization_id,OLD.technical_requirements_product_id)
     OR NEW.approval_id=OLD.approval_id THEN RAISE EXCEPTION 'Immutable AGAR mapping identity' USING ERRCODE='23514'; END IF;
 END IF;
 SELECT a.* INTO event FROM audit_entries a WHERE a.id=NEW.approval_id
  AND a.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296);
 IF NOT FOUND OR event.organization_id IS DISTINCT FROM NEW.organization_id
 OR event.user_id IS DISTINCT FROM coalesce(NEW.revoked_by,NEW.approved_by)
 OR event.action IS DISTINCT FROM (CASE WHEN NEW.revoked_at IS NULL THEN 'agar_cdp.applicability_approved' ELSE 'agar_cdp.applicability_revoked' END)
 OR event.at IS DISTINCT FROM coalesce(NEW.revoked_at,NEW.approved_at) OR event.object_type<>'product_line_requirements_product'
 OR event.object_id IS DISTINCT FROM NEW.product_line_identity_id::text OR event.outcome<>'ok'
 OR event.diff->'before' IS DISTINCT FROM coalesce(original,'null'::jsonb)
 OR event.diff->'after' IS DISTINCT FROM to_jsonb(NEW)
 THEN RAISE EXCEPTION 'AGAR applicability requires exact SME change event' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER agar_request_mapping_seal BEFORE INSERT OR UPDATE OR DELETE ON product_line_requirements_product
 FOR EACH ROW EXECUTE FUNCTION agar_request_mapping_seal();
--> statement-breakpoint
CREATE TRIGGER agar_request_mapping_no_truncate BEFORE TRUNCATE ON product_line_requirements_product
 FOR EACH STATEMENT EXECUTE FUNCTION agar_cdp_append_only();
--> statement-breakpoint
CREATE TRIGGER agar_request_evidence_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON agar_cdp_request_evidence
 FOR EACH STATEMENT EXECUTE FUNCTION agar_cdp_append_only();
--> statement-breakpoint
CREATE FUNCTION agar_applicability_read(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,
 p_profile uuid,p_stable uuid,p_search text,p_after uuid,p_size int)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p manufacturer_profile%ROWTYPE; l product_line%ROWTYPE; result jsonb; more uuid;
BEGIN
 PERFORM agar_request_actor(p_actor,p_org,p_expected_actor,p_expected_org,'sme-edit');
 IF p_size IS NULL OR p_size NOT BETWEEN 1 AND 100 OR length(p_search)>240
 THEN RAISE EXCEPTION 'Invalid AGAR page' USING ERRCODE='22023'; END IF;
 SELECT * INTO p FROM manufacturer_profile WHERE id=p_profile FOR NO KEY UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM product_line_identity WHERE id=p_stable AND profile_id=p_profile AND organization_id=p.organization_id)
 THEN RAISE EXCEPTION 'AGAR product not found' USING ERRCODE='PAG03'; END IF;
 IF p.status='verified' AND p.verified_at IS NOT NULL THEN l=agar_request_current_line(p.id,p.organization_id,p_stable); END IF;
 IF l.id IS NULL THEN RETURN jsonb_build_object('verifiedProduct',NULL,'candidates','[]'::jsonb,'nextAfter',NULL); END IF;
 WITH page AS (
   SELECT t.id,t.organization_id,t.commodity_group_id,t.product_label,t.retired_at,
     (t.retired_at IS NOT NULL OR g.retired_at IS NOT NULL) AS retired,
     agar_request_approval_json(m) AS approval,row_number() OVER(ORDER BY t.id) AS seq
   FROM technical_requirements_product t JOIN organizations o ON o.id=t.organization_id AND o.type='imbc'
   JOIN dictionary_entry g ON g.id=t.commodity_group_id
   JOIN dictionary d ON d.id=g.dictionary_id AND d.code='commodity_group'
   LEFT JOIN product_line_requirements_product m ON m.product_line_identity_id=p_stable
     AND m.organization_id=p.organization_id AND m.technical_requirements_product_id=t.id
   WHERE (p_after IS NULL OR t.id>p_after) AND ((t.retired_at IS NULL AND g.retired_at IS NULL) OR m.approval_id IS NOT NULL)
     AND (p_search IS NULL OR strpos(lower(t.product_label),lower(p_search))>0)
   ORDER BY t.id LIMIT p_size+1
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('technicalProductId',id,'commodityGroupId',commodity_group_id,
     'productLabel',product_label,'retired',retired,'approval',approval,
     'hasLiveStr',NOT retired AND EXISTS(SELECT 1 FROM technical_requirements_live_pdf(page.id,page.organization_id) f WHERE f.kind='str'))
     ORDER BY id) FILTER (WHERE seq<=p_size),'[]'::jsonb),
     (array_agg(id) FILTER(WHERE seq=p_size AND EXISTS(SELECT 1 FROM page AS extra WHERE extra.seq>p_size)))[1]
 INTO result,more FROM page;
 RETURN jsonb_build_object('verifiedProduct',jsonb_build_object('id',l.id,'sectionRevisionId',l.section_revision_id,
   'nameEn',l.name_en,'nameRu',l.name_ru,'tnVedCode',l.tn_ved_code),'candidates',result,'nextAfter',more);
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_applicability_decide(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,p_profile uuid,
 p_stable uuid,p_line uuid,p_technical uuid,p_approval uuid,p_decision text,p_ip inet)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p manufacturer_profile%ROWTYPE; l product_line%ROWTYPE; current_row product_line_requirements_product%ROWTYPE;
 next_row product_line_requirements_product%ROWTYPE; now_at timestamptz; enabled boolean; action_code text;
BEGIN
 PERFORM agar_request_actor(p_actor,p_org,p_expected_actor,p_expected_org,'sme-edit');
 IF p_decision IS NULL OR p_decision NOT IN ('approve','revoke') THEN RAISE EXCEPTION 'Invalid AGAR decision' USING ERRCODE='22023'; END IF;
 SELECT * INTO p FROM manufacturer_profile WHERE id=p_profile FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AGAR profile not found' USING ERRCODE='PAG03'; END IF;
 IF p.status='verified' AND p.verified_at IS NOT NULL THEN l=agar_request_current_line(p.id,p.organization_id,p_stable); END IF;
 IF l.id IS NULL OR l.id IS DISTINCT FROM p_line THEN RAISE EXCEPTION 'AGAR product revision changed' USING ERRCODE='PAG02'; END IF;
 SELECT * INTO current_row FROM product_line_requirements_product
  WHERE product_line_identity_id=p_stable AND organization_id=p.organization_id AND technical_requirements_product_id=p_technical FOR NO KEY UPDATE;
 IF current_row.approval_id IS DISTINCT FROM p_approval
  OR (p_decision='revoke' AND (current_row.approval_id IS NULL OR current_row.revoked_at IS NOT NULL))
 THEN RAISE EXCEPTION 'AGAR approval changed' USING ERRCODE='PAG02'; END IF;
 SELECT (t.retired_at IS NULL AND g.retired_at IS NULL) INTO enabled FROM technical_requirements_product t
  JOIN organizations o ON o.id=t.organization_id AND o.type='imbc'
  JOIN dictionary_entry g ON g.id=t.commodity_group_id
  JOIN dictionary d ON d.id=g.dictionary_id AND d.code='commodity_group'
  WHERE t.id=p_technical FOR SHARE OF t,o,g,d;
 IF NOT FOUND OR (p_decision='approve' AND NOT enabled) THEN RAISE EXCEPTION 'AGAR technical product unavailable' USING ERRCODE='PAG02'; END IF;
 now_at=clock_timestamp();
 IF p_decision='approve' THEN
  next_row=ROW(p_stable,p.organization_id,p_technical,l.id,uuidv7(),p_actor,now_at,NULL,NULL)::product_line_requirements_product;
  action_code='agar_cdp.applicability_approved';
 ELSE
  next_row=current_row; next_row.approval_id=uuidv7(); next_row.revoked_by=p_actor; next_row.revoked_at=now_at;
  action_code='agar_cdp.applicability_revoked';
 END IF;
 INSERT INTO audit_entries(id,user_id,organization_id,action,object_type,object_id,diff,ip,at)
 VALUES(next_row.approval_id,p_actor,p.organization_id,action_code,'product_line_requirements_product',p_stable::text,
  jsonb_build_object('before',CASE WHEN current_row.approval_id IS NULL THEN NULL ELSE to_jsonb(current_row) END,'after',to_jsonb(next_row)),p_ip,now_at);
 IF current_row.approval_id IS NULL THEN
  INSERT INTO product_line_requirements_product SELECT (next_row).*;
 ELSE
  UPDATE product_line_requirements_product SET approved_product_line_id=next_row.approved_product_line_id,
    approval_id=next_row.approval_id,approved_by=next_row.approved_by,approved_at=next_row.approved_at,
    revoked_by=next_row.revoked_by,revoked_at=next_row.revoked_at
  WHERE product_line_identity_id=p_stable AND technical_requirements_product_id=p_technical;
 END IF;
 RETURN jsonb_build_object('technicalProductId',p_technical,'approval',agar_request_approval_json(next_row));
END $$;
--> statement-breakpoint
-- A manufacturer can only create the canonical 'requested' row or add a true request fact
-- to an already existing AGAR. Neither SME nor migration action seals handle this action.
DROP TRIGGER a_agar_cdp_operation_seal ON agar_cdp_operation;
--> statement-breakpoint
CREATE TRIGGER a_agar_cdp_operation_seal BEFORE INSERT ON agar_cdp_operation FOR EACH ROW
 WHEN (NEW.action IN ('agar_cdp.created','agar_cdp.updated')) EXECUTE FUNCTION agar_cdp_operation_seal();
--> statement-breakpoint
CREATE FUNCTION agar_cdp_request_seal() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE proof agar_cdp_request_evidence%ROWTYPE; entry audit_entries%ROWTYPE;
 refreshed jsonb; before_state jsonb; after_state jsonb; after_row agar_cdp_record%ROWTYPE; maker_account uuid;
BEGIN
 PERFORM 1 FROM agar_cdp_request_evidence e WHERE e.operation_id=NEW.id
   AND e.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296) FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'AGAR request proof missing' USING ERRCODE='23514'; END IF;
 SELECT * INTO proof FROM agar_cdp_request_evidence WHERE operation_id=NEW.id;
 IF proof.record_id IS DISTINCT FROM NEW.record_id OR proof.organization_id IS DISTINCT FROM NEW.organization_id
   OR proof.requested_at IS DISTINCT FROM NEW.recorded_at OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text
 THEN RAISE EXCEPTION 'AGAR request transaction scope changed' USING ERRCODE='23514'; END IF;
 maker_account=NEW.actor_id;
 refreshed=agar_request_context(maker_account,NEW.organization_id,maker_account,NEW.organization_id,proof.product_line_identity_id);
 IF refreshed->>'status' IS DISTINCT FROM 'eligible' OR refreshed->>'profileId' IS DISTINCT FROM NEW.profile_id::text
  OR refreshed#>>'{facts,productLineId}' IS DISTINCT FROM proof.product_line_id::text
  OR refreshed#>>'{facts,sectionRevisionId}' IS DISTINCT FROM proof.verified_section_revision_id::text
  OR refreshed#>>'{facts,approvedMappingId}' IS DISTINCT FROM proof.mapping_approval_id::text
  OR refreshed#>>'{facts,attachmentId}' IS DISTINCT FROM proof.str_attachment_id::text
 THEN RAISE EXCEPTION 'AGAR request evidence changed' USING ERRCODE='23514'; END IF;
 SELECT agar_cdp_native_row(to_jsonb(r)) INTO before_state FROM agar_cdp_record r
  WHERE r.product_line_identity_id=proof.product_line_identity_id AND r.profile_id=NEW.profile_id
    AND r.organization_id=NEW.organization_id FOR NO KEY UPDATE;
 SELECT a.* INTO entry FROM audit_entries a WHERE a.id=NEW.audit_entry_id
     AND a.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296);
 IF NOT FOUND OR entry.organization_id IS DISTINCT FROM NEW.organization_id OR entry.user_id IS DISTINCT FROM NEW.actor_id
  OR entry.action IS DISTINCT FROM NEW.action OR entry.object_type IS DISTINCT FROM 'agar_cdp_record'
  OR entry.object_id IS DISTINCT FROM NEW.record_id::text OR entry.outcome IS DISTINCT FROM 'ok'
  OR entry.at IS DISTINCT FROM proof.requested_at OR entry.diff->>'operationId' IS DISTINCT FROM NEW.id::text
  OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user' OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.actor_id::text
  OR entry.diff->>'requestFingerprint' IS DISTINCT FROM NEW.request_fingerprint
  OR entry.diff->'before' IS DISTINCT FROM coalesce(before_state,'null'::jsonb)
  OR NEW.before_record IS DISTINCT FROM before_state
 THEN RAISE EXCEPTION 'AGAR request audit differs' USING ERRCODE='23514'; END IF;
 after_state=entry.diff->'after';
 IF jsonb_typeof(after_state) IS DISTINCT FROM 'object' OR after_state IS DISTINCT FROM NEW.after_record
  OR agar_cdp_native_row(after_state) IS DISTINCT FROM after_state
 THEN RAISE EXCEPTION 'AGAR request exact state missing' USING ERRCODE='23514'; END IF;
 after_row=jsonb_populate_record(null::agar_cdp_record,after_state);
 IF after_row.id IS DISTINCT FROM NEW.record_id OR after_row.profile_id IS DISTINCT FROM NEW.profile_id
  OR after_row.organization_id IS DISTINCT FROM NEW.organization_id
  OR after_row.product_line_identity_id IS DISTINCT FROM proof.product_line_identity_id
  OR after_row.kind IS DISTINCT FROM 'agar'::agar_cdp_kind OR after_row.requested_by_manufacturer IS DISTINCT FROM true
 THEN RAISE EXCEPTION 'AGAR request changes canonical ownership' USING ERRCODE='23514'; END IF;
 IF before_state IS NULL THEN
  IF after_row.source::text IS DISTINCT FROM 'manufacturer_request' OR after_row.status IS DISTINCT FROM 'requested'::agar_cdp_status
   OR after_row.recorded_by IS NOT NULL OR after_row.created_at IS DISTINCT FROM proof.requested_at
   OR after_row.updated_at IS DISTINCT FROM proof.requested_at OR after_row.comment IS NOT NULL
   OR after_row.execution_percent IS NOT NULL OR after_row.report_file_id IS NOT NULL OR after_row.report_file_version_id IS NOT NULL
  THEN RAISE EXCEPTION 'AGAR request cannot create SME facts' USING ERRCODE='23514'; END IF;
 ELSE
  IF before_state->>'requested_by_manufacturer' IS DISTINCT FROM 'false'
   OR jsonb_set(before_state,ARRAY['requested_by_manufacturer'],'true') IS DISTINCT FROM after_state
  THEN RAISE EXCEPTION 'AGAR request must preserve the SME or migration row' USING ERRCODE='23514'; END IF;
 END IF;
 IF after_row.report_file_id IS NOT NULL THEN
  PERFORM 1 FROM file_object WHERE id=after_row.report_file_id FOR SHARE;
  PERFORM 1 FROM file_version WHERE id=after_row.report_file_version_id FOR SHARE;
 END IF;
 IF entry.diff->'beforeView' IS DISTINCT FROM agar_cdp_record_view(before_state)
  OR entry.diff->'afterView' IS DISTINCT FROM agar_cdp_record_view(after_state)
  OR NEW.response_receipt IS DISTINCT FROM entry.diff->'afterView'
 THEN RAISE EXCEPTION 'AGAR request receipt differs from sealed state' USING ERRCODE='23514'; END IF;
 NEW.before_record_hash=agar_cdp_row_hash(before_state); NEW.after_record_hash=agar_cdp_row_hash(after_state);
 NEW.before_file_object_id=(before_state->>'report_file_id')::uuid;
 NEW.before_file_version_id=(before_state->>'report_file_version_id')::uuid;
 NEW.after_file_object_id=after_row.report_file_id; NEW.after_file_version_id=after_row.report_file_version_id;
 NEW.response_hash=agar_cdp_row_hash(NEW.response_receipt);
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER a_agar_cdp_request_seal BEFORE INSERT ON agar_cdp_operation FOR EACH ROW
 WHEN (NEW.action='agar_cdp.requested') EXECUTE FUNCTION agar_cdp_request_seal();
--> statement-breakpoint
CREATE FUNCTION agar_request_safe_receipt(op agar_cdp_operation)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',op.record_id,'profileId',op.profile_id,
 'productLineIdentityId',op.after_record->>'product_line_identity_id','kind',op.after_record->>'kind',
 'status',op.after_record->>'status','disposition',CASE WHEN op.before_record IS NULL THEN 'created' ELSE 'attached' END)
$$;
--> statement-breakpoint
CREATE FUNCTION agar_request_replay(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,p_stable uuid,p_key uuid,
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
 RETURN agar_request_safe_receipt(remembered);
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_request_submit(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,p_stable uuid,p_key uuid,
 p_fingerprint text,p_expected_facts jsonb,p_ip inet)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE context jsonb; facts jsonb; replay jsonb; before_row agar_cdp_record%ROWTYPE; after_row agar_cdp_record%ROWTYPE;
 before_state jsonb; after_state jsonb; before_view jsonb; after_view jsonb; requested_at timestamptz; sealed agar_cdp_operation%ROWTYPE;
 op_id uuid; audit_id uuid; actual_profile uuid;
BEGIN
 replay=agar_request_replay(p_actor,p_org,p_expected_actor,p_expected_org,p_stable,p_key,p_fingerprint);
 IF replay IS NOT NULL THEN RETURN replay; END IF;
 context=agar_request_context(p_actor,p_org,p_expected_actor,p_expected_org,p_stable);
 IF context->>'status'='already_recorded' THEN RAISE EXCEPTION 'AGAR already recorded' USING ERRCODE='PAG04'; END IF;
 facts=context->'facts';
 IF context->>'status' IS DISTINCT FROM 'eligible' OR facts IS NULL OR facts IS DISTINCT FROM p_expected_facts
 THEN RAISE EXCEPTION 'AGAR eligibility changed' USING ERRCODE='PAG02'; END IF;
 actual_profile=(context->>'profileId')::uuid;
 SELECT * INTO before_row FROM agar_cdp_record WHERE product_line_identity_id=p_stable
  AND organization_id=p_org AND profile_id=actual_profile FOR NO KEY UPDATE;
 requested_at=clock_timestamp(); op_id=uuidv7(); audit_id=uuidv7();
 IF before_row.id IS NULL THEN
  after_row.id=uuidv7();after_row.product_line_identity_id=p_stable;after_row.profile_id=actual_profile;
  after_row.organization_id=p_org;after_row.kind='agar';after_row.status='requested';after_row.requested_by_manufacturer=true;
  after_row.source='manufacturer_request';after_row.created_at=requested_at;after_row.updated_at=requested_at;
 ELSE
  after_row=before_row; after_row.requested_by_manufacturer=true;
  before_state=agar_cdp_native_row(to_jsonb(before_row));
  IF after_row.report_file_id IS NOT NULL THEN
   PERFORM 1 FROM file_object WHERE id=after_row.report_file_id FOR SHARE;
   PERFORM 1 FROM file_version WHERE id=after_row.report_file_version_id FOR SHARE;
  END IF;
 END IF;
 after_state=agar_cdp_native_row(to_jsonb(after_row)); before_view=agar_cdp_record_view(before_state);
 after_view=agar_cdp_record_view(after_state);
 INSERT INTO audit_entries(id,user_id,organization_id,action,object_type,object_id,diff,ip,at)
 VALUES(audit_id,p_actor,p_org,'agar_cdp.requested','agar_cdp_record',after_row.id::text,
  jsonb_build_object('operationId',op_id,'actor',jsonb_build_object('type','user','id',p_actor),'requestFingerprint',p_fingerprint,
    'before',coalesce(before_state,'null'::jsonb),'after',after_state,'beforeView',before_view,'afterView',after_view),p_ip,requested_at);
 INSERT INTO agar_cdp_request_evidence(operation_id,record_id,product_line_identity_id,organization_id,
  verified_section_revision_id,product_line_id,mapping_approval_id,str_attachment_id,requested_at)
 VALUES(op_id,after_row.id,p_stable,p_org,(facts->>'sectionRevisionId')::uuid,(facts->>'productLineId')::uuid,
   (facts->>'approvedMappingId')::uuid,(facts->>'attachmentId')::uuid,requested_at);
 INSERT INTO agar_cdp_operation(id,record_id,profile_id,organization_id,actor_id,action,idempotency_key,request_fingerprint,
   audit_entry_id,before_record,after_record,response_receipt,recorded_at)
 VALUES(op_id,after_row.id,actual_profile,p_org,p_actor,'agar_cdp.requested',p_key,p_fingerprint,audit_id,before_state,
   after_state,after_view,requested_at)
 RETURNING * INTO sealed;
 PERFORM set_config('imbc.agar_cdp_operation_id',op_id::text,true);
 IF before_row.id IS NULL THEN
  INSERT INTO agar_cdp_record SELECT (after_row).*;
 ELSE
  UPDATE agar_cdp_record SET requested_by_manufacturer=true WHERE id=after_row.id;
 END IF;
 RETURN agar_request_safe_receipt(sealed);
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_request_inbox(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,p_after uuid,p_size int)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE result jsonb; more uuid;
BEGIN
 PERFORM agar_request_actor(p_actor,p_org,p_expected_actor,p_expected_org,'sme-read');
 IF p_size IS NULL OR p_size NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid AGAR inbox page' USING ERRCODE='22023'; END IF;
 WITH page AS (
  SELECT e.operation_id,r.id,r.profile_id,r.product_line_identity_id,r.status,e.requested_at,
    o.name AS organization_name,l.name_en,l.name_ru,row_number() OVER(ORDER BY e.operation_id DESC) AS seq
  FROM agar_cdp_request_evidence e JOIN agar_cdp_operation op ON op.id=e.operation_id AND op.action='agar_cdp.requested'
  JOIN agar_cdp_record r ON r.id=e.record_id AND r.organization_id=e.organization_id
  JOIN organizations o ON o.id=e.organization_id
  JOIN product_line l ON l.id=e.product_line_id AND l.identity_id=e.product_line_identity_id AND l.organization_id=e.organization_id
  WHERE (p_after IS NULL OR e.operation_id<p_after)
  ORDER BY e.operation_id DESC LIMIT p_size+1
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'profileId',profile_id,'productLineIdentityId',product_line_identity_id,
  'organizationName',organization_name,'productNameEn',name_en,'productNameRu',name_ru,'status',status,
  'requestedAt',to_char(requested_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY operation_id DESC)
  FILTER (WHERE seq<=p_size),'[]'::jsonb),
  (array_agg(operation_id) FILTER(WHERE seq=p_size AND EXISTS(SELECT 1 FROM page AS extra WHERE extra.seq>p_size)))[1]
 INTO result,more FROM page;
 RETURN jsonb_build_object('items',result,'nextAfter',more);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agar_request_actor(uuid,uuid,uuid,uuid,text),
 agar_request_current_line(uuid,uuid,uuid),agar_request_lock_str(uuid),agar_request_context(uuid,uuid,uuid,uuid,uuid),
 agar_request_approval_json(product_line_requirements_product),agar_request_mapping_seal(),
 agar_applicability_read(uuid,uuid,uuid,uuid,uuid,uuid,text,uuid,int),
 agar_applicability_decide(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,inet),
 agar_cdp_request_seal(),agar_request_safe_receipt(agar_cdp_operation),
 agar_request_replay(uuid,uuid,uuid,uuid,uuid,uuid,text),agar_request_submit(uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb,inet),
 agar_request_inbox(uuid,uuid,uuid,uuid,uuid,int) FROM PUBLIC;
