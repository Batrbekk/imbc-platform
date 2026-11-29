CREATE TABLE "forecast_source_row_group" (
	"version_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"label" text NOT NULL,
	CONSTRAINT "forecast_source_row_group_pk" PRIMARY KEY("version_id","row_number"),
	CONSTRAINT "forecast_source_row_group_bounds_ck" CHECK ("forecast_source_row_group"."row_number" between 2 and 1048576 and char_length("forecast_source_row_group"."label") between 1 and 500 and "forecast_source_row_group"."label"=btrim("forecast_source_row_group"."label") and "forecast_source_row_group"."label" !~ '[[:cntrl:]]')
);
--> statement-breakpoint
ALTER TABLE "forecast_source_row_group" ADD CONSTRAINT "forecast_source_row_group_version_id_forecast_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
REVOKE ALL ON public.forecast_source_row_group FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER forecast_source_row_group_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.forecast_source_row_group
  FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
-- In the same transaction as the intake receipt. Captured once from the authenticated workbook's literal K
-- header, including withheld rows so later admission cannot turn the original group into an inferred value.
CREATE FUNCTION public.forecast_intake_stage_with_groups(p_actor uuid,p_org uuid,p_approval uuid,p_sha text,p_size integer,p_horizon integer,
  p_aliases jsonb,p_tn_ved jsonb,p_lines jsonb,p_issues jsonb,p_ip inet,p_groups jsonb)
