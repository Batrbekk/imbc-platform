-- IMBC № 7: derive child choices from the same published rows as the grid.
CREATE OR REPLACE FUNCTION public.forecast_workspace_values(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition uuid; result jsonb; size int=coalesce((p_query->>'size')::int,30); skip int=coalesce((p_query->>'offset')::int,0); dimension text=p_query->>'dimension';
  live_names jsonb='{}'::jsonb;
BEGIN
 IF p_query->>'expectedAccountId' IS NULL OR p_query->>'expectedOrganizationId' IS NULL THEN RAISE EXCEPTION 'Missing account scope' USING ERRCODE='PFR05'; END IF;
 gate=public.forecast_read_catalog(p_reader,p_actor,p_org,p_locale,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,(p_query->>'expectedAccountId')::uuid,(p_query->>'expectedOrganizationId')::uuid);
 IF gate->>'status'<>'ok' THEN RETURN gate; END IF;
 edition=(gate#>>'{edition,id}')::uuid;
 IF edition IS NULL OR edition IS DISTINCT FROM (p_query->>'editionId')::uuid THEN RAISE EXCEPTION 'Forecast edition changed' USING ERRCODE='PFR04'; END IF;
 IF size NOT BETWEEN 1 AND 100 OR skip<0 OR dimension IS NULL OR dimension NOT IN ('source','kpvedCode','tnVedCode','subcommodity','commodity') THEN RAISE EXCEPTION 'Invalid forecast facet' USING ERRCODE='22023'; END IF;
 -- P1-№3: the current reference names of the edition's subcategory entries, once per request.
 IF dimension IN ('commodity','subcommodity') THEN
   SELECT coalesce(jsonb_object_agg(el.entry_id::text,t.name),'{}'::jsonb) INTO live_names
     FROM public.forecast_edition_label el JOIN public.dictionary_entry_translation t
       ON t.dictionary_entry_id=el.entry_id AND t.language::text=p_locale AND t.name ~ '[^[:space:]]'
     WHERE el.version_id=edition;
 END IF;
 WITH choices AS MATERIALIZED(
   SELECT DISTINCT x.label,x.id FROM (
     SELECT CASE WHEN dimension='commodity' THEN r.commodity_id END AS id, CASE dimension WHEN 'source' THEN r.source_group WHEN 'kpvedCode' THEN r.kpved_code WHEN 'tnVedCode' THEN r.tn_ved_code
       WHEN 'commodity' THEN coalesce(live_names->>r.commodity_id::text,CASE p_locale WHEN 'kk' THEN r.commodity_kk WHEN 'ru' THEN r.commodity_ru ELSE r.commodity_en END)
       ELSE coalesce(live_names->>r.subcommodity_id::text,CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END) END AS label
     FROM public.forecast_edition_row r WHERE r.version_id=edition
       AND (NOT p_query?'sourceGroups' OR (p_query->'sourceGroups')?r.source_group)
       AND (NOT p_query?'commodityIds' OR (p_query->'commodityIds')?r.commodity_id::text)) x
   WHERE x.label IS NOT NULL AND strpos(lower(x.label),lower(coalesce(p_query->>'q','')))>0
 ), page AS(SELECT id,label FROM choices ORDER BY lower(label) COLLATE "C",label COLLATE "C",id OFFSET skip LIMIT size)
 SELECT jsonb_build_object('status','ok','offset',skip,'limit',size,'total',(SELECT count(*) FROM choices),'items',coalesce((SELECT jsonb_agg(CASE WHEN id IS NULL THEN to_jsonb(label) ELSE jsonb_build_object('id',id,'name',label) END ORDER BY lower(label) COLLATE "C",label COLLATE "C",id) FROM page),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;
