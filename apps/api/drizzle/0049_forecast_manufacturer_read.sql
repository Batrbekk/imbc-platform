CREATE INDEX "forecast_line_edition_page_idx" ON "forecast_line" USING btree ("forecast_version_id","id");
--> statement-breakpoint
CREATE FUNCTION public.forecast_local_label(p_label jsonb,p_language text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT coalesce(nullif(p_label->'names'->>p_language,''),
    nullif(p_label->'names'->>'kk',''),nullif(p_label->'names'->>'ru',''),
    nullif(p_label->'names'->>'en',''),p_label->>'code')
$$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_manufacturer_read(p_actor uuid,p_org uuid,p_locale text,p_text text,
  p_commodity uuid,p_subcommodity uuid,p_unit uuid,p_group uuid,p_type uuid,p_tn_ved text,p_kpved text,
  p_size integer,p_after uuid,p_context text,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actual_profile uuid; nda_id uuid; nda_number int; edition_id uuid; horizon int;
  query_text text; context_sha text; page jsonb;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM 1 FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
    WHERE a.id=p_actor AND a.organization_id=p_org AND a.state='active' AND a.role='manufacturer'
      AND o.type='manufacturer' FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Manufacturer Forecast access denied' USING ERRCODE='42501'; END IF;
  IF (p_expected_actor IS NULL) IS DISTINCT FROM (p_expected_org IS NULL)
    THEN RAISE EXCEPTION 'Incomplete expected Forecast identity' USING ERRCODE='22023'; END IF;
  IF p_expected_actor IS NOT NULL AND (p_expected_actor IS DISTINCT FROM p_actor
      OR p_expected_org IS DISTINCT FROM p_org)
    THEN RAISE EXCEPTION 'Forecast account context changed' USING ERRCODE='PFR05'; END IF;

  -- Match the NDA writer's account -> publication key -> current policy order.
  -- Each subsequent statement sees commitments made while waiting on those locks.
  PERFORM pg_advisory_xact_lock_shared(19761118,45);
  LOCK TABLE public.policy_rule IN SHARE MODE;
  IF NOT EXISTS(SELECT 1 FROM public.policy_rule WHERE role='manufacturer' AND data_class='f_forecast'
        AND action='forecast.read' AND condition='nda_accepted' AND effect='allow')
    OR EXISTS(SELECT 1 FROM public.policy_rule WHERE role='manufacturer' AND data_class='f_forecast'
        AND action='forecast.read' AND (effect='deny' OR condition<>'nda_accepted'))
  THEN RAISE EXCEPTION 'Manufacturer Forecast access denied' USING ERRCODE='42501'; END IF;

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
    SELECT encode(sha256(convert_to(jsonb_build_array(1,p_actor,actual_profile,nda_id,edition_id,p_locale,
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
REVOKE EXECUTE ON FUNCTION public.forecast_local_label(jsonb,text),public.forecast_manufacturer_read(
  uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,integer,uuid,text,uuid,uuid) FROM PUBLIC;
