CREATE FUNCTION public.forecast_manufacturer_options(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,
  p_locale text,p_edition uuid,p_dimension text,p_text text,p_commodity uuid,p_group uuid,p_size int,p_after uuid,p_context text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition_id uuid; nda_id uuid; pinned_labels jsonb; valid_parent boolean;
  query_text text; context_sha text; anchor_found boolean; result jsonb;
BEGIN
  IF p_expected_actor IS NULL OR p_expected_org IS NULL
    OR NOT coalesce(p_size BETWEEN 1 AND 100,false)
    OR (p_after IS NULL) IS DISTINCT FROM (p_context IS NULL)
    OR (p_context IS NOT NULL AND p_context !~ '^[0-9a-f]{64}$')
    OR NOT coalesce(p_dimension IN ('commodity','subcommodity','unit','group','type'),false)
    OR (p_text IS NOT NULL AND (length(p_text) NOT BETWEEN 1 AND 160 OR p_text ~ '[[:cntrl:]]'))
    OR (p_commodity IS NOT NULL AND p_dimension<>'subcommodity')
    OR (p_group IS NOT NULL AND p_dimension<>'type')
  THEN RAISE EXCEPTION 'Invalid Forecast filter options request' USING ERRCODE='22023'; END IF;

  -- Reuse the exact native current authority, lock ordering, identity expectation and
  -- publication pointer of the data route. Do not return the internal probe page.
  gate=public.forecast_manufacturer_read(p_actor,p_org,p_locale,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,
    p_expected_actor,p_expected_org);
  IF gate->>'status' IS DISTINCT FROM 'ok' THEN RETURN gate; END IF;
  edition_id=(gate->'edition'->>'id')::uuid;
  IF (p_edition IS NOT NULL AND p_edition IS DISTINCT FROM edition_id)
    OR (edition_id IS NULL AND p_context IS NOT NULL)
  THEN RAISE EXCEPTION 'Forecast filter edition changed' USING ERRCODE='PFR04'; END IF;
  IF edition_id IS NULL THEN
    IF p_commodity IS NOT NULL OR p_group IS NOT NULL
    THEN RAISE EXCEPTION 'Forecast filter parent is not in this edition' USING ERRCODE='PFR06'; END IF;
    RETURN jsonb_build_object('status','ok','items','[]'::jsonb,'next',NULL);
  END IF;
  SELECT p.classification_labels INTO STRICT pinned_labels FROM public.forecast_publication p WHERE p.version_id=edition_id;
  SELECT v.id INTO STRICT nda_id FROM public.nda_version v WHERE v.is_current;
  query_text=lower(p_text);

  -- 0048 freezes only labels used by included forecast lines. Active mappings are
  -- restricted to those actual published subcommodities before offering A–E/type.
  WITH active_mappings AS MATERIALIZED (
    SELECT DISTINCT t.id AS type_id,t.code AS type_code,g.id AS group_id,g.code AS group_code
    FROM public.forecast_classification f JOIN public.dictionary_entry t ON t.id=f.commodity_type_id
      JOIN public.dictionary dt ON dt.id=t.dictionary_id AND dt.code='commodity_type'
      JOIN public.dictionary_entry g ON g.id=t.parent_entry_id
      JOIN public.dictionary dg ON dg.id=g.dictionary_id AND dg.code='commodity_group'
    WHERE p_dimension IN ('group','type') AND t.retired_at IS NULL AND g.retired_at IS NULL
      AND coalesce(pinned_labels->f.subcommodity_id::text->>'dictionary'='forecast_subcommodity',false)
  ), active_ids AS (
    SELECT DISTINCT a.group_id AS id,a.group_code AS code FROM active_mappings a WHERE p_dimension='group'
    UNION ALL
    SELECT a.type_id,a.type_code FROM active_mappings a
      WHERE p_dimension='type' AND (p_group IS NULL OR a.group_id=p_group)
  ), choices AS MATERIALIZED (
    SELECT j.key::uuid AS id,public.forecast_local_label(j.value,p_locale) AS name
    FROM jsonb_each(pinned_labels) j
    WHERE j.value->>'dictionary'=CASE p_dimension WHEN 'commodity' THEN 'forecast_commodity'
        WHEN 'subcommodity' THEN 'forecast_subcommodity' WHEN 'unit' THEN 'unit' END
      AND (p_commodity IS NULL OR j.value->>'parent'=p_commodity::text)
    UNION ALL
    SELECT a.id,public.forecast_local_label(jsonb_build_object('code',a.code,'names',(
      SELECT jsonb_object_agg(t.language::text,t.name) FROM public.dictionary_entry_translation t
      WHERE t.dictionary_entry_id=a.id)),p_locale)
    FROM active_ids a
  ), matches AS MATERIALIZED (
    SELECT x.id,x.name,lower(x.name) AS order_name FROM choices x
    WHERE query_text IS NULL OR strpos(lower(x.name),query_text)>0
  ), context AS MATERIALIZED (
    SELECT encode(sha256(convert_to(jsonb_build_array('forecast-options-v1',p_actor,p_org,nda_id,
      edition_id,p_dimension,query_text,p_commodity,p_group,p_locale,p_size,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(x.id,x.name) ORDER BY x.order_name,x.id),'[]'::jsonb)
        FROM matches x))::text,'UTF8')),'hex') AS digest
  ), anchor AS MATERIALIZED (
    SELECT x.id,x.order_name FROM matches x WHERE x.id=p_after
  ), selected AS MATERIALIZED (
    SELECT x.* FROM matches x CROSS JOIN context c LEFT JOIN anchor a ON true
    WHERE p_context IS NULL OR (p_context=c.digest AND (x.order_name,x.id)>(a.order_name,a.id))
    ORDER BY x.order_name,x.id LIMIT p_size+1
  ), visible AS MATERIALIZED (
    SELECT x.* FROM selected x ORDER BY x.order_name,x.id LIMIT p_size
  )
  SELECT (p_commodity IS NULL OR coalesce(pinned_labels->p_commodity::text->>'dictionary'='forecast_commodity',false))
      AND (p_group IS NULL OR EXISTS(SELECT 1 FROM active_mappings a WHERE a.group_id=p_group)),
    c.digest,EXISTS(SELECT 1 FROM anchor),
    jsonb_build_object('status','ok','items',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.name) ORDER BY x.order_name,x.id)
      FROM visible x
    ),'[]'::jsonb),'next',CASE WHEN (SELECT count(*) FROM selected)>p_size THEN jsonb_build_object(
      'version',1,'after',(SELECT x.id FROM visible x ORDER BY x.order_name DESC,x.id DESC LIMIT 1),
      'context',c.digest) ELSE NULL END)
    INTO valid_parent,context_sha,anchor_found,result FROM context c;
  IF p_context IS NOT NULL AND (p_context IS DISTINCT FROM context_sha OR NOT anchor_found)
  THEN RAISE EXCEPTION 'Forecast filter choices changed' USING ERRCODE='PFR04'; END IF;
  IF NOT valid_parent
  THEN RAISE EXCEPTION 'Forecast filter parent is not in this edition' USING ERRCODE='PFR06'; END IF;
  RETURN result;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_manufacturer_options(
  uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text) FROM PUBLIC;
