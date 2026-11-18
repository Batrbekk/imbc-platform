CREATE TABLE "forecast_preparation_approval" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_sha256" text NOT NULL,
	"source_bytes" integer NOT NULL,
	"horizon_end_year" integer NOT NULL,
	"approved_aliases" jsonb NOT NULL,
	"approved_tn_ved_codes" jsonb NOT NULL,
	"classification_labels" jsonb NOT NULL,
	"reference_sha256" text NOT NULL,
	"statement" text NOT NULL,
	"approved_by" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "forecast_preparation_approval_audit_entry_id_unique" UNIQUE("audit_entry_id"),
	CONSTRAINT "forecast_preparation_exact_scope_uq" UNIQUE("approved_by","organization_id","source_sha256","source_bytes","horizon_end_year","reference_sha256"),
	CONSTRAINT "forecast_preparation_hashes_ck" CHECK ("forecast_preparation_approval"."source_sha256" ~ '^[0-9a-f]{64}$' and "forecast_preparation_approval"."reference_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "forecast_preparation_source_ck" CHECK ("forecast_preparation_approval"."source_bytes" between 1 and 67108864 and "forecast_preparation_approval"."horizon_end_year" between 1000 and 9999),
	CONSTRAINT "forecast_preparation_statement_ck" CHECK ("forecast_preparation_approval"."statement" = 'imbc_retained_forecast_prepared_v1' and jsonb_typeof("forecast_preparation_approval"."approved_aliases") = 'object' and jsonb_typeof("forecast_preparation_approval"."approved_tn_ved_codes") = 'array' and jsonb_typeof("forecast_preparation_approval"."classification_labels") = 'array')
);
--> statement-breakpoint
ALTER TABLE "forecast_intake_source" ADD COLUMN "preparation_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "forecast_preparation_approval" ADD CONSTRAINT "forecast_preparation_approval_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_preparation_approval" ADD CONSTRAINT "forecast_prepare_actor_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_preparation_approval" ADD CONSTRAINT "forecast_prepare_org_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_intake_source" ADD CONSTRAINT "forecast_intake_preparation_fk" FOREIGN KEY ("preparation_approval_id") REFERENCES "public"."forecast_preparation_approval"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_intake_source" ADD CONSTRAINT "forecast_intake_preparation_ck" CHECK ("forecast_intake_source"."preparation_approval_id" is not null) NOT VALID;
--> statement-breakpoint
-- Keep legitimate historical 0046 drafts, but require human preparation for every new receipt.
DROP FUNCTION public.forecast_intake_stage(uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet);
--> statement-breakpoint
DROP FUNCTION public.forecast_intake_lookup(uuid,uuid,text,integer,jsonb);
--> statement-breakpoint
CREATE FUNCTION public.forecast_evidence_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Forecast preparation evidence is immutable' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER forecast_preparation_approval_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_preparation_approval
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_evidence_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_intake_receipt_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_intake_source
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_evidence_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_preparation_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_entries
FOR EACH ROW WHEN (OLD.action IN ('forecast.preparation.approved','forecast.staged'))
EXECUTE FUNCTION public.forecast_evidence_immutable();
--> statement-breakpoint
CREATE FUNCTION public.forecast_require_read_committed() RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Forecast preparation requires READ COMMITTED' USING ERRCODE='25000';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_preparation_reference(p_actor uuid,p_org uuid,p_sha text,p_horizon integer,p_aliases jsonb)
RETURNS TABLE(tn_ved_codes jsonb,reference_sha256 text,classification_labels jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE codes jsonb; labels jsonb;
BEGIN
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  PERFORM public.forecast_require_read_committed();
  -- The 0021 statement trigger and dictionary admin service take this key exclusively.
  -- Acquire it before any entry reads/row locks, including the official TN VED membership scan.
  -- VOLATILE commands take a fresh READ COMMITTED snapshot after any wait, and the shared
  -- transaction lock holds the reference stable through the approval or draft commit.
  PERFORM pg_advisory_xact_lock_shared(2146711107,3);
  codes=public.forecast_intake_reference(p_actor,p_org,p_aliases);
  -- Keep translated classification labels stable while preparing the evidence or accepting the draft.
  -- The entries and their parents are already checked/locked by forecast_intake_reference.
  LOCK TABLE public.dictionary_entry_translation IN SHARE MODE;
  WITH named AS (
    SELECT DISTINCT (a.item->>'dictionaryEntryId')::uuid AS id
      FROM jsonb_each(p_aliases) j CROSS JOIN LATERAL jsonb_array_elements(j.value) a(item)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'dictionary',d.code,'code',e.code,'parent',e.parent_entry_id,
    'names',coalesce((SELECT jsonb_object_agg(t.language::text,t.name) FROM public.dictionary_entry_translation t
      WHERE t.dictionary_entry_id=e.id),'{}'::jsonb)) ORDER BY e.id),'[]'::jsonb) INTO labels
  FROM named n JOIN public.dictionary_entry e ON e.id=n.id JOIN public.dictionary d ON d.id=e.dictionary_id;
  RETURN QUERY SELECT codes,encode(sha256(convert_to(jsonb_build_object('sourceSha256',p_sha,'horizonEndYear',p_horizon,'aliases',p_aliases,
    'labels',labels,'tnVed',codes)::text,'UTF8')),'hex'),labels;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_preparation_approve(p_actor uuid,p_org uuid,p_sha text,p_size integer,p_horizon integer,
 p_aliases jsonb,p_expected_ref text,p_statement text,p_ip inet)
