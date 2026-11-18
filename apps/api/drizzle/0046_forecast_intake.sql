CREATE TABLE "forecast_intake_source" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"source_sha256" text NOT NULL,
	"source_bytes" integer NOT NULL,
	"sheet_name" text NOT NULL,
	"source_rows" integer NOT NULL,
	"draft_rows" integer NOT NULL,
	"withheld_rows" integer NOT NULL,
	"issue_count" integer NOT NULL,
	"approved_aliases" jsonb NOT NULL,
	"approved_tn_ved_codes" jsonb NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "forecast_intake_source_source_sha256_unique" UNIQUE("source_sha256"),
	CONSTRAINT "forecast_intake_source_audit_entry_id_unique" UNIQUE("audit_entry_id"),
	CONSTRAINT "forecast_intake_digest_ck" CHECK ("forecast_intake_source"."source_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "forecast_intake_source_ck" CHECK ("forecast_intake_source"."source_bytes" between 1 and 67108864 and "forecast_intake_source"."sheet_name" = 'consolidated'),
	CONSTRAINT "forecast_intake_row_counts_ck" CHECK ("forecast_intake_source"."source_rows" between 0 and 249999 and "forecast_intake_source"."draft_rows" >= 0 and "forecast_intake_source"."withheld_rows" >= 0 and "forecast_intake_source"."draft_rows" + "forecast_intake_source"."withheld_rows" = "forecast_intake_source"."source_rows" and "forecast_intake_source"."issue_count" >= "forecast_intake_source"."withheld_rows"),
	CONSTRAINT "forecast_intake_reference_ck" CHECK (jsonb_typeof("forecast_intake_source"."approved_aliases") = 'object' and jsonb_typeof("forecast_intake_source"."approved_tn_ved_codes") = 'array')
);
--> statement-breakpoint
ALTER TABLE "forecast_intake_source" ADD CONSTRAINT "forecast_intake_source_version_id_forecast_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_intake_source" ADD CONSTRAINT "forecast_intake_source_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- ADM-12/13: administrators can append drafts through one operation, with no publication grants.
CREATE FUNCTION public.forecast_intake_assert_admin(p_actor uuid,p_org uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
  WHERE a.id=p_actor AND a.organization_id=p_org AND a.state='active' AND a.role='administrator' AND o.type='imbc'
  FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forecast staging not allowed' USING ERRCODE='42501'; END IF;
  LOCK TABLE public.policy_rule IN SHARE MODE;
  IF NOT EXISTS(SELECT 1 FROM public.policy_rule WHERE role='administrator' AND data_class='f_forecast'
      AND action='forecast.manage' AND condition='none' AND effect='allow')
    OR EXISTS(SELECT 1 FROM public.policy_rule WHERE role='administrator' AND data_class='f_forecast'
      AND action='forecast.manage' AND effect='deny')
  THEN RAISE EXCEPTION 'Forecast staging not allowed' USING ERRCODE='42501'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_intake_reference(p_actor uuid,p_org uuid,p_aliases jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE size_expected int; size_allowed int; codes jsonb;
BEGIN
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF jsonb_typeof(p_aliases) IS DISTINCT FROM 'object'
    OR (p_aliases-ARRAY['commodities','subcommodities','units','kpved'])<>'{}'::jsonb
    OR jsonb_typeof(p_aliases->'commodities') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_aliases->'subcommodities') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_aliases->'units') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_aliases->'kpved') IS DISTINCT FROM 'array'
    OR pg_column_size(p_aliases) > 16777216
  THEN RAISE EXCEPTION 'Invalid Forecast reference submission' USING ERRCODE='PFI02'; END IF;
  size_expected=jsonb_array_length(p_aliases->'commodities')+jsonb_array_length(p_aliases->'subcommodities')
     +jsonb_array_length(p_aliases->'units')+jsonb_array_length(p_aliases->'kpved');
  IF size_expected > 110000 THEN RAISE EXCEPTION 'Invalid Forecast reference submission' USING ERRCODE='PFI02'; END IF;
  WITH candidates AS (
    SELECT k.kind, e.item FROM (VALUES ('commodities','forecast_commodity'),('subcommodities','forecast_subcommodity'),
      ('units','unit'),('kpved','kpved')) k(key,kind) CROSS JOIN LATERAL jsonb_array_elements(p_aliases->k.key) e(item)
  ) SELECT count(*)::int INTO size_allowed FROM (
    SELECT e.id FROM candidates c
    JOIN public.dictionary_entry e ON e.id=(c.item->>'dictionaryEntryId')::uuid AND e.retired_at IS NULL
    JOIN public.dictionary d ON d.id=e.dictionary_id AND d.code=c.kind
    WHERE jsonb_typeof(c.item->'source')='string' AND c.item->>'source' ~ '[^[:space:]]'
      AND (c.item-ARRAY['source','dictionaryEntryId','parentCommodityId'])='{}'::jsonb
      AND (c.kind='forecast_subcommodity' OR NOT (c.item ? 'parentCommodityId'))
      AND (c.kind<>'forecast_subcommodity' OR (e.parent_entry_id=(c.item->>'parentCommodityId')::uuid
        AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_aliases->'commodities') c2 WHERE c2->>'dictionaryEntryId'=e.parent_entry_id::text)))
    ORDER BY e.id FOR SHARE OF e,d
  ) allowed;
  IF size_allowed<>size_expected THEN RAISE EXCEPTION 'Forecast alias requires a current approved dictionary identity' USING ERRCODE='PFI02'; END IF;
  SELECT coalesce(jsonb_agg(e.code ORDER BY e.code COLLATE "C"),'[]'::jsonb) INTO codes
  FROM public.dictionary_entry e JOIN public.dictionary d ON d.id=e.dictionary_id AND d.code='tn_ved'
  WHERE e.retired_at IS NULL AND e.code ~ '^[0-9]{1,10}$';
  RETURN codes;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_intake_lookup(p_actor uuid,p_org uuid,p_sha text,p_horizon integer,p_aliases jsonb)
