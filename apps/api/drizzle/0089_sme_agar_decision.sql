CREATE TABLE "sme_agar_decision" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"record_id" uuid NOT NULL,
	"product_line_id" uuid NOT NULL,
	"str_attachment_id" uuid NOT NULL,
	"status" text NOT NULL,
	"plan" text NOT NULL,
	"program_year" smallint,
	CONSTRAINT "sme_agar_decision_record_uq" UNIQUE("record_id"),
	CONSTRAINT "sme_agar_decision_status_ck" CHECK ("sme_agar_decision"."status" in ('under_assessment','recommendations_issued','in_implementation','ceased')),
	CONSTRAINT "sme_agar_decision_plan_ck" CHECK (char_length("sme_agar_decision"."plan") between 1 and 10000 and "sme_agar_decision"."plan"=btrim("sme_agar_decision"."plan")),
	CONSTRAINT "sme_agar_decision_year_ck" CHECK ("sme_agar_decision"."program_year" between 2000 and 9999)
);
--> statement-breakpoint
ALTER TABLE "sme_agar_decision" ADD CONSTRAINT "sme_agar_decision_operation_id_agar_cdp_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."agar_cdp_operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_agar_decision" ADD CONSTRAINT "sme_agar_decision_record_id_agar_cdp_record_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."agar_cdp_record"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_agar_decision" ADD CONSTRAINT "sme_agar_decision_product_line_id_product_line_id_fk" FOREIGN KEY ("product_line_id") REFERENCES "public"."product_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_agar_decision" ADD CONSTRAINT "sme_agar_decision_str_attachment_id_technical_requirements_file_id_fk" FOREIGN KEY ("str_attachment_id") REFERENCES "public"."technical_requirements_file"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Private request evidence stays inaccessible to the runtime role. A view of an assessment
-- admits only its current SME and a published requirements document for this concrete product.
CREATE FUNCTION public.sme_agar_field(p_actor uuid,p_imbc uuid,p_profile uuid,p_record uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE ev agar_cdp_request_evidence%ROWTYPE; r agar_cdp_record%ROWTYPE; dec sme_agar_decision%ROWTYPE;
 line product_line%ROWTYPE; active_line product_line%ROWTYPE; tid uuid; owner_id uuid; pin jsonb; ref jsonb; site text; out_dec jsonb;
BEGIN
 PERFORM agar_request_actor(p_actor,p_imbc,p_actor,p_imbc,'sme-edit');
 SELECT * INTO r FROM agar_cdp_record WHERE id=p_record AND profile_id=p_profile AND kind='agar';
 SELECT * INTO ev FROM agar_cdp_request_evidence WHERE record_id=r.id AND organization_id=r.organization_id AND product_line_identity_id=r.product_line_identity_id;
 IF ev.record_id IS NULL THEN RETURN NULL; END IF;
 SELECT e.owner_id INTO owner_id FROM sme_task_event e WHERE e.agar_record_id=r.id ORDER BY e.revision DESC LIMIT 1;
 IF owner_id IS DISTINCT FROM p_actor THEN RETURN NULL; END IF;
 SELECT * INTO dec FROM sme_agar_decision WHERE record_id=r.id;
 active_line=agar_request_current_line(p_profile,r.organization_id,r.product_line_identity_id);
 IF dec.record_id IS NOT NULL THEN SELECT * INTO line FROM product_line WHERE id=dec.product_line_id AND organization_id=r.organization_id;
 ELSIF active_line.id IS NOT NULL THEN line=active_line;
 ELSE SELECT * INTO line FROM product_line WHERE id=ev.product_line_id AND organization_id=r.organization_id; END IF;
 SELECT technical_requirements_product_id INTO tid FROM technical_requirements_file WHERE id=ev.str_attachment_id AND kind='str';
 IF line.id=active_line.id AND EXISTS(SELECT FROM manufacturer_profile WHERE id=p_profile AND status='verified' AND verified_at IS NOT NULL)
   AND EXISTS(SELECT FROM product_line_requirements_product m WHERE m.product_line_identity_id=line.identity_id AND m.organization_id=r.organization_id
      AND m.technical_requirements_product_id=tid AND m.approved_product_line_id=line.id AND m.revoked_at IS NULL FOR SHARE)
 THEN
   pin=agar_request_lock_str(tid);
   IF pin IS NOT NULL AND (dec.record_id IS NULL OR dec.str_attachment_id=(pin->>'attachmentId')::uuid) THEN
     SELECT jsonb_build_object('productId',t.id,'documentId',pin->>'attachmentId','label',t.product_label) INTO ref FROM technical_requirements_product t WHERE t.id=tid;
   END IF;
 END IF;
 -- The position stores a site identity; a current address may be shown only for its current matching position.
 IF line.id=active_line.id AND line.production_site_identity_id IS NOT NULL THEN
   SELECT nullif(concat_ws(', ',ps.address,ps.city),'') INTO site FROM profile_section sec
    JOIN main_information m ON m.section_revision_id=sec.verified_revision_id AND m.organization_id=sec.organization_id
    JOIN production_site ps ON ps.main_information_id=m.id AND ps.organization_id=m.organization_id
    WHERE sec.profile_id=p_profile AND sec.organization_id=r.organization_id AND sec.kind='main_information' AND ps.identity_id=line.production_site_identity_id;
 END IF;
 IF dec.record_id IS NOT NULL THEN
    SELECT jsonb_build_object('status',dec.status,'plan',dec.plan,'at',op.after_record->>'updated_at','programYear',dec.program_year,'operationId',op.id) INTO out_dec
    FROM agar_cdp_operation op WHERE op.id=dec.operation_id AND op.record_id=r.id;
 END IF;
 RETURN jsonb_build_object('profileId',p_profile,'recordId',r.id,
   'expectedUpdatedAt',to_char(r.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
   'product',jsonb_build_object('id',line.identity_id,'productLineId',line.id,'nameRu',line.name_ru,'nameEn',line.name_en,'tnVed',line.tn_ved_code,
     'kpved',coalesce((SELECT jsonb_agg(k.code ORDER BY k.position_in_list,k.id) FROM product_line_kpved k WHERE k.product_line_id=line.id AND k.organization_id=r.organization_id),'[]'::jsonb),
     'site',site,'current',coalesce(line.id=active_line.id,false)), 'str',ref,'decision',out_dec);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.sme_agar_save_decision(p_actor uuid,p_imbc uuid,p_profile uuid,p_record uuid,p_key uuid,p_line uuid,p_document uuid,p_status text,p_plan text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v jsonb; op agar_cdp_operation%ROWTYPE; canonical text; yr integer; member smallint;
BEGIN
 v=sme_agar_field(p_actor,p_imbc,p_profile,p_record);
 IF v IS NULL OR v->'decision'<>'null'::jsonb OR (v#>>'{str,documentId}')::uuid IS DISTINCT FROM p_document
   OR p_document IS NULL OR (v#>>'{product,productLineId}')::uuid IS DISTINCT FROM p_line OR NOT (v#>>'{product,current}')::boolean
 THEN RAISE EXCEPTION 'The assigned position or published STR changed' USING ERRCODE='PAG02'; END IF;
 canonical=CASE p_status WHEN 'under_assessment' THEN NULL WHEN 'recommendations_issued' THEN 'recommendation_issued'
           WHEN 'in_implementation' THEN 'recommendations_in_progress' WHEN 'ceased' THEN 'paused' END;
 SELECT * INTO op FROM agar_cdp_operation WHERE record_id=p_record AND profile_id=p_profile AND idempotency_key=p_key AND actor_id=p_actor
  AND action='agar_cdp.updated' AND transaction_id=pg_current_xact_id()::text;
 IF op.id IS NULL OR p_status NOT IN ('under_assessment','recommendations_issued','in_implementation','ceased')
   OR op.after_record->>'status' IS DISTINCT FROM coalesce(canonical,op.before_record->>'status')
   OR NOT EXISTS(SELECT FROM audit_entries a WHERE a.id=op.audit_entry_id AND a.diff->>'assessmentStatus'=p_status)
   OR p_status='recommendations_issued' AND op.after_file_version_id IS NULL OR op.after_file_version_id IS NOT NULL AND NOT EXISTS(
    SELECT FROM file_version f JOIN file_object o ON o.id=f.file_object_id WHERE f.id=op.after_file_version_id AND f.file_object_id=op.after_file_object_id
    AND f.storage_verified_at IS NOT NULL AND f.detected_media_type='application/pdf' AND o.organization_id=op.organization_id
    AND o.purpose='agar_cdp_report' AND o.data_class='c_imbc' AND o.purge_requested_at IS NULL)
 THEN RAISE EXCEPTION 'The decision must match its sealed operation and PDF' USING ERRCODE='23514'; END IF;
 -- Do not enroll a company because one of its products was assessed.
 yr=extract(year from op.recorded_at at time zone 'Asia/Almaty')::int;
 UPDATE agar_program_participant SET status=p_status,updated_at=op.recorded_at WHERE profile_id=p_profile AND program_year=yr
 RETURNING program_year INTO member;
 INSERT INTO sme_agar_decision(operation_id,record_id,product_line_id,str_attachment_id,status,plan,program_year)
 VALUES(op.id,p_record,p_line,p_document,p_status,p_plan,member);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sme_agar_field(uuid,uuid,uuid,uuid), public.sme_agar_save_decision(uuid,uuid,uuid,uuid,uuid,uuid,uuid,text,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.sme_agar_decision_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN RAISE EXCEPTION 'A recorded assessment decision is immutable' USING ERRCODE='23514'; END $$;
--> statement-breakpoint
CREATE TRIGGER sme_agar_decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.sme_agar_decision FOR EACH STATEMENT EXECUTE FUNCTION public.sme_agar_decision_immutable();

--> statement-breakpoint
-- A structured task conclusion is valid only when backed by its immutable decision. Historical
-- native updates have no marker, and remain a separate history with their original meanings.
CREATE FUNCTION public.sme_agar_check_marker() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT FROM audit_entries a WHERE a.id=NEW.audit_entry_id AND a.diff?'assessmentStatus')
 AND NOT EXISTS(SELECT FROM sme_agar_decision d JOIN audit_entries a ON a.id=NEW.audit_entry_id
   WHERE d.operation_id=NEW.id AND d.record_id=NEW.record_id AND d.status=a.diff->>'assessmentStatus')
 THEN RAISE EXCEPTION 'An assessment marker requires its sealed field decision' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sme_agar_check_marker AFTER INSERT ON public.agar_cdp_operation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sme_agar_check_marker();
