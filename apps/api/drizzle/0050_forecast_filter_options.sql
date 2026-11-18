CREATE FUNCTION public.forecast_manufacturer_options(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,
  p_locale text,p_edition uuid,p_dimension text,p_text text,p_commodity uuid,p_group uuid,p_page int,p_size int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition_id uuid; pinned_labels jsonb; valid_parent boolean; result jsonb;
BEGIN
  IF p_expected_actor IS NULL OR p_expected_org IS NULL
    OR NOT coalesce(p_page BETWEEN 1 AND 10000 AND p_size BETWEEN 1 AND 100,false)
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
  IF p_edition IS NOT NULL AND p_edition IS DISTINCT FROM edition_id
  THEN RAISE EXCEPTION 'Forecast filter edition changed' USING ERRCODE='PFR04'; END IF;
  IF edition_id IS NULL THEN
    IF p_commodity IS NOT NULL OR p_group IS NOT NULL
    THEN RAISE EXCEPTION 'Forecast filter parent is not in this edition' USING ERRCODE='PFR06'; END IF;
    RETURN jsonb_build_object('status','ok','items','[]'::jsonb,'nextPage',NULL);
  END IF;
  SELECT p.classification_labels INTO STRICT pinned_labels FROM public.forecast_publication p WHERE p.version_id=edition_id;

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
  ), selected AS MATERIALIZED (
    SELECT x.* FROM choices x
    WHERE p_text IS NULL OR strpos(lower(x.name),lower(p_text))>0
    ORDER BY lower(x.name),x.id LIMIT p_size+1 OFFSET (p_page-1)*p_size
  ), visible AS (
    SELECT x.* FROM selected x ORDER BY lower(x.name),x.id LIMIT p_size
  )
  SELECT (p_commodity IS NULL OR coalesce(pinned_labels->p_commodity::text->>'dictionary'='forecast_commodity',false))
      AND (p_group IS NULL OR EXISTS(SELECT 1 FROM active_mappings a WHERE a.group_id=p_group)),
    jsonb_build_object('status','ok','items',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',x.id,'name',x.name) ORDER BY lower(x.name),x.id)
      FROM visible x
    ),'[]'::jsonb),'nextPage',CASE WHEN (SELECT count(*) FROM selected)>p_size THEN p_page+1 ELSE NULL END)
    INTO valid_parent,result;
  IF NOT valid_parent
  THEN RAISE EXCEPTION 'Forecast filter parent is not in this edition' USING ERRCODE='PFR06'; END IF;
  RETURN result;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_manufacturer_options(
  uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,int) FROM PUBLIC;