RETURNS TABLE(approval_id uuid,source_sha256 text,horizon_end_year integer,reference_sha256 text,approved_by uuid,
 approved_at timestamptz,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE original public.forecast_preparation_approval%ROWTYPE; new_id uuid; audit_id uuid; ref text; at_time timestamptz; labels jsonb; codes jsonb;
BEGIN
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 67108864
    OR p_horizon IS NULL OR p_horizon NOT BETWEEN 1000 AND 9999
    OR p_expected_ref IS NULL OR p_expected_ref !~ '^[0-9a-f]{64}$'
    OR p_statement IS DISTINCT FROM 'imbc_retained_forecast_prepared_v1'
  THEN RAISE EXCEPTION 'Explicit Forecast preparation statement required' USING ERRCODE='PFI07'; END IF;
  PERFORM public.forecast_require_read_committed();
  PERFORM pg_advisory_xact_lock(hashtextextended('forecast-prepare:'||p_actor::text||':'||p_org::text||':'||p_sha||':'||p_expected_ref||':'||p_horizon::text,0));
  SELECT a.* INTO original FROM public.forecast_preparation_approval a WHERE a.approved_by=p_actor AND a.organization_id=p_org
    AND a.source_sha256=p_sha AND a.source_bytes=p_size AND a.horizon_end_year=p_horizon AND a.reference_sha256=p_expected_ref;
  IF FOUND THEN
    IF original.approved_aliases IS DISTINCT FROM p_aliases
    THEN RAISE EXCEPTION 'Forecast prepared reference changed' USING ERRCODE='PFI03'; END IF;
    RETURN QUERY SELECT original.id,original.source_sha256,original.horizon_end_year,original.reference_sha256,
      original.approved_by,original.approved_at,true;
    RETURN;
  END IF;
  SELECT r.reference_sha256,r.classification_labels,r.tn_ved_codes INTO STRICT ref,labels,codes FROM public.forecast_preparation_reference(p_actor,p_org,p_sha,p_horizon,p_aliases) r;
  IF ref IS DISTINCT FROM p_expected_ref
  THEN RAISE EXCEPTION 'Forecast reviewed reference has changed' USING ERRCODE='PFI03'; END IF;
  new_id=gen_random_uuid();
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
  VALUES(p_actor,p_org,'forecast.preparation.approved','forecast_preparation_approval',new_id::text,
    jsonb_build_object('sourceSha256',p_sha,'sourceBytes',p_size,'horizonEndYear',p_horizon,
      'referenceSha256',ref,'statement',p_statement,'authority',
      jsonb_build_object('role','administrator','action','forecast.manage','dataClass','f_forecast')),p_ip) RETURNING id,at INTO audit_id,at_time;
  INSERT INTO public.forecast_preparation_approval(id,source_sha256,source_bytes,horizon_end_year,approved_aliases,
    approved_tn_ved_codes,classification_labels,reference_sha256,statement,approved_by,organization_id,approved_at,audit_entry_id)
  VALUES(new_id,p_sha,p_size,p_horizon,p_aliases,codes,labels,ref,p_statement,p_actor,p_org,at_time,audit_id);
  RETURN QUERY SELECT new_id,p_sha,p_horizon,ref,p_actor,at_time,false;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_preparation_match(p_actor uuid,p_org uuid,p_approval uuid,p_sha text,p_size integer,
 p_horizon integer,p_aliases jsonb) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE approval public.forecast_preparation_approval%ROWTYPE;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  SELECT a.* INTO approval FROM public.forecast_preparation_approval a
  WHERE a.id=p_approval AND a.approved_by=p_actor AND a.organization_id=p_org;
  IF NOT FOUND
  THEN RAISE EXCEPTION 'Forecast preparation approval required' USING ERRCODE='PFI04'; END IF;
  IF approval.source_sha256 IS DISTINCT FROM p_sha OR approval.source_bytes IS DISTINCT FROM p_size
    OR approval.horizon_end_year IS DISTINCT FROM p_horizon OR approval.approved_aliases IS DISTINCT FROM p_aliases
  THEN RAISE EXCEPTION 'Forecast preparation approval does not match workbook metadata' USING ERRCODE='PFI05'; END IF;
  RETURN approval.reference_sha256;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_preparation_codes(p_actor uuid,p_org uuid,p_approval uuid,p_sha text,p_size integer,
 p_horizon integer,p_aliases jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE approved_reference text; current_reference record;
BEGIN
  approved_reference=public.forecast_preparation_match(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases);
  SELECT * INTO STRICT current_reference FROM public.forecast_preparation_reference(p_actor,p_org,p_sha,p_horizon,p_aliases);
  IF current_reference.reference_sha256 IS DISTINCT FROM approved_reference
  THEN RAISE EXCEPTION 'Forecast prepared reference has changed' USING ERRCODE='PFI03'; END IF;
  RETURN current_reference.tn_ved_codes;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_intake_lookup(p_actor uuid,p_org uuid,p_approval uuid,p_sha text,p_size integer,
 p_horizon integer,p_aliases jsonb)
RETURNS TABLE(version_id uuid,source_sha256 text,horizon_end_year int,source_rows int,draft_rows int,withheld_rows int,
 issue_count int,imported_by uuid,preparation_approval_id uuid,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior public.forecast_intake_source%ROWTYPE; v public.forecast_version%ROWTYPE; approved_reference text; prior_reference text;
BEGIN
  approved_reference=public.forecast_preparation_match(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases);
  SELECT s.* INTO prior FROM public.forecast_intake_source s WHERE s.source_sha256=p_sha;
  IF NOT FOUND THEN RETURN; END IF;
  IF prior.preparation_approval_id IS NULL
  THEN RAISE EXCEPTION 'Historical Forecast draft has no recorded preparation approval' USING ERRCODE='PFI06'; END IF;
  SELECT v0.* INTO STRICT v FROM public.forecast_version v0 WHERE v0.id=prior.version_id;
  SELECT a.reference_sha256 INTO STRICT prior_reference FROM public.forecast_preparation_approval a
    WHERE a.id=prior.preparation_approval_id;
  IF v.horizon_end_year IS DISTINCT FROM p_horizon OR prior.approved_aliases IS DISTINCT FROM p_aliases
    OR prior_reference IS DISTINCT FROM approved_reference
  THEN RAISE EXCEPTION 'Forecast source was already staged with different reference input' USING ERRCODE='PFI01'; END IF;
  RETURN QUERY SELECT v.id,prior.source_sha256,v.horizon_end_year,prior.source_rows,prior.draft_rows,
    prior.withheld_rows,prior.issue_count,v.imported_by,prior.preparation_approval_id,true;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_intake_stage(p_actor uuid,p_org uuid,p_approval uuid,p_sha text,p_size integer,p_horizon integer,
 p_aliases jsonb,p_tn_ved jsonb,p_lines jsonb,p_issues jsonb,p_ip inet)
RETURNS TABLE(version_id uuid,source_sha256 text,horizon_end_year int,source_rows int,draft_rows int,withheld_rows int,issue_count int,imported_by uuid,preparation_approval_id uuid,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_id uuid; a_id uuid; n_lines int; n_issues int; n_withheld int; prior record; codes jsonb; prior_lock_timeout text;
BEGIN
  PERFORM public.forecast_preparation_match(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases);
  IF p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 67108864
    OR p_horizon IS NULL OR p_horizon NOT BETWEEN 1000 AND 9999
    OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_typeof(p_issues) IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'Invalid Forecast intake' USING ERRCODE='22023'; END IF;
  PERFORM public.forecast_require_read_committed();
  -- This is the only prolonged wait: equivalent admin submissions normally wait for the same batch receipt.
  prior_lock_timeout=current_setting('lock_timeout');
  PERFORM set_config('lock_timeout','45s',true);
  PERFORM pg_advisory_xact_lock(hashtextextended('forecast-intake:'||p_sha,0));
  PERFORM set_config('lock_timeout',prior_lock_timeout,true);
  SELECT * INTO prior FROM public.forecast_intake_lookup(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases);
  IF FOUND THEN
    RETURN QUERY SELECT prior.version_id,prior.source_sha256,prior.horizon_end_year,prior.source_rows,
      prior.draft_rows,prior.withheld_rows,prior.issue_count,prior.imported_by,prior.preparation_approval_id,prior.replayed;
    RETURN;
  END IF;
  codes=public.forecast_preparation_codes(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases);
  IF codes IS DISTINCT FROM p_tn_ved THEN RAISE EXCEPTION 'Forecast TN VED snapshot changed' USING ERRCODE='PFI03'; END IF;
  IF jsonb_array_length(p_lines)>249999 OR jsonb_array_length(p_issues)>2249991
  THEN RAISE EXCEPTION 'Invalid Forecast row counts' USING ERRCODE='22023'; END IF;

  INSERT INTO public.forecast_version(horizon_end_year,imported_by) VALUES(p_horizon,p_actor) RETURNING id INTO v_id;
  INSERT INTO public.forecast_line(forecast_version_id,row_number,source_id,kpved_code,kpved_name,kpved_entry_id,
    tn_ved_code,commodity_id,subcommodity_id,description,unit_id,total_quantity)
  SELECT v_id,x."rowNumber",x."sourceId",x."kpvedCode",x."kpvedName",x."kpvedEntryId",x."tnVedCode",x."commodityId",
    x."subcommodityId",x.description,x."unitId",x."totalQuantity"
  FROM jsonb_to_recordset(p_lines) x("rowNumber" integer,"sourceId" text,"kpvedCode" text,"kpvedName" text,
    "kpvedEntryId" uuid,"tnVedCode" text,"commodityId" uuid,"subcommodityId" uuid,description text,"unitId" uuid,"totalQuantity" numeric);
  GET DIAGNOSTICS n_lines=ROW_COUNT;
  INSERT INTO public.forecast_import_issue(forecast_version_id,row_number,field,problem,source_values)
  SELECT v_id,x."rowNumber",x.field,x.problem,x."sourceValues"
  FROM jsonb_to_recordset(p_issues) x("rowNumber" integer,field text,problem text,"sourceValues" jsonb);
  GET DIAGNOSTICS n_issues=ROW_COUNT;
  SELECT count(DISTINCT i.row_number)::int INTO n_withheld FROM public.forecast_import_issue i WHERE i.forecast_version_id=v_id;
  IF EXISTS(SELECT 1 FROM public.forecast_line l JOIN public.forecast_import_issue i
     ON i.forecast_version_id=l.forecast_version_id AND i.row_number=l.row_number WHERE l.forecast_version_id=v_id)
  THEN RAISE EXCEPTION 'A withheld Forecast source row cannot be staged as an accepted line' USING ERRCODE='23514'; END IF;
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
  VALUES(p_actor,p_org,'forecast.staged','forecast_version',v_id::text,
    jsonb_build_object('preparationApprovalId',p_approval,'sourceSha256',p_sha,'horizonEndYear',p_horizon,'sourceRows',n_lines+n_withheld,
      'draftRows',n_lines,'withheldRows',n_withheld,'issueCount',n_issues),p_ip) RETURNING id INTO a_id;
  INSERT INTO public.forecast_intake_source(version_id,source_sha256,source_bytes,sheet_name,source_rows,draft_rows,withheld_rows,
    issue_count,approved_aliases,approved_tn_ved_codes,audit_entry_id,preparation_approval_id)
  VALUES(v_id,p_sha,p_size,'consolidated',n_lines+n_withheld,n_lines,n_withheld,n_issues,p_aliases,codes,a_id,p_approval);
  RETURN QUERY SELECT v_id,p_sha,p_horizon,n_lines+n_withheld,n_lines,n_withheld,n_issues,p_actor,p_approval,false;
END $$;
--> statement-breakpoint
REVOKE ALL ON TABLE public.forecast_preparation_approval FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_evidence_immutable(), public.forecast_require_read_committed(), public.forecast_preparation_reference(uuid,uuid,text,integer,jsonb),
 public.forecast_preparation_approve(uuid,uuid,text,integer,integer,jsonb,text,text,inet),
 public.forecast_preparation_match(uuid,uuid,uuid,text,integer,integer,jsonb),
 public.forecast_preparation_codes(uuid,uuid,uuid,text,integer,integer,jsonb),
 public.forecast_intake_lookup(uuid,uuid,uuid,text,integer,integer,jsonb),
 public.forecast_intake_stage(uuid,uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet) FROM PUBLIC;