RETURNS TABLE(version_id uuid,source_sha256 text,horizon_end_year int,source_rows int,draft_rows int,withheld_rows int,issue_count int,imported_by uuid,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior public.forecast_intake_source%ROWTYPE; v public.forecast_version%ROWTYPE;
BEGIN
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  SELECT s.* INTO prior FROM public.forecast_intake_source s WHERE s.source_sha256=p_sha;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT v0.* INTO STRICT v FROM public.forecast_version v0 WHERE v0.id=prior.version_id;
  IF v.horizon_end_year IS DISTINCT FROM p_horizon OR prior.approved_aliases IS DISTINCT FROM p_aliases
  THEN RAISE EXCEPTION 'Forecast source was already staged with different reference input' USING ERRCODE='PFI01'; END IF;
  RETURN QUERY SELECT v.id,prior.source_sha256,v.horizon_end_year,prior.source_rows,prior.draft_rows,
    prior.withheld_rows,prior.issue_count,v.imported_by,true;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_intake_stage(p_actor uuid,p_org uuid,p_sha text,p_size integer,p_horizon integer,
 p_aliases jsonb,p_tn_ved jsonb,p_lines jsonb,p_issues jsonb,p_ip inet)
RETURNS TABLE(version_id uuid,source_sha256 text,horizon_end_year int,source_rows int,draft_rows int,withheld_rows int,issue_count int,imported_by uuid,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_id uuid; a_id uuid; n_lines int; n_issues int; n_withheld int; prior record; codes jsonb; prior_lock_timeout text;
BEGIN
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 67108864
    OR p_horizon IS NULL OR p_horizon NOT BETWEEN 1000 AND 9999
    OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_typeof(p_issues) IS DISTINCT FROM 'array'
  THEN RAISE EXCEPTION 'Invalid Forecast intake' USING ERRCODE='22023'; END IF;
  -- This is the only prolonged wait: equivalent admin submissions normally wait for the same batch receipt.
  prior_lock_timeout=current_setting('lock_timeout');
  PERFORM set_config('lock_timeout','45s',true);
  PERFORM pg_advisory_xact_lock(hashtextextended('forecast-intake:'||p_sha,0));
  PERFORM set_config('lock_timeout',prior_lock_timeout,true);
  SELECT * INTO prior FROM public.forecast_intake_lookup(p_actor,p_org,p_sha,p_horizon,p_aliases);
  IF FOUND THEN
    RETURN QUERY SELECT prior.version_id,prior.source_sha256,prior.horizon_end_year,prior.source_rows,
      prior.draft_rows,prior.withheld_rows,prior.issue_count,prior.imported_by,prior.replayed;
    RETURN;
  END IF;
  codes=public.forecast_intake_reference(p_actor,p_org,p_aliases);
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
    jsonb_build_object('sourceSha256',p_sha,'horizonEndYear',p_horizon,'sourceRows',n_lines+n_withheld,
      'draftRows',n_lines,'withheldRows',n_withheld,'issueCount',n_issues),p_ip) RETURNING id INTO a_id;
  INSERT INTO public.forecast_intake_source(version_id,source_sha256,source_bytes,sheet_name,source_rows,draft_rows,withheld_rows,
    issue_count,approved_aliases,approved_tn_ved_codes,audit_entry_id)
  VALUES(v_id,p_sha,p_size,'consolidated',n_lines+n_withheld,n_lines,n_withheld,n_issues,p_aliases,codes,a_id);
  RETURN QUERY SELECT v_id,p_sha,p_horizon,n_lines+n_withheld,n_lines,n_withheld,n_issues,p_actor,false;
END $$;
--> statement-breakpoint
REVOKE ALL ON TABLE public.forecast_intake_source FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_intake_assert_admin(uuid,uuid),public.forecast_intake_lookup(uuid,uuid,text,integer,jsonb),
 public.forecast_intake_reference(uuid,uuid,jsonb),public.forecast_intake_stage(uuid,uuid,text,integer,integer,jsonb,jsonb,jsonb,jsonb,inet) FROM PUBLIC;
