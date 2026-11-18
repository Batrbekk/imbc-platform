-- Extend the published-only view to the other IMBC staff readers.
-- Preserve both installed manufacturer and director wrappers and their cursor digests.
CREATE OR REPLACE FUNCTION public.forecast_read_catalog(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_text text,
  p_commodity uuid,p_subcommodity uuid,p_unit uuid,p_group uuid,p_type uuid,p_tn_ved text,p_kpved text,
  p_size integer,p_after uuid,p_context text,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actual_profile uuid; nda_id uuid; nda_number int; edition_id uuid; horizon int;
  query_text text; context_sha text; page jsonb;
  reader_condition text := CASE WHEN p_reader='manufacturer' THEN 'nda_accepted' ELSE 'none' END;
BEGIN
  PERFORM public.forecast_require_read_committed();
  IF p_reader IS NULL OR p_reader NOT IN ('manufacturer','director','expert','administrator')
    THEN RAISE EXCEPTION 'Invalid Forecast reader role' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
    WHERE a.id=p_actor AND a.organization_id=p_org AND a.state='active' AND a.role::text=p_reader
      AND (p_reader='manufacturer' AND o.type='manufacturer' OR p_reader<>'manufacturer' AND o.type='imbc') FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forecast access denied' USING ERRCODE='42501'; END IF;
  IF (p_expected_actor IS NULL) IS DISTINCT FROM (p_expected_org IS NULL)
      OR (p_reader<>'manufacturer' AND p_expected_actor IS NULL)
    THEN RAISE EXCEPTION 'Incomplete expected Forecast identity' USING ERRCODE='22023'; END IF;
  IF p_expected_actor IS NOT NULL AND (p_expected_actor IS DISTINCT FROM p_actor
      OR p_expected_org IS DISTINCT FROM p_org)
    THEN RAISE EXCEPTION 'Forecast account context changed' USING ERRCODE='PFR05'; END IF;

  -- Continue using the NDA writer's account -> publication key -> current policy order.
  -- The IMBC read-only roles have no manufacturer profile or NDA gate.
  IF p_reader='manufacturer' THEN PERFORM pg_advisory_xact_lock_shared(19761118,45); END IF;
  LOCK TABLE public.policy_rule IN SHARE MODE;
  IF NOT EXISTS(SELECT 1 FROM public.policy_rule WHERE role::text=p_reader AND data_class='f_forecast'
        AND action='forecast.read' AND condition::text=reader_condition AND effect='allow')
    OR EXISTS(SELECT 1 FROM public.policy_rule WHERE role::text=p_reader AND data_class='f_forecast'
        AND action='forecast.read' AND (effect='deny' OR condition::text<>reader_condition))
  THEN RAISE EXCEPTION 'Forecast access denied' USING ERRCODE='42501'; END IF;

  IF p_reader='manufacturer' THEN
    SELECT p.id INTO actual_profile FROM public.manufacturer_profile p
      WHERE p.organization_id=p_org AND p.status='verified' AND p.verified_at IS NOT NULL FOR SHARE OF p;
    IF actual_profile IS NULL THEN RETURN jsonb_build_object('status','profile_verification_required'); END IF;
    -- The shared publication key keeps this immutable legal text current until content is read.
    SELECT v.id,v.version_number INTO nda_id,nda_number FROM public.nda_version v
      WHERE v.is_current AND v.body ~ '[^[:space:]]';
    IF nda_id IS NULL THEN RETURN jsonb_build_object('status','nda_unavailable'); END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.account_nda_acceptance c
      WHERE c.user_account_id=p_actor AND c.organization_id=p_org AND c.nda_version_id=nda_id
        AND (EXISTS(SELECT 1 FROM public.nda_acceptance n WHERE n.account_nda_acceptance_id=c.id
          AND n.profile_id=actual_profile AND n.organization_id=p_org AND n.nda_version_id=nda_id)
        OR EXISTS(SELECT 1 FROM public.nda_acceptance_bridge b WHERE b.account_nda_acceptance_id=c.id
          AND b.profile_id=actual_profile AND b.organization_id=p_org AND b.nda_version_id=nda_id))
    ) THEN RETURN jsonb_build_object('status','nda_acceptance_required','versionNumber',nda_number); END IF;
  END IF;

  IF NOT coalesce(p_locale IN ('kk','ru','en') AND p_size BETWEEN 1 AND 100,false)
    OR (p_tn_ved IS NOT NULL AND p_tn_ved !~ '^[0-9]{1,10}$')
    OR (p_kpved IS NOT NULL AND (length(p_kpved) NOT BETWEEN 1 AND 64 OR p_kpved ~ '[[:cntrl:]]'))
    OR (p_text IS NOT NULL AND (length(p_text) NOT BETWEEN 1 AND 160 OR p_text ~ '[[:cntrl:]]'))
    OR (p_after IS NULL) IS DISTINCT FROM (p_context IS NULL)
    OR (p_context IS NOT NULL AND p_context !~ '^[0-9a-f]{64}$')
  THEN RAISE EXCEPTION 'Invalid Forecast reader input' USING ERRCODE='22023'; END IF;

  PERFORM pg_advisory_xact_lock_shared(19761118,48);
  SELECT v.id,v.horizon_end_year INTO edition_id,horizon
    FROM public.forecast_version v JOIN public.forecast_publication p ON p.version_id=v.id
      AND p.published_at=v.published_at AND p.actor_id=v.published_by
    WHERE v.is_current;
  IF edition_id IS NULL THEN
    IF p_context IS NOT NULL THEN RAISE EXCEPTION 'Forecast page changed' USING ERRCODE='PFR04'; END IF;
    RETURN jsonb_build_object('status','ok','edition',NULL,'items','[]'::jsonb,'next',NULL);
  END IF;

  query_text=lower(p_text);
  -- Crosswalk facts and page contents share one committed SQL snapshot. A mapping
  -- change between pages invalidates the cursor instead of skipping/duplicating rows.
  WITH crosswalk AS MATERIALIZED (
    SELECT f.subcommodity_id,t.id AS type_id,g.id AS group_id
    FROM public.forecast_classification f JOIN public.dictionary_entry t ON t.id=f.commodity_type_id
      JOIN public.dictionary dt ON dt.id=t.dictionary_id AND dt.code='commodity_type'
      JOIN public.dictionary_entry g ON g.id=t.parent_entry_id
      JOIN public.dictionary dg ON dg.id=g.dictionary_id AND dg.code='commodity_group'
    WHERE t.retired_at IS NULL AND g.retired_at IS NULL
  ), context AS MATERIALIZED (
    SELECT encode(sha256(convert_to(jsonb_build_array(CASE WHEN p_reader IN ('manufacturer','director') THEN to_jsonb(1)
        ELSE jsonb_build_array('staff-forecast-v1',p_reader,p_org) END,p_actor,actual_profile,nda_id,edition_id,p_locale,
      query_text,p_commodity,p_subcommodity,p_unit,p_group,p_type,p_tn_ved,p_kpved,p_size,
      (SELECT coalesce(jsonb_agg(jsonb_build_array(c.subcommodity_id,c.type_id,c.group_id)
        ORDER BY c.subcommodity_id,c.type_id,c.group_id),'[]'::jsonb) FROM crosswalk c))::text,'UTF8')),'hex') AS digest
  ), selected AS MATERIALIZED (
    SELECT l.line_id,l.kpved_code,l.kpved_name,l.tn_ved_code,l.commodity_id,l.subcommodity_id,l.description,
      l.unit_id,l.total_quantity::text AS total_quantity,n.commodity,n.subcommodity,n.unit,
      EXISTS(SELECT 1 FROM crosswalk c WHERE c.subcommodity_id=l.subcommodity_id) AS mapped
    FROM public.forecast_edition_lines l
    CROSS JOIN context d
    CROSS JOIN LATERAL (SELECT
      public.forecast_local_label(l.commodity_labels,p_locale) AS commodity,
      public.forecast_local_label(l.subcommodity_labels,p_locale) AS subcommodity,
      public.forecast_local_label(l.unit_labels,p_locale) AS unit
    ) n
    WHERE l.is_current AND l.version_id=edition_id
      AND (p_after IS NULL OR l.line_id>p_after)
      AND (p_context IS NULL OR p_context=d.digest)
      AND (p_commodity IS NULL OR l.commodity_id=p_commodity)
      AND (p_subcommodity IS NULL OR l.subcommodity_id=p_subcommodity)
      AND (p_unit IS NULL OR l.unit_id=p_unit)
      AND (p_tn_ved IS NULL OR starts_with(l.tn_ved_code,p_tn_ved))
      AND (p_kpved IS NULL OR starts_with(l.kpved_code,p_kpved))
      AND (p_group IS NULL AND p_type IS NULL OR EXISTS(SELECT 1 FROM crosswalk c
        WHERE c.subcommodity_id=l.subcommodity_id AND (p_group IS NULL OR c.group_id=p_group)
          AND (p_type IS NULL OR c.type_id=p_type)))
      AND (query_text IS NULL OR strpos(lower(l.description),query_text)>0
        OR strpos(lower(l.kpved_name),query_text)>0 OR strpos(lower(n.commodity),query_text)>0
        OR strpos(lower(n.subcommodity),query_text)>0 OR strpos(lower(n.unit),query_text)>0)
    ORDER BY l.line_id LIMIT p_size+1
  ), visible AS MATERIALIZED (
    SELECT s.* FROM selected s ORDER BY s.line_id LIMIT p_size
  )
  SELECT d.digest,jsonb_build_object('status','ok','edition',jsonb_build_object('id',edition_id,'horizonEndYear',horizon),
    'items',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',x.line_id,'kpvedCode',x.kpved_code,'kpvedName',x.kpved_name,
        'tnVedCode',x.tn_ved_code,'commodity',jsonb_build_object('id',x.commodity_id,'name',x.commodity),
        'subcommodity',jsonb_build_object('id',x.subcommodity_id,'name',x.subcommodity),'description',x.description,
        'unit',jsonb_build_object('id',x.unit_id,'name',x.unit),'totalQuantity',x.total_quantity,
        'hasApprovedManufacturerClassification',x.mapped) ORDER BY x.line_id)
      FROM visible x
    ),'[]'::jsonb),'next',CASE WHEN (SELECT count(*) FROM selected)>p_size
      THEN jsonb_build_object('version',1,'after',(SELECT x.line_id FROM visible x ORDER BY x.line_id DESC LIMIT 1),
        'context',d.digest)
      ELSE NULL END)
    INTO context_sha,page FROM context d;
  IF p_context IS NOT NULL AND p_context IS DISTINCT FROM context_sha
    THEN RAISE EXCEPTION 'Forecast page changed' USING ERRCODE='PFR04'; END IF;
  RETURN page;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.forecast_read_catalog_options(p_reader text,p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,
  p_locale text,p_edition uuid,p_dimension text,p_text text,p_commodity uuid,p_group uuid,p_size int,p_after uuid,p_context text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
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
  gate=public.forecast_read_catalog(p_reader,p_actor,p_org,p_locale,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,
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
  IF p_reader='manufacturer' THEN
    SELECT v.id INTO STRICT nda_id FROM public.nda_version v WHERE v.is_current;
  END IF;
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
    SELECT encode(sha256(convert_to(jsonb_build_array(CASE WHEN p_reader IN ('manufacturer','director') THEN 'forecast-options-v1'
        ELSE 'staff-forecast-options-v1:'||p_reader END,p_actor,p_org,nda_id,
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
CREATE FUNCTION public.forecast_expert_read(p_actor uuid,p_org uuid,p_locale text,p_text text,
  p_commodity uuid,p_subcommodity uuid,p_unit uuid,p_group uuid,p_type uuid,p_tn_ved text,p_kpved text,
  p_size integer,p_after uuid,p_context text,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.forecast_read_catalog('expert',p_actor,p_org,p_locale,p_text,p_commodity,p_subcommodity,p_unit,p_group,p_type,
    p_tn_ved,p_kpved,p_size,p_after,p_context,p_expected_actor,p_expected_org)
$$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_expert_options(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,
  p_locale text,p_edition uuid,p_dimension text,p_text text,p_commodity uuid,p_group uuid,p_size int,p_after uuid,p_context text) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.forecast_read_catalog_options('expert',p_actor,p_org,p_expected_actor,p_expected_org,p_locale,p_edition,p_dimension,p_text,p_commodity,p_group,p_size,p_after,p_context)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_expert_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,integer,uuid,text,uuid,uuid),
  public.forecast_expert_options(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.forecast_administrator_read(p_actor uuid,p_org uuid,p_locale text,p_text text,
  p_commodity uuid,p_subcommodity uuid,p_unit uuid,p_group uuid,p_type uuid,p_tn_ved text,p_kpved text,
  p_size integer,p_after uuid,p_context text,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.forecast_read_catalog('administrator',p_actor,p_org,p_locale,p_text,p_commodity,p_subcommodity,p_unit,p_group,p_type,
    p_tn_ved,p_kpved,p_size,p_after,p_context,p_expected_actor,p_expected_org)
$$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_administrator_options(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid,
  p_locale text,p_edition uuid,p_dimension text,p_text text,p_commodity uuid,p_group uuid,p_size int,p_after uuid,p_context text) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.forecast_read_catalog_options('administrator',p_actor,p_org,p_expected_actor,p_expected_org,p_locale,p_edition,p_dimension,p_text,p_commodity,p_group,p_size,p_after,p_context)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_administrator_read(uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,integer,uuid,text,uuid,uuid),
  public.forecast_administrator_options(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,int,uuid,text) FROM PUBLIC;