RETURNS TABLE(version_id uuid,source_sha256 text,horizon_end_year int,source_rows int,draft_rows int,withheld_rows int,issue_count int,imported_by uuid,preparation_approval_id uuid,replayed boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE saved record;
BEGIN
  SELECT * INTO STRICT saved FROM public.forecast_intake_stage(p_actor,p_org,p_approval,p_sha,p_size,p_horizon,p_aliases,p_tn_ved,p_lines,p_issues,p_ip);
  IF NOT saved.replayed THEN
    IF jsonb_typeof(p_groups) IS DISTINCT FROM 'array' OR jsonb_array_length(p_groups)>saved.source_rows THEN RAISE EXCEPTION 'Invalid source grouping' USING ERRCODE='22023'; END IF;
    INSERT INTO public.forecast_source_row_group(version_id,row_number,label)
    SELECT saved.version_id,g."rowNumber",g.label FROM jsonb_to_recordset(p_groups) g("rowNumber" int,label text)
    WHERE EXISTS (SELECT 1 FROM public.forecast_line l WHERE l.forecast_version_id=saved.version_id AND l.row_number=g."rowNumber")
       OR EXISTS (SELECT 1 FROM public.forecast_import_issue i WHERE i.forecast_version_id=saved.version_id AND i.row_number=g."rowNumber");
    IF (SELECT count(*) FROM public.forecast_source_row_group x WHERE x.version_id=saved.version_id) <> jsonb_array_length(p_groups) THEN RAISE EXCEPTION 'Unknown source position' USING ERRCODE='22023'; END IF;
  END IF;
  RETURN QUERY SELECT saved.version_id,saved.source_sha256,saved.horizon_end_year,saved.source_rows,saved.draft_rows,saved.withheld_rows,saved.issue_count,saved.imported_by,saved.preparation_approval_id,saved.replayed;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_intake_stage_with_groups(uuid,uuid,uuid,text,int,int,jsonb,jsonb,jsonb,jsonb,inet,jsonb) FROM PUBLIC;
--> statement-breakpoint
-- The legacy reader is the single authority check: current account/org, policy, publication, verified
-- manufacturer and current linked NDA. Its shared locks cover this full-selection read as well.
CREATE FUNCTION public.forecast_workspace_read(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition uuid; result jsonb; page_size int; page_offset int; ord text; ascending bool; q text; pub timestamptz;
BEGIN
  IF jsonb_typeof(p_query) IS DISTINCT FROM 'object' OR p_query->>'expectedAccountId' IS NULL OR p_query->>'expectedOrganizationId' IS NULL THEN RAISE EXCEPTION 'Missing account scope' USING ERRCODE='PFR05'; END IF;
  gate=public.forecast_read_catalog(p_reader,p_actor,p_org,p_locale,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,
    (p_query->>'expectedAccountId')::uuid,(p_query->>'expectedOrganizationId')::uuid);
  IF gate->>'status'<>'ok' THEN RETURN gate; END IF;
  edition=(gate#>>'{edition,id}')::uuid;
  IF p_query->>'editionId' IS NOT NULL AND (p_query->>'editionId')::uuid IS DISTINCT FROM edition THEN RAISE EXCEPTION 'Forecast edition changed' USING ERRCODE='PFR04'; END IF;
  page_size=coalesce((p_query->>'size')::integer,10);page_offset=coalesce((p_query->>'offset')::integer,0);
  ord=coalesce(p_query->>'sort','row');ascending=coalesce(p_query->>'direction','asc')='asc';q=lower(nullif(p_query->>'q',''));
  IF page_size NOT BETWEEN 1 AND 100 OR page_offset<0 OR (page_offset>0 AND p_query->>'editionId' IS NULL) OR ord NOT IN ('row','group','commodity','subcommodity','description','kpved','kpvedName','tnVed','quantity','unit')
    OR coalesce(p_query->>'direction','asc') NOT IN ('asc','desc') THEN RAISE EXCEPTION 'Invalid forecast window' USING ERRCODE='22023'; END IF;
  IF edition IS NULL THEN RETURN jsonb_build_object('status','ok','edition',null,'items','[]'::jsonb,'total',0,'offset',page_offset,'limit',page_size); END IF;
  SELECT published_at INTO STRICT pub FROM public.forecast_version WHERE id=edition;
  WITH mapping AS MATERIALIZED(
    SELECT DISTINCT f.subcommodity_id,t.id AS type_id,g.id AS group_id,coalesce(public.forecast_local_label(
      jsonb_build_object('names',(SELECT jsonb_object_agg(tr.language::text,tr.name) FROM public.dictionary_entry_translation tr WHERE tr.dictionary_entry_id=g.id)),p_locale),g.code) AS group_name
    FROM public.forecast_classification f
    JOIN public.dictionary_entry t ON t.id=f.commodity_type_id AND t.retired_at IS NULL
    JOIN public.dictionary dt ON dt.id=t.dictionary_id AND dt.code='commodity_type'
    JOIN public.dictionary_entry g ON g.id=t.parent_entry_id AND g.retired_at IS NULL
    JOIN public.dictionary dg ON dg.id=g.dictionary_id AND dg.code='commodity_group'
  ), groupset AS MATERIALIZED(
    SELECT m.subcommodity_id,jsonb_agg(jsonb_build_object('id',m.group_id,'name',m.group_name) ORDER BY m.group_name,m.group_id) AS list,
      string_agg(m.group_name,', ' ORDER BY m.group_name,m.group_id) AS print FROM (SELECT DISTINCT subcommodity_id,group_id,group_name FROM mapping) m GROUP BY m.subcommodity_id
  ), published AS (
    SELECT l.*,n.row_number,src.label AS source_group,coalesce(g.list,'[]'::jsonb) AS groups,g.print AS mapping_names,
      public.forecast_local_label(l.commodity_labels,p_locale) AS commodity,
      public.forecast_local_label(l.subcommodity_labels,p_locale) AS subcommodity,
      public.forecast_local_label(l.unit_labels,p_locale) AS unit
    FROM public.forecast_edition_lines l
    JOIN public.forecast_line n ON n.id=l.line_id AND n.forecast_version_id=l.version_id
    LEFT JOIN public.forecast_source_row_group src ON src.version_id=l.version_id AND src.row_number=n.row_number
    LEFT JOIN groupset g ON g.subcommodity_id=l.subcommodity_id
    WHERE l.is_current AND l.version_id=edition
  ), matches AS MATERIALIZED(
    SELECT x.*,lower(CASE ord WHEN 'group' THEN coalesce(source_group,mapping_names) WHEN 'commodity' THEN commodity WHEN 'subcommodity' THEN subcommodity
      WHEN 'description' THEN description WHEN 'kpved' THEN kpved_code WHEN 'kpvedName' THEN kpved_name WHEN 'tnVed' THEN tn_ved_code WHEN 'unit' THEN unit END) AS sort_text
    FROM published x WHERE (q IS NULL OR strpos(lower(concat_ws(' ',x.source_group,x.mapping_names,x.commodity,x.subcommodity,x.description,x.kpved_code,x.kpved_name,x.tn_ved_code,x.unit,x.total_quantity::text)),q)>0 OR (q ~ '^[0-9.[:space:]]+$' AND regexp_replace(q,'[^0-9]','','g')<>'' AND (strpos(regexp_replace(x.kpved_code,'[^0-9]','','g'),regexp_replace(q,'[^0-9]','','g'))>0 OR strpos(x.tn_ved_code,regexp_replace(q,'[^0-9]','','g'))>0)))
      AND (p_query->>'sourceGroup' IS NULL OR x.source_group=p_query->>'sourceGroup')
      AND (NOT p_query?'sourceGroups' OR (p_query->'sourceGroups')?x.source_group)
      AND (NOT p_query?'kpvedCodes' OR (p_query->'kpvedCodes')?x.kpved_code)
      AND (NOT p_query?'tnVedCodes' OR (p_query->'tnVedCodes')?x.tn_ved_code)
      AND (p_query->>'tnVedPrefix' IS NULL OR starts_with(x.tn_ved_code,p_query->>'tnVedPrefix'))
      AND (p_query->>'kpvedPrefix' IS NULL OR starts_with(lower(x.kpved_code),lower(p_query->>'kpvedPrefix')))
      AND (NOT p_query?'commodityIds' OR (p_query->'commodityIds')?x.commodity_id::text)
      AND (NOT p_query?'subcommodityIds' OR (p_query->'subcommodityIds')?x.subcommodity_id::text)
      AND (NOT p_query?'unitIds' OR (p_query->'unitIds')?x.unit_id::text)
      AND (NOT p_query?'groupIds' AND NOT p_query?'typeIds' OR EXISTS(SELECT 1 FROM mapping m WHERE m.subcommodity_id=x.subcommodity_id
        AND (NOT p_query?'groupIds' OR (p_query->'groupIds')?m.group_id::text) AND (NOT p_query?'typeIds' OR (p_query->'typeIds')?m.type_id::text)))
  ), ranked AS (
    SELECT m.*,row_number() OVER (ORDER BY CASE WHEN ascending AND ord='row' THEN row_number END,CASE WHEN NOT ascending AND ord='row' THEN row_number END DESC,
      CASE WHEN ascending AND ord='quantity' THEN total_quantity END,CASE WHEN NOT ascending AND ord='quantity' THEN total_quantity END DESC,
      CASE WHEN ascending THEN sort_text END COLLATE "C" NULLS LAST,CASE WHEN NOT ascending THEN sort_text END COLLATE "C" DESC NULLS LAST,row_number,line_id) AS pos FROM matches m
  ), page AS (
    SELECT * FROM ranked WHERE pos>page_offset AND pos<=page_offset::bigint+page_size
  )
  SELECT jsonb_build_object('status','ok','edition',jsonb_build_object('id',edition,'horizonEndYear',(gate#>>'{edition,horizonEndYear}')::int,'publishedAt',to_char(pub at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),'offset',page_offset,'limit',page_size,'total',(SELECT count(*) FROM matches),'items',
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.line_id,'kpvedCode',v.kpved_code,'kpvedName',v.kpved_name,'tnVedCode',v.tn_ved_code,
      'commodity',jsonb_build_object('id',v.commodity_id,'name',v.commodity),'subcommodity',jsonb_build_object('id',v.subcommodity_id,'name',v.subcommodity),
      'description',v.description,'unit',jsonb_build_object('id',v.unit_id,'name',v.unit),'totalQuantity',v.total_quantity::text,
      'hasApprovedManufacturerClassification',jsonb_array_length(v.groups)>0,'sourceGroup',v.source_group,'groups',v.groups) ORDER BY v.pos)
      FROM page v),'[]'::jsonb)) INTO result;
  RETURN result;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_workspace_read(text,uuid,uuid,text,jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.forecast_workspace_values(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition uuid; result jsonb; size int=coalesce((p_query->>'size')::int,30); skip int=coalesce((p_query->>'offset')::int,0); dimension text=p_query->>'dimension';
BEGIN
 IF p_query->>'expectedAccountId' IS NULL OR p_query->>'expectedOrganizationId' IS NULL THEN RAISE EXCEPTION 'Missing account scope' USING ERRCODE='PFR05'; END IF;
 gate=public.forecast_read_catalog(p_reader,p_actor,p_org,p_locale,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,(p_query->>'expectedAccountId')::uuid,(p_query->>'expectedOrganizationId')::uuid);
 IF gate->>'status'<>'ok' THEN RETURN gate; END IF;
 edition=(gate#>>'{edition,id}')::uuid;
 IF edition IS NULL OR edition IS DISTINCT FROM (p_query->>'editionId')::uuid THEN RAISE EXCEPTION 'Forecast edition changed' USING ERRCODE='PFR04'; END IF;
 IF size NOT BETWEEN 1 AND 100 OR skip<0 OR dimension IS NULL OR dimension NOT IN ('source','kpvedCode','tnVedCode') THEN RAISE EXCEPTION 'Invalid forecast facet' USING ERRCODE='22023'; END IF;
 WITH source AS (
   SELECT CASE dimension WHEN 'source' THEN g.label WHEN 'kpvedCode' THEN l.kpved_code WHEN 'tnVedCode' THEN l.tn_ved_code END AS label
   FROM public.forecast_edition_lines l JOIN public.forecast_line n ON n.id=l.line_id AND n.forecast_version_id=l.version_id
   LEFT JOIN public.forecast_source_row_group g ON g.version_id=l.version_id AND g.row_number=n.row_number
   WHERE l.is_current AND l.version_id=edition
 ), choices AS MATERIALIZED(SELECT DISTINCT label FROM source WHERE label IS NOT NULL AND strpos(lower(label),lower(coalesce(p_query->>'q','')))>0),
 page AS(SELECT label FROM choices ORDER BY lower(label) COLLATE "C",label COLLATE "C" OFFSET skip LIMIT size)
 SELECT jsonb_build_object('status','ok','offset',skip,'limit',size,'total',(SELECT count(*) FROM choices),'items',coalesce((SELECT jsonb_agg(label ORDER BY lower(label) COLLATE "C",label COLLATE "C") FROM page),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_workspace_values(text,uuid,uuid,text,jsonb) FROM PUBLIC;
