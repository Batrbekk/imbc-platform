CREATE TABLE "forecast_publication" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"operation_key" uuid NOT NULL,
	"previous_version_id" uuid,
	"preparation_approval_id" uuid NOT NULL,
	"scope_sha256" text NOT NULL,
	"scope" jsonb NOT NULL,
	"classification_labels" jsonb NOT NULL,
	"statement" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "forecast_publication_operation_key_unique" UNIQUE("operation_key"),
	CONSTRAINT "forecast_publication_audit_entry_id_unique" UNIQUE("audit_entry_id"),
	CONSTRAINT "forecast_publication_scope_ck" CHECK ("forecast_publication"."scope_sha256" ~ '^[0-9a-f]{64}$'
    and jsonb_typeof("forecast_publication"."scope") = 'object' and jsonb_typeof("forecast_publication"."classification_labels") = 'object'
    and "forecast_publication"."previous_version_id" is distinct from "forecast_publication"."version_id"),
	CONSTRAINT "forecast_publication_attestation_ck" CHECK ("forecast_publication"."statement" = 'imbc_forecast_edition_reviewed_v1')
);
--> statement-breakpoint
CREATE TABLE "forecast_row_resolution" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"operation_key" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"line_payload" jsonb,
	"statement" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "forecast_row_resolution_operation_key_unique" UNIQUE("operation_key"),
	CONSTRAINT "forecast_row_resolution_audit_entry_id_unique" UNIQUE("audit_entry_id"),
	CONSTRAINT "forecast_row_resolution_scope_uq" UNIQUE("version_id","row_number"),
	CONSTRAINT "forecast_row_resolution_row_ck" CHECK ("forecast_row_resolution"."row_number" between 2 and 1048576),
	CONSTRAINT "forecast_row_resolution_kind_ck" CHECK (("forecast_row_resolution"."kind" = 'withhold' and "forecast_row_resolution"."line_payload" is null)
    or ("forecast_row_resolution"."kind" in ('correct','accept_negative') and jsonb_typeof("forecast_row_resolution"."line_payload") is not distinct from 'object')),
	CONSTRAINT "forecast_row_resolution_attestation_ck" CHECK ("forecast_row_resolution"."reason" ~ '[^[:space:]]' and char_length("forecast_row_resolution"."reason") <= 1000
    and "forecast_row_resolution"."statement" = 'imbc_forecast_resolution_reviewed_v1')
);
--> statement-breakpoint
ALTER TABLE "forecast_line" DROP CONSTRAINT "forecast_line_staging_quantity_ck";--> statement-breakpoint
ALTER TABLE "forecast_publication" ADD CONSTRAINT "forecast_publication_version_id_forecast_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_publication" ADD CONSTRAINT "forecast_publication_previous_version_id_forecast_version_id_fk" FOREIGN KEY ("previous_version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_publication" ADD CONSTRAINT "forecast_publication_preparation_approval_id_forecast_preparation_approval_id_fk" FOREIGN KEY ("preparation_approval_id") REFERENCES "public"."forecast_preparation_approval"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_publication" ADD CONSTRAINT "forecast_publication_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_publication" ADD CONSTRAINT "forecast_publication_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_publication" ADD CONSTRAINT "forecast_publication_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_row_resolution" ADD CONSTRAINT "forecast_row_resolution_version_id_forecast_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_row_resolution" ADD CONSTRAINT "forecast_row_resolution_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_row_resolution" ADD CONSTRAINT "forecast_row_resolution_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_row_resolution" ADD CONSTRAINT "forecast_row_resolution_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_line" ADD CONSTRAINT "forecast_line_finite_quantity_ck" CHECK ("forecast_line"."total_quantity" > '-Infinity'::numeric and "forecast_line"."total_quantity" < 'Infinity'::numeric);--> statement-breakpoint
-- ADM-13/14. Only SECURITY DEFINER boundaries can act for currently authorized IMBC admins.
CREATE FUNCTION public.forecast_require_draft(p_version uuid) RETURNS public.forecast_version
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v public.forecast_version%ROWTYPE;
BEGIN
  SELECT x.* INTO v FROM public.forecast_version x WHERE x.id=p_version FOR NO KEY UPDATE;
  IF NOT FOUND OR v.published_at IS NOT NULL THEN
    RAISE EXCEPTION 'Forecast draft is not editable' USING ERRCODE='PFP01';
  END IF;
  RETURN v;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_edition_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Forecast edition evidence is immutable' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_version_edition_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.published_at IS NULL AND NEW.published_by IS NULL AND NOT NEW.is_current THEN RETURN NEW; END IF;
  ELSIF TG_OP='UPDATE'
    AND (to_jsonb(OLD)-ARRAY['published_at','published_by','is_current'])
      IS NOT DISTINCT FROM (to_jsonb(NEW)-ARRAY['published_at','published_by','is_current']) THEN
    IF OLD.is_current AND NOT NEW.is_current AND OLD.published_at IS NOT DISTINCT FROM NEW.published_at
      AND OLD.published_by IS NOT DISTINCT FROM NEW.published_by THEN RETURN NEW; END IF;
    IF OLD.published_at IS NULL AND NEW.published_at IS NOT NULL AND NEW.is_current
      AND EXISTS(SELECT 1 FROM public.forecast_publication p
        WHERE p.version_id=OLD.id AND p.published_at=NEW.published_at AND p.actor_id=NEW.published_by) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Forecast edition history is immutable' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER forecast_version_edition_guard BEFORE INSERT OR UPDATE OR DELETE ON public.forecast_version
FOR EACH ROW EXECUTE FUNCTION public.forecast_version_edition_guard();
--> statement-breakpoint
CREATE TRIGGER forecast_version_no_truncate BEFORE TRUNCATE ON public.forecast_version
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_resolution_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_row_resolution
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_publication_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_publication
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_edition_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_entries
FOR EACH ROW WHEN (OLD.action IN ('forecast.row_resolved','forecast.row_withheld','forecast.published'))
EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_line_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_line
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_issue_no_remove BEFORE DELETE OR TRUNCATE ON public.forecast_import_issue
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE FUNCTION public.forecast_source_quantity(p_cell jsonb) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
DECLARE value text;
BEGIN
  IF NOT coalesce((p_cell->>'kind') IN ('number','text'),false) THEN RETURN NULL; END IF;
  -- The workbook validator trims ECMAScript whitespace but preserves the original issue cell.
  value=btrim(p_cell->>'value',' '||chr(9)||chr(10)||chr(11)||chr(12)||chr(13)||chr(160)||chr(5760)
    ||chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)
    ||chr(8201)||chr(8202)||chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279));
  IF NOT coalesce(length(value)<=1000 AND value ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$',false)
    OR abs(coalesce(substring(value from '[eE]([+-]?[0-9]+)$')::numeric,0))>1000 THEN RETURN NULL; END IF;
  RETURN value::numeric;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_edition_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target uuid;
BEGIN
  -- Lock each target once (the intake writes an entire workbook in one statement).
  FOR target IN SELECT DISTINCT a.forecast_version_id FROM added a ORDER BY a.forecast_version_id LOOP
    PERFORM public.forecast_require_draft(target);
  END LOOP;
  IF TG_TABLE_NAME='forecast_line' THEN
    IF EXISTS(SELECT 1 FROM added l WHERE l.total_quantity<0 AND NOT EXISTS (
      SELECT 1 FROM public.forecast_row_resolution r
      JOIN public.forecast_import_issue i ON i.forecast_version_id=r.version_id AND i.row_number=r.row_number
      WHERE r.version_id=l.forecast_version_id AND r.row_number=l.row_number AND r.kind='accept_negative'
        AND i.field='total_quantity' AND i.problem='negative_quantity' AND i.resolved_by=r.actor_id
        AND i.resolved_at=r.decided_at
        AND (i.source_values->'total_quantity'->'canonicalLine')=jsonb_build_object('version',1,'line',r.line_payload)
        AND r.line_payload=jsonb_build_object('sourceId',l.source_id,'kpvedCode',l.kpved_code,'kpvedName',l.kpved_name,
          'kpvedEntryId',l.kpved_entry_id,'tnVedCode',l.tn_ved_code,'commodityId',l.commodity_id,'subcommodityId',l.subcommodity_id,
          'description',l.description,'unitId',l.unit_id,'totalQuantity',r.line_payload->>'totalQuantity')
        AND (r.line_payload->>'totalQuantity')::numeric=l.total_quantity
        AND public.forecast_source_quantity(i.source_values->'total_quantity')=l.total_quantity
    )) THEN
      RAISE EXCEPTION 'Negative forecast line requires its exact accepted canonical source' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER forecast_line_insert_seal AFTER INSERT ON public.forecast_line
REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_insert_guard();
--> statement-breakpoint
CREATE TRIGGER forecast_issue_insert_seal AFTER INSERT ON public.forecast_import_issue
REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_insert_guard();
--> statement-breakpoint
CREATE FUNCTION public.forecast_issue_resolution_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.forecast_require_draft(OLD.forecast_version_id);
  IF OLD.resolved_at IS NULL
    AND (to_jsonb(OLD)-ARRAY['resolution','resolved_by','resolved_at'])
      IS NOT DISTINCT FROM (to_jsonb(NEW)-ARRAY['resolution','resolved_by','resolved_at'])
    AND EXISTS(SELECT 1 FROM public.forecast_row_resolution r
      WHERE r.version_id=OLD.forecast_version_id AND r.row_number=OLD.row_number
        AND r.kind IN ('correct','accept_negative') AND r.reason=NEW.resolution AND r.actor_id=NEW.resolved_by
        AND r.decided_at=NEW.resolved_at) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Forecast issue evidence is immutable' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER forecast_issue_resolution_seal BEFORE UPDATE ON public.forecast_import_issue
FOR EACH ROW EXECUTE FUNCTION public.forecast_issue_resolution_guard();
--> statement-breakpoint
CREATE FUNCTION public.forecast_edition_preparation(p_version uuid) RETURNS public.forecast_preparation_approval
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a public.forecast_preparation_approval%ROWTYPE;
BEGIN
  SELECT p.* INTO a FROM public.forecast_preparation_approval p
  JOIN public.forecast_intake_source s ON s.preparation_approval_id=p.id AND s.source_sha256=p.source_sha256
    AND s.source_bytes=p.source_bytes AND s.approved_aliases=p.approved_aliases
    AND s.approved_tn_ved_codes=p.approved_tn_ved_codes
  JOIN public.forecast_version v ON v.id=s.version_id AND v.imported_by=p.approved_by AND v.horizon_end_year=p.horizon_end_year
  WHERE v.id=p_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forecast draft has no exact preparation evidence' USING ERRCODE='PFP02'; END IF;
  RETURN a;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_decide_row(p_actor uuid,p_org uuid,p_version uuid,p_row int,p_operation uuid,
  p_kind text,p_reason text,p_statement text,p_line jsonb,p_ip inet) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior public.forecast_row_resolution%ROWTYPE; approval public.forecast_preparation_approval%ROWTYPE;
  corrected record; decision_id uuid; audit_id uuid; decision_time timestamptz; replayed boolean:=false;
  keys constant text[]:=ARRAY['sourceId','kpvedCode','kpvedName','kpvedEntryId','tnVedCode','commodityId','subcommodityId','description','unitId','totalQuantity'];
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_version IS NULL OR p_row IS NULL OR p_row NOT BETWEEN 2 AND 1048576 OR p_operation IS NULL
    OR NOT coalesce(p_kind IN ('withhold','correct','accept_negative'),false)
    OR NOT coalesce(p_reason ~ '[^[:space:]]' AND char_length(p_reason)<=1000,false)
    OR p_statement IS DISTINCT FROM 'imbc_forecast_resolution_reviewed_v1'
    OR (p_kind='withhold' AND p_line IS NOT NULL)
    OR (p_kind<>'withhold' AND (jsonb_typeof(p_line) IS DISTINCT FROM 'object' OR pg_column_size(p_line)>262144
      OR NOT (p_line ?& keys) OR (p_line-keys)<>'{}'::jsonb))
  THEN RAISE EXCEPTION 'Invalid Forecast row decision' USING ERRCODE='PFP04'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('forecast-row-decision:'||p_operation::text,0));
  SELECT r.* INTO prior FROM public.forecast_row_resolution r WHERE r.operation_key=p_operation;
  IF FOUND THEN
    IF prior.actor_id IS DISTINCT FROM p_actor OR prior.organization_id IS DISTINCT FROM p_org
      OR prior.version_id IS DISTINCT FROM p_version OR prior.row_number IS DISTINCT FROM p_row
      OR prior.kind IS DISTINCT FROM p_kind OR prior.reason IS DISTINCT FROM p_reason OR prior.line_payload IS DISTINCT FROM p_line
    THEN RAISE EXCEPTION 'Forecast decision key already used' USING ERRCODE='PFP07'; END IF;
    replayed=true;
  ELSE
    PERFORM public.forecast_require_draft(p_version);
    approval=public.forecast_edition_preparation(p_version);
    IF NOT EXISTS(SELECT 1 FROM public.forecast_import_issue i
      WHERE i.forecast_version_id=p_version AND i.row_number=p_row AND i.resolved_at IS NULL)
      OR EXISTS(SELECT 1 FROM public.forecast_row_resolution r WHERE r.version_id=p_version AND r.row_number=p_row)
      OR EXISTS(SELECT 1 FROM public.forecast_line l WHERE l.forecast_version_id=p_version AND l.row_number=p_row)
    THEN RAISE EXCEPTION 'Forecast issue row is unavailable or already decided' USING ERRCODE='PFP03'; END IF;

    IF p_kind<>'withhold' THEN
      IF EXISTS(SELECT 1 FROM jsonb_each(p_line) x WHERE jsonb_typeof(x.value) NOT IN ('string','null'))
        OR NOT coalesce(length(p_line->>'totalQuantity')<=1000
          AND (p_line->>'totalQuantity') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$'
          AND abs(coalesce(substring(p_line->>'totalQuantity' from '[eE]([+-]?[0-9]+)$')::numeric,0))<=1000,false)
      THEN RAISE EXCEPTION 'Invalid canonical Forecast line' USING ERRCODE='PFP04'; END IF;
      SELECT * INTO STRICT corrected FROM jsonb_to_record(p_line) AS x("sourceId" text,"kpvedCode" text,"kpvedName" text,
        "kpvedEntryId" uuid,"tnVedCode" text,"commodityId" uuid,"subcommodityId" uuid,description text,"unitId" uuid,"totalQuantity" numeric);
      IF EXISTS(SELECT 1 FROM unnest(ARRAY[corrected."sourceId",corrected."kpvedCode",corrected."kpvedName",corrected.description]) x(value)
        WHERE x.value IS NOT NULL AND (x.value<>btrim(x.value) OR x.value !~ '[^[:space:]]' OR length(x.value)>32767))
        OR corrected.description IS NULL OR NOT coalesce(corrected."tnVedCode" ~ '^[0-9]{1,10}$',false)
        OR ((p_kind='accept_negative') IS DISTINCT FROM (corrected."totalQuantity"<0))
        OR (corrected."kpvedCode" IS NULL) IS DISTINCT FROM (corrected."kpvedEntryId" IS NULL)
      THEN RAISE EXCEPTION 'Invalid canonical Forecast line' USING ERRCODE='PFP04'; END IF;

      -- The approval bounds the mappings and official prefixes used by this draft. A changed
      -- reference outside the reviewed scope requires a separately prepared source, not guessing.
      PERFORM pg_advisory_xact_lock_shared(2146711107,3);
      IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'commodities') x
             WHERE x->>'dictionaryEntryId'=corrected."commodityId"::text)
        OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'subcommodities') x
             WHERE x->>'dictionaryEntryId'=corrected."subcommodityId"::text AND x->>'parentCommodityId'=corrected."commodityId"::text)
        OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'units') x WHERE x->>'dictionaryEntryId'=corrected."unitId"::text)
        OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(approval.approved_tn_ved_codes) x(code)
             WHERE starts_with(x.code,corrected."tnVedCode"))
        OR (corrected."kpvedEntryId" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'kpved') x
             WHERE x->>'dictionaryEntryId'=corrected."kpvedEntryId"::text AND x->>'source'=corrected."kpvedCode"))
      THEN RAISE EXCEPTION 'Forecast line is outside the approved reference' USING ERRCODE='PFP04'; END IF;
      -- A negative is an explicit sign exception, not a correction. Old or partially
      -- resolved rows lack complete source evidence and require a newly prepared source.
      IF p_kind='accept_negative' AND NOT EXISTS(SELECT 1 FROM public.forecast_import_issue i
        WHERE i.forecast_version_id=p_version AND i.row_number=p_row AND i.field='total_quantity'
          AND i.problem='negative_quantity' AND i.resolved_at IS NULL
          AND (i.source_values->'total_quantity'->'canonicalLine')=jsonb_build_object('version',1,'line',p_line)
          AND public.forecast_source_quantity(i.source_values->'total_quantity')=corrected."totalQuantity"
          AND NOT EXISTS(SELECT 1 FROM public.forecast_import_issue other
            WHERE other.forecast_version_id=p_version AND other.row_number=p_row AND other.id<>i.id))
      THEN RAISE EXCEPTION 'Forecast negative acceptance requires the exact canonical source row' USING ERRCODE='PFP04'; END IF;
    END IF;

    decision_id=uuidv7();
    INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
      VALUES(p_actor,p_org,CASE WHEN p_kind='withhold' THEN 'forecast.row_withheld' ELSE 'forecast.row_resolved' END,
        'forecast_row_resolution',decision_id::text,jsonb_build_object('versionId',p_version,'rowNumber',p_row,'kind',p_kind,
        'preparationApprovalId',approval.id,'statement',p_statement),p_ip) RETURNING id,at INTO audit_id,decision_time;
    INSERT INTO public.forecast_row_resolution(id,operation_key,version_id,row_number,kind,reason,line_payload,statement,actor_id,organization_id,decided_at,audit_entry_id)
      VALUES(decision_id,p_operation,p_version,p_row,p_kind,p_reason,p_line,p_statement,p_actor,p_org,decision_time,audit_id) RETURNING * INTO prior;
    IF p_kind<>'withhold' THEN
      UPDATE public.forecast_import_issue i SET resolution=p_reason,resolved_by=p_actor,resolved_at=decision_time
        WHERE i.forecast_version_id=p_version AND i.row_number=p_row AND i.resolved_at IS NULL;
      INSERT INTO public.forecast_line(forecast_version_id,row_number,source_id,kpved_code,kpved_name,kpved_entry_id,
        tn_ved_code,commodity_id,subcommodity_id,description,unit_id,total_quantity)
        VALUES(p_version,p_row,corrected."sourceId",corrected."kpvedCode",corrected."kpvedName",corrected."kpvedEntryId",
          corrected."tnVedCode",corrected."commodityId",corrected."subcommodityId",corrected.description,corrected."unitId",corrected."totalQuantity");
    END IF;
  END IF;
  RETURN jsonb_build_object('decisionId',prior.id,'versionId',prior.version_id,'rowNumber',prior.row_number,'kind',prior.kind,
    'decidedBy',prior.actor_id,'decidedAt',prior.decided_at,'replayed',replayed);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_edition_material(p_version uuid)
RETURNS TABLE(preparation_id uuid,scope_sha256 text,edition_scope jsonb,labels jsonb)
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a public.forecast_preparation_approval%ROWTYPE; s public.forecast_intake_source%ROWTYPE;
  public_rows int; original_rows int; issue_rows int; decided_rows int; withheld int; unresolved int;
  invalid_rows int; used_ids uuid[]; label_map jsonb; prefixes jsonb; kpved jsonb;
  line_hashes text; decision_hashes text; summary jsonb;
BEGIN
  PERFORM public.forecast_require_draft(p_version);
  a=public.forecast_edition_preparation(p_version);
  SELECT x.* INTO STRICT s FROM public.forecast_intake_source x WHERE x.version_id=p_version;
  SELECT count(*)::int,count(*) FILTER(WHERE r.id IS NULL)::int,
    string_agg(encode(sha256(convert_to((to_jsonb(l)-'forecast_version_id')::text,'UTF8')),'hex'),'' ORDER BY l.row_number)
    INTO public_rows,original_rows,line_hashes
  FROM public.forecast_line l LEFT JOIN public.forecast_row_resolution r ON r.version_id=p_version AND r.row_number=l.row_number
  WHERE l.forecast_version_id=p_version;

  WITH blocked AS (
    SELECT i.row_number,count(*) FILTER(WHERE i.resolved_at IS NULL)::int AS open_count,
      count(*) FILTER(WHERE i.resolved_at IS NOT NULL)::int AS resolved_count
    FROM public.forecast_import_issue i WHERE i.forecast_version_id=p_version GROUP BY i.row_number
  )
  SELECT count(*)::int,count(*) FILTER(WHERE r.kind IN ('correct','accept_negative'))::int,
    count(*) FILTER(WHERE r.kind='withhold')::int,count(*) FILTER(WHERE r.id IS NULL)::int,
    count(*) FILTER(WHERE
      (r.kind IN ('correct','accept_negative') AND (b.open_count>0 OR l.id IS NULL))
      OR ((r.id IS NULL OR r.kind='withhold') AND (b.resolved_count>0 OR l.id IS NOT NULL)))::int
    INTO issue_rows,decided_rows,withheld,unresolved,invalid_rows
  FROM blocked b LEFT JOIN public.forecast_row_resolution r ON r.version_id=p_version AND r.row_number=b.row_number
  LEFT JOIN public.forecast_line l ON l.forecast_version_id=p_version AND l.row_number=b.row_number;
  IF original_rows<>s.draft_rows OR issue_rows<>s.withheld_rows OR public_rows<>original_rows+decided_rows
    OR public_rows+withheld+unresolved<>s.source_rows OR invalid_rows<>0
  THEN RAISE EXCEPTION 'Forecast draft differs from its staged source or decisions' USING ERRCODE='PFP06'; END IF;

  SELECT array_agg(ids.id) INTO used_ids FROM (
    SELECT DISTINCT u.id FROM public.forecast_line l
      CROSS JOIN LATERAL unnest(ARRAY[l.commodity_id,l.subcommodity_id,l.unit_id,l.kpved_entry_id]) u(id)
    WHERE l.forecast_version_id=p_version AND u.id IS NOT NULL
  ) ids;
  SELECT coalesce(jsonb_object_agg(c->>'id',c-'id'),'{}'::jsonb) INTO label_map
    FROM jsonb_array_elements(a.classification_labels) c WHERE (c->>'id')::uuid=ANY(used_ids);
  IF (SELECT count(*) FROM jsonb_object_keys(label_map))<>coalesce(cardinality(used_ids),0)
  THEN RAISE EXCEPTION 'Forecast draft contains a classification outside its approved scope' USING ERRCODE='PFP06'; END IF;

  SELECT coalesce(jsonb_object_agg(distinct_prefix.value,true),'{}'::jsonb) INTO prefixes
  FROM (SELECT DISTINCT left(t.code,n.i) value FROM jsonb_array_elements_text(a.approved_tn_ved_codes) t(code)
    CROSS JOIN LATERAL generate_series(1,length(t.code)) n(i)) distinct_prefix;
  SELECT coalesce(jsonb_object_agg((x->>'dictionaryEntryId')||':'||(x->>'source'),true),'{}'::jsonb) INTO kpved
    FROM jsonb_array_elements(a.approved_aliases->'kpved') x;
  IF EXISTS(SELECT 1 FROM public.forecast_line l WHERE l.forecast_version_id=p_version
    AND (NOT (prefixes ? l.tn_ved_code)
      OR (l.kpved_entry_id IS NULL) IS DISTINCT FROM (l.kpved_code IS NULL)
      OR (l.kpved_entry_id IS NOT NULL AND NOT (kpved ? (l.kpved_entry_id::text||':'||l.kpved_code)))))
  THEN RAISE EXCEPTION 'Forecast codes are outside the approved scope' USING ERRCODE='PFP06'; END IF;

  SELECT string_agg(encode(sha256(convert_to((to_jsonb(r)-ARRAY['decided_at','organization_id','audit_entry_id'])::text,'UTF8')),'hex'),'' ORDER BY r.row_number)
    INTO decision_hashes FROM public.forecast_row_resolution r WHERE r.version_id=p_version;
  summary=jsonb_build_object('versionId',p_version,'horizonEndYear',a.horizon_end_year,'sourceRows',s.source_rows,
    'eligibleRows',public_rows,'correctedRows',decided_rows,'withheldRows',withheld,'unresolvedRows',unresolved,
    'excludedRows',withheld+unresolved);
  RETURN QUERY SELECT a.id,
    encode(sha256(convert_to(jsonb_build_object('summary',summary,'sourceSha256',a.source_sha256,
      'preparationReference',a.reference_sha256,'labels',label_map,'lines',line_hashes,'decisions',decision_hashes)::text,'UTF8')),'hex'),
    summary,label_map;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_preview_edition(p_actor uuid,p_org uuid,p_version uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE material record; previous_id uuid;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  SELECT * INTO STRICT material FROM public.forecast_edition_material(p_version);
  SELECT v.id INTO previous_id FROM public.forecast_version v WHERE v.is_current;
  RETURN material.edition_scope || jsonb_build_object('scopeSha256',material.scope_sha256,
    'expectedCurrentVersionId',previous_id,'classificationLabels',material.labels);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_publish_edition(p_actor uuid,p_org uuid,p_version uuid,p_operation uuid,
  p_previous uuid,p_scope_sha256 text,p_statement text,p_ip inet) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE edition public.forecast_publication%ROWTYPE; material record; previous_id uuid;
  audit_id uuid; published_time timestamptz; replayed boolean:=false;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_version IS NULL OR p_operation IS NULL OR NOT coalesce(p_scope_sha256 ~ '^[0-9a-f]{64}$',false)
    OR p_statement IS DISTINCT FROM 'imbc_forecast_edition_reviewed_v1'
  THEN RAISE EXCEPTION 'Explicit Forecast edition review is required' USING ERRCODE='PFP04'; END IF;

  -- Serialize the current pointer, including the first publication when no row owns it yet.
  PERFORM pg_advisory_xact_lock(19761118,48);
  SELECT p.* INTO edition FROM public.forecast_publication p WHERE p.operation_key=p_operation;
  IF FOUND THEN
    IF edition.actor_id IS DISTINCT FROM p_actor OR edition.organization_id IS DISTINCT FROM p_org
      OR edition.version_id IS DISTINCT FROM p_version OR edition.previous_version_id IS DISTINCT FROM p_previous
      OR edition.scope_sha256 IS DISTINCT FROM p_scope_sha256
    THEN RAISE EXCEPTION 'Forecast publication key already used' USING ERRCODE='PFP07'; END IF;
    replayed=true;
  ELSE
    SELECT v.id INTO previous_id FROM public.forecast_version v WHERE v.is_current;
    IF previous_id IS DISTINCT FROM p_previous
    THEN RAISE EXCEPTION 'Current Forecast edition changed' USING ERRCODE='PFP05'; END IF;
    SELECT * INTO STRICT material FROM public.forecast_edition_material(p_version);
    IF material.scope_sha256 IS DISTINCT FROM p_scope_sha256
    THEN RAISE EXCEPTION 'Forecast review scope changed' USING ERRCODE='PFP05'; END IF;
    IF (material.edition_scope->>'eligibleRows')::int=0
    THEN RAISE EXCEPTION 'Forecast edition has no accepted lines' USING ERRCODE='PFP06'; END IF;

    INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
      VALUES(p_actor,p_org,'forecast.published','forecast_version',p_version::text,
        material.edition_scope || jsonb_build_object('previousVersionId',previous_id,
          'preparationApprovalId',material.preparation_id,'scopeSha256',material.scope_sha256,'statement',p_statement),
        p_ip) RETURNING id,at INTO audit_id,published_time;
    INSERT INTO public.forecast_publication(version_id,operation_key,previous_version_id,preparation_approval_id,
      scope_sha256,scope,classification_labels,statement,actor_id,organization_id,published_at,audit_entry_id)
      VALUES(p_version,p_operation,previous_id,material.preparation_id,material.scope_sha256,material.edition_scope,
        material.labels,p_statement,p_actor,p_org,published_time,audit_id) RETURNING * INTO edition;
    IF previous_id IS NOT NULL THEN UPDATE public.forecast_version v SET is_current=false WHERE v.id=previous_id; END IF;
    UPDATE public.forecast_version v SET published_at=published_time,published_by=p_actor,is_current=true WHERE v.id=p_version;
  END IF;
  RETURN edition.scope || jsonb_build_object('scopeSha256',edition.scope_sha256,'previousVersionId',edition.previous_version_id,
    'publishedBy',edition.actor_id,'publishedAt',edition.published_at,'replayed',replayed);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_review_rows(p_actor uuid,p_org uuid,p_version uuid,p_after int,p_size int,p_issues boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE rows_json jsonb;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_after IS NULL OR p_after NOT BETWEEN 1 AND 1048576 OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 100 OR p_issues IS NULL
  THEN RAISE EXCEPTION 'Invalid Forecast review page' USING ERRCODE='PFP04'; END IF;
  PERFORM public.forecast_edition_preparation(p_version);
  IF p_issues THEN
    WITH page AS (
      SELECT DISTINCT i.row_number FROM public.forecast_import_issue i
        WHERE i.forecast_version_id=p_version AND i.row_number>p_after ORDER BY i.row_number LIMIT p_size
    )
    SELECT jsonb_agg(jsonb_build_object('rowNumber',p.row_number,'decision',r.kind,'issues',
      (SELECT jsonb_agg(jsonb_build_object('field',i.field,'problem',i.problem,'sourceValues',i.source_values,'resolvedAt',i.resolved_at)
        ORDER BY i.field,i.problem,i.id) FROM public.forecast_import_issue i WHERE i.forecast_version_id=p_version AND i.row_number=p.row_number))
      ORDER BY p.row_number) INTO rows_json
    FROM page p LEFT JOIN public.forecast_row_resolution r ON r.version_id=p_version AND r.row_number=p.row_number;
  ELSE
    WITH page AS (
      SELECT l.* FROM public.forecast_line l WHERE l.forecast_version_id=p_version AND l.row_number>p_after
        ORDER BY l.row_number LIMIT p_size
    )
    SELECT jsonb_agg(jsonb_build_object('rowNumber',l.row_number,'sourceId',l.source_id,'kpvedCode',l.kpved_code,
      'kpvedName',l.kpved_name,'kpvedEntryId',l.kpved_entry_id,'tnVedCode',l.tn_ved_code,'commodityId',l.commodity_id,
      'subcommodityId',l.subcommodity_id,'description',l.description,'unitId',l.unit_id,'totalQuantity',l.total_quantity::text)
      ORDER BY l.row_number) INTO rows_json FROM page l;
  END IF;
  RETURN coalesce(rows_json,'[]'::jsonb);
END $$;
--> statement-breakpoint
-- The future NDA/Verified reader selects only this projection. No runtime access is yet granted.
CREATE VIEW public.forecast_edition_lines WITH (security_barrier=true) AS
SELECT v.id AS version_id,v.is_current,v.horizon_end_year,l.id AS line_id,l.kpved_code,l.kpved_name,l.tn_ved_code,
  l.commodity_id,l.subcommodity_id,l.unit_id,l.description,l.total_quantity,
  p.classification_labels->l.commodity_id::text AS commodity_labels,
  p.classification_labels->l.subcommodity_id::text AS subcommodity_labels,
  p.classification_labels->l.unit_id::text AS unit_labels
FROM public.forecast_publication p JOIN public.forecast_version v ON v.id=p.version_id AND v.published_at=p.published_at
  AND v.published_by=p.actor_id JOIN public.forecast_line l ON l.forecast_version_id=v.id;
--> statement-breakpoint
REVOKE ALL ON public.forecast_row_resolution,public.forecast_publication,public.forecast_edition_lines FROM PUBLIC;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_require_draft(uuid),public.forecast_edition_immutable(),public.forecast_version_edition_guard(),public.forecast_source_quantity(jsonb),
  public.forecast_edition_insert_guard(),public.forecast_issue_resolution_guard(),public.forecast_edition_preparation(uuid),
  public.forecast_edition_material(uuid),public.forecast_decide_row(uuid,uuid,uuid,int,uuid,text,text,text,jsonb,inet),
  public.forecast_preview_edition(uuid,uuid,uuid),public.forecast_publish_edition(uuid,uuid,uuid,uuid,uuid,text,text,inet),
  public.forecast_review_rows(uuid,uuid,uuid,int,int,boolean) FROM PUBLIC;
