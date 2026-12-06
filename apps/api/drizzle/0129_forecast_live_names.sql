-- P1-№3 (designer pack 1, item 3; owner's ruling 06.12.2026): a published edition shows the names of its
-- category (commodity), subcategory (subcommodity entry) and unit as the reference has them now. Each name in the
-- reader's language is the current translation in dictionary_entry_translation, and only without one the name
-- frozen at publication in forecast_edition_row / forecast_edition_label (FCT read paths, 0049-0114). The
-- book's literal subcategory text (subcommodity_name) is a row fact and stays as published.
-- Expand-only (NFR-06): the immutable edition tables are not touched (no UPDATE, no re-projection); signatures,
-- SECURITY DEFINER, search_path and grants stay as before (CREATE OR REPLACE keeps the ACL; the PUBLIC
-- revokes are repeated). Performance (77 000 rows): the current names are joined once per request, edition
-- entries (a few hundred) with their translations, into a small in-memory map keyed by entry; every row then
-- reads its names from that map. No per-row subquery, and no join of the rows with a CTE: in PL/pgSQL the
-- generic plan misestimated such a CTE and chose a nested loop (2-6 s instead of 0.2 s on the volume test).
CREATE OR REPLACE FUNCTION public.forecast_read_catalog(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_text text,
  p_commodity uuid,p_subcommodity uuid,p_unit uuid,p_group uuid,p_type uuid,p_tn_ved text,p_kpved text,
  p_size integer,p_after uuid,p_context text,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actual_profile uuid; nda_id uuid; nda_number int; edition_id uuid; horizon int;
  query_text text; context_sha text; page jsonb; live_names jsonb;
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
    IF actual_profile IS NULL OR public.manufacturer_portal_lifecycle(actual_profile,p_org) NOT IN ('verified','pending_changes') THEN RETURN jsonb_build_object('status','profile_verification_required'); END IF;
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
  -- P1-№3: the current reference names of this edition's entries in the reader's language, once per request.
  SELECT coalesce(jsonb_object_agg(el.entry_id::text,t.name),'{}'::jsonb) INTO live_names
    FROM public.forecast_edition_label el JOIN public.dictionary_entry_translation t
      ON t.dictionary_entry_id=el.entry_id AND t.language::text=p_locale AND t.name ~ '[^[:space:]]'
    WHERE el.version_id=edition_id;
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
      coalesce(live_names->>l.commodity_id::text,public.forecast_local_label(l.commodity_labels,p_locale)) AS commodity,
      coalesce(live_names->>l.subcommodity_id::text,public.forecast_local_label(l.subcommodity_labels,p_locale)) AS subcommodity,
      coalesce(live_names->>l.unit_id::text,public.forecast_local_label(l.unit_labels,p_locale)) AS unit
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
    -- P1-№3: the current reference translation first, then the name frozen at publication.
    SELECT j.key::uuid AS id,coalesce(t.name,public.forecast_local_label(j.value,p_locale)) AS name
    FROM jsonb_each(pinned_labels) j
    LEFT JOIN public.dictionary_entry_translation t ON t.dictionary_entry_id=j.key::uuid AND t.language::text=p_locale
      AND t.name ~ '[^[:space:]]'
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
-- Workspace grid (SME and administrator desk, compact table, Manufacturer): as 0114; the names of category,
-- subcategory and unit for display, search, the subcategory filter and sorting are the current ones (P1-№3).
CREATE OR REPLACE FUNCTION public.forecast_workspace_read(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition uuid; result jsonb; page_size int; page_offset int; ord text; ascending bool; q text; pub timestamptz;
  staff boolean; tn_dictionary uuid; filtered boolean; total bigint; ids uuid[]; digits text; live_names jsonb;
BEGIN
  IF jsonb_typeof(p_query) IS DISTINCT FROM 'object' OR p_query->>'expectedAccountId' IS NULL OR p_query->>'expectedOrganizationId' IS NULL THEN RAISE EXCEPTION 'Missing account scope' USING ERRCODE='PFR05'; END IF;
  gate=public.forecast_read_catalog(p_reader,p_actor,p_org,p_locale,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,
    (p_query->>'expectedAccountId')::uuid,(p_query->>'expectedOrganizationId')::uuid);
  IF gate->>'status'<>'ok' THEN RETURN gate; END IF;
  staff=p_reader IN ('director','expert','administrator');
  edition=(gate#>>'{edition,id}')::uuid;
  IF p_query->>'editionId' IS NOT NULL AND (p_query->>'editionId')::uuid IS DISTINCT FROM edition THEN RAISE EXCEPTION 'Forecast edition changed' USING ERRCODE='PFR04'; END IF;
  page_size=coalesce((p_query->>'size')::integer,10);page_offset=coalesce((p_query->>'offset')::integer,0);
  ord=coalesce(p_query->>'sort','row');ascending=coalesce(p_query->>'direction','asc')='asc';q=lower(nullif(p_query->>'q',''));
  IF page_size NOT BETWEEN 1 AND 100 OR page_offset<0 OR (page_offset>0 AND p_query->>'editionId' IS NULL) OR ord NOT IN ('row','group','commodity','subcommodity','description','kpved','kpvedName','tnVed','quantity','unit')
    OR coalesce(p_query->>'direction','asc') NOT IN ('asc','desc') THEN RAISE EXCEPTION 'Invalid forecast window' USING ERRCODE='22023'; END IF;
  IF edition IS NULL THEN RETURN jsonb_build_object('status','ok','edition',null,'items','[]'::jsonb,'total',0,'offset',page_offset,'limit',page_size); END IF;
  SELECT published_at INTO STRICT pub FROM public.forecast_version WHERE id=edition;
  SELECT id INTO tn_dictionary FROM public.dictionary WHERE code='tn_ved';
  digits=CASE WHEN q ~ '^[0-9.[:space:]]+$' THEN nullif(regexp_replace(q,'[^0-9]','','g'),'') END;
  filtered=q IS NOT NULL OR p_query ?| ARRAY['sourceGroup','sourceGroups','kpvedCodes','tnVedCodes','subcommodityNames','tnVedPrefix',
    'kpvedPrefix','commodityIds','subcommodityIds','unitIds','groupIds','typeIds'];

  IF NOT filtered AND ord='row' AND ascending THEN
    -- The whole edition in source order: the row-number index and the stored count.
    SELECT s.row_count INTO total FROM public.forecast_edition_summary s WHERE s.version_id=edition;
    SELECT array_agg(x.line_id ORDER BY x.k) INTO ids FROM (
      SELECT r.line_id,row_number() OVER () AS k FROM (
        SELECT r0.line_id FROM public.forecast_edition_row r0 WHERE r0.version_id=edition
          ORDER BY r0.row_number OFFSET page_offset LIMIT page_size) r
    ) x;
  ELSE
    -- P1-№3: the current reference names of this edition's entries in the reader's language, once per request.
    SELECT coalesce(jsonb_object_agg(el.entry_id::text,t.name),'{}'::jsonb) INTO live_names
      FROM public.forecast_edition_label el JOIN public.dictionary_entry_translation t
        ON t.dictionary_entry_id=el.entry_id AND t.language::text=p_locale AND t.name ~ '[^[:space:]]'
      WHERE el.version_id=edition;
    WITH mapping AS MATERIALIZED(
      SELECT DISTINCT f.subcommodity_id,t.id AS type_id,g.id AS group_id,coalesce(public.forecast_local_label(
        jsonb_build_object('names',(SELECT jsonb_object_agg(tr.language::text,tr.name) FROM public.dictionary_entry_translation tr WHERE tr.dictionary_entry_id=g.id)),p_locale),g.code) AS group_name
      FROM public.forecast_classification f
      JOIN public.dictionary_entry t ON t.id=f.commodity_type_id AND t.retired_at IS NULL
      JOIN public.dictionary dt ON dt.id=t.dictionary_id AND dt.code='commodity_type'
      JOIN public.dictionary_entry g ON g.id=t.parent_entry_id AND g.retired_at IS NULL
      JOIN public.dictionary dg ON dg.id=g.dictionary_id AND dg.code='commodity_group'
    ), groupset AS MATERIALIZED(
      SELECT m.subcommodity_id,string_agg(m.group_name,', ' ORDER BY m.group_name,m.group_id) AS print
      FROM (SELECT DISTINCT subcommodity_id,group_id,group_name FROM mapping) m GROUP BY m.subcommodity_id
    ), tn AS MATERIALIZED(
      SELECT lower(e.code) AS code,t.name FROM public.dictionary_entry e JOIN public.dictionary_entry_translation t
        ON t.dictionary_entry_id=e.id AND t.language='ru'
      WHERE p_locale='ru' AND q IS NOT NULL AND e.dictionary_id=tn_dictionary AND e.retired_at IS NULL
    ), named AS (
      SELECT r.line_id,r.row_number,r.total_quantity,r.source_group,r.kpved_code,r.tn_ved_code,r.description,r.fpal_code,r.search_text,
        r.commodity_id,r.subcommodity_id,r.unit_id,g.print AS mapping_names,
        coalesce(live_names->>r.commodity_id::text,CASE p_locale WHEN 'kk' THEN r.commodity_kk WHEN 'ru' THEN r.commodity_ru ELSE r.commodity_en END) AS commodity,
        coalesce(live_names->>r.subcommodity_id::text,CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END) AS subcommodity,
        coalesce(live_names->>r.unit_id::text,CASE p_locale WHEN 'kk' THEN r.unit_kk WHEN 'ru' THEN r.unit_ru ELSE r.unit_en END) AS unit,
        CASE WHEN p_locale='ru' THEN coalesce(kr.name,r.kpved_name) ELSE r.kpved_name END AS kpved_name,
        tn.name AS tn_ved_name
      FROM public.forecast_edition_row r
      LEFT JOIN groupset g ON g.subcommodity_id=r.subcommodity_id
      LEFT JOIN public.dictionary_entry_translation kr ON p_locale='ru' AND kr.dictionary_entry_id=r.kpved_entry_id AND kr.language='ru'
      LEFT JOIN tn ON tn.code=lower(r.tn_ved_code)
      WHERE r.version_id=edition
    ), matches AS MATERIALIZED(
      SELECT x.line_id,x.row_number,x.total_quantity,
        lower(CASE ord WHEN 'group' THEN coalesce(x.source_group,x.mapping_names) WHEN 'commodity' THEN x.commodity WHEN 'subcommodity' THEN x.subcommodity
          WHEN 'description' THEN x.description WHEN 'kpved' THEN x.kpved_code WHEN 'kpvedName' THEN x.kpved_name WHEN 'tnVed' THEN x.tn_ved_code WHEN 'unit' THEN x.unit END) AS sort_text
      FROM named x
      WHERE (q IS NULL OR strpos(x.search_text,q)>0 OR strpos(lower(x.commodity),q)>0 OR strpos(lower(x.subcommodity),q)>0
          OR strpos(lower(x.unit),q)>0 OR strpos(lower(x.kpved_name),q)>0 OR strpos(lower(x.tn_ved_name),q)>0 OR strpos(lower(x.mapping_names),q)>0
          OR (staff AND strpos(lower(x.fpal_code),q)>0)
          OR (digits IS NOT NULL AND (strpos(regexp_replace(x.kpved_code,'[^0-9]','','g'),digits)>0 OR strpos(x.tn_ved_code,digits)>0)))
        AND (p_query->>'sourceGroup' IS NULL OR x.source_group=p_query->>'sourceGroup')
        AND (NOT p_query?'sourceGroups' OR (p_query->'sourceGroups')?x.source_group)
        AND (NOT p_query?'kpvedCodes' OR (p_query->'kpvedCodes')?x.kpved_code)
        AND (NOT p_query?'tnVedCodes' OR (p_query->'tnVedCodes')?x.tn_ved_code)
        AND (NOT p_query?'subcommodityNames' OR (p_query->'subcommodityNames')?x.subcommodity)
        AND (p_query->>'tnVedPrefix' IS NULL OR starts_with(x.tn_ved_code,p_query->>'tnVedPrefix'))
        AND (p_query->>'kpvedPrefix' IS NULL OR starts_with(lower(x.kpved_code),lower(p_query->>'kpvedPrefix')))
        AND (NOT p_query?'commodityIds' OR (p_query->'commodityIds')?x.commodity_id::text)
        AND (NOT p_query?'subcommodityIds' OR (p_query->'subcommodityIds')?x.subcommodity_id::text)
        AND (NOT p_query?'unitIds' OR (p_query->'unitIds')?x.unit_id::text)
        AND (NOT p_query?'groupIds' AND NOT p_query?'typeIds' OR EXISTS(SELECT 1 FROM mapping m WHERE m.subcommodity_id=x.subcommodity_id
          AND (NOT p_query?'groupIds' OR (p_query->'groupIds')?m.group_id::text) AND (NOT p_query?'typeIds' OR (p_query->'typeIds')?m.type_id::text)))
    ), page AS (
      SELECT m.line_id,row_number() OVER () AS k FROM (
        SELECT m0.line_id FROM matches m0 ORDER BY CASE WHEN ascending AND ord='row' THEN m0.row_number END,CASE WHEN NOT ascending AND ord='row' THEN m0.row_number END DESC,
          CASE WHEN ascending AND ord='quantity' THEN m0.total_quantity END,CASE WHEN NOT ascending AND ord='quantity' THEN m0.total_quantity END DESC,
          CASE WHEN ascending THEN m0.sort_text END COLLATE "C" NULLS LAST,CASE WHEN NOT ascending THEN m0.sort_text END COLLATE "C" DESC NULLS LAST,m0.row_number,m0.line_id
        OFFSET page_offset LIMIT page_size) m
    )
    SELECT (SELECT count(*) FROM matches),(SELECT array_agg(p.line_id ORDER BY p.k) FROM page p) INTO total,ids;
  END IF;

  -- The page itself: at most 100 rows, with display names and live classification groups.
  WITH mapping AS MATERIALIZED(
    SELECT DISTINCT f.subcommodity_id,g.id AS group_id,coalesce(public.forecast_local_label(
      jsonb_build_object('names',(SELECT jsonb_object_agg(tr.language::text,tr.name) FROM public.dictionary_entry_translation tr WHERE tr.dictionary_entry_id=g.id)),p_locale),g.code) AS group_name
    FROM public.forecast_classification f
    JOIN public.dictionary_entry t ON t.id=f.commodity_type_id AND t.retired_at IS NULL
    JOIN public.dictionary dt ON dt.id=t.dictionary_id AND dt.code='commodity_type'
    JOIN public.dictionary_entry g ON g.id=t.parent_entry_id AND g.retired_at IS NULL
    JOIN public.dictionary dg ON dg.id=g.dictionary_id AND dg.code='commodity_group'
    WHERE f.subcommodity_id IN (SELECT r.subcommodity_id FROM public.forecast_edition_row r WHERE r.version_id=edition AND r.line_id=ANY(ids))
  ), groupset AS (
    SELECT m.subcommodity_id,jsonb_agg(jsonb_build_object('id',m.group_id,'name',m.group_name) ORDER BY m.group_name,m.group_id) AS list
    FROM mapping m GROUP BY m.subcommodity_id
  )
  SELECT jsonb_build_object('status','ok','edition',jsonb_build_object('id',edition,'horizonEndYear',(gate#>>'{edition,horizonEndYear}')::int,'publishedAt',to_char(pub at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')),'offset',page_offset,'limit',page_size,'total',coalesce(total,0),'items',
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.line_id,'kpvedCode',r.kpved_code,
      'kpvedName',CASE WHEN p_locale='ru' THEN coalesce(kr.name,r.kpved_name) ELSE r.kpved_name END,'tnVedCode',r.tn_ved_code,
      'tnVedName',CASE WHEN p_locale='ru' THEN (SELECT t.name FROM public.dictionary_entry e JOIN public.dictionary_entry_translation t
          ON t.dictionary_entry_id=e.id AND t.language='ru'
        WHERE e.dictionary_id=tn_dictionary AND lower(e.code)=lower(r.tn_ved_code) AND e.retired_at IS NULL LIMIT 1) END,
      'commodity',jsonb_build_object('id',r.commodity_id,'name',coalesce(lc.name,CASE p_locale WHEN 'kk' THEN r.commodity_kk WHEN 'ru' THEN r.commodity_ru ELSE r.commodity_en END)),
      'subcommodity',jsonb_build_object('id',r.subcommodity_id,'name',coalesce(ls.name,CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END)),
      'description',r.description,'unit',jsonb_build_object('id',r.unit_id,'name',coalesce(lu.name,CASE p_locale WHEN 'kk' THEN r.unit_kk WHEN 'ru' THEN r.unit_ru ELSE r.unit_en END)),
      'totalQuantity',r.total_quantity::text,
      'hasApprovedManufacturerClassification',coalesce(jsonb_array_length(g.list),0)>0,'sourceGroup',r.source_group,'groups',coalesce(g.list,'[]'::jsonb))
      || CASE WHEN staff THEN jsonb_build_object('fpalCode',r.fpal_code) ELSE '{}'::jsonb END ORDER BY u.k)
      FROM unnest(coalesce(ids,'{}'::uuid[])) WITH ORDINALITY u(id,k)
      JOIN public.forecast_edition_row r ON r.version_id=edition AND r.line_id=u.id
      LEFT JOIN groupset g ON g.subcommodity_id=r.subcommodity_id
      LEFT JOIN public.dictionary_entry_translation kr ON p_locale='ru' AND kr.dictionary_entry_id=r.kpved_entry_id AND kr.language='ru'
      -- P1-№3: the page's own entries, by key: the current translation, then the frozen name.
      LEFT JOIN public.dictionary_entry_translation lc ON lc.dictionary_entry_id=r.commodity_id AND lc.language::text=p_locale AND lc.name ~ '[^[:space:]]'
      LEFT JOIN public.dictionary_entry_translation ls ON ls.dictionary_entry_id=r.subcommodity_id AND ls.language::text=p_locale AND ls.name ~ '[^[:space:]]'
      LEFT JOIN public.dictionary_entry_translation lu ON lu.dictionary_entry_id=r.unit_id AND lu.language::text=p_locale AND lu.name ~ '[^[:space:]]'),'[]'::jsonb)) INTO result;
  RETURN result;
END $$;
--> statement-breakpoint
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
 IF size NOT BETWEEN 1 AND 100 OR skip<0 OR dimension IS NULL OR dimension NOT IN ('source','kpvedCode','tnVedCode','subcommodity') THEN RAISE EXCEPTION 'Invalid forecast facet' USING ERRCODE='22023'; END IF;
 -- P1-№3: the current reference names of the edition's subcategory entries, once per request.
 IF dimension='subcommodity' THEN
   SELECT coalesce(jsonb_object_agg(el.entry_id::text,t.name),'{}'::jsonb) INTO live_names
     FROM public.forecast_edition_label el JOIN public.dictionary_entry_translation t
       ON t.dictionary_entry_id=el.entry_id AND t.language::text=p_locale AND t.name ~ '[^[:space:]]'
     WHERE el.version_id=edition;
 END IF;
 WITH choices AS MATERIALIZED(
   SELECT DISTINCT x.label FROM (
     SELECT CASE dimension WHEN 'source' THEN r.source_group WHEN 'kpvedCode' THEN r.kpved_code WHEN 'tnVedCode' THEN r.tn_ved_code
       ELSE coalesce(live_names->>r.subcommodity_id::text,CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END) END AS label
     FROM public.forecast_edition_row r WHERE r.version_id=edition) x
   WHERE x.label IS NOT NULL AND strpos(lower(x.label),lower(coalesce(p_query->>'q','')))>0
 ), page AS(SELECT label FROM choices ORDER BY lower(label) COLLATE "C",label COLLATE "C" OFFSET skip LIMIT size)
 SELECT jsonb_build_object('status','ok','offset',skip,'limit',size,'total',(SELECT count(*) FROM choices),'items',coalesce((SELECT jsonb_agg(label ORDER BY lower(label) COLLATE "C",label COLLATE "C") FROM page),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;
--> statement-breakpoint
-- Commodity documents: the current reference translation first, then the name frozen at publication (P1-№3).
CREATE OR REPLACE FUNCTION public.portal_forecast_items(v uuid,lang text,staff boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 WITH used AS (SELECT DISTINCT commodity_id AS c FROM public.forecast_line WHERE forecast_version_id=v), grouped AS (
 SELECT x.c,coalesce(CASE WHEN t.name ~ '[^[:space:]]' THEN t.name END,CASE lang WHEN 'kk' THEN el.name_kk WHEN 'ru' THEN el.name_ru WHEN 'en' THEN el.name_en END,e.code) label,
 f.id file_id,f.original_name,f.byte_size,coalesce(o.id IS NOT NULL AND o.purge_requested_at IS NULL AND o.purpose::text='forecast_commodity_pdf' AND o.data_class='f_forecast' AND f.detected_media_type='application/pdf' AND f.storage_verified_at IS NOT NULL,false) AS available
 FROM used x JOIN public.dictionary_entry e ON e.id=x.c LEFT JOIN public.dictionary_entry_translation t ON t.dictionary_entry_id=e.id AND t.language::text=lang
 LEFT JOIN public.forecast_edition_label el ON el.version_id=v AND el.entry_id=x.c LEFT JOIN public.portal_forecast_document d ON d.version_id=v AND d.commodity_id=x.c
 LEFT JOIN public.file_version f ON f.id=d.file_version_id AND f.file_object_id=d.file_object_id LEFT JOIN public.file_object o ON o.id=d.file_object_id)
 SELECT coalesce(jsonb_agg(jsonb_build_object('commodityId',c,'label',label,'available',available)||CASE WHEN staff THEN jsonb_build_object('document',CASE WHEN available THEN jsonb_build_object('fileVersionId',file_id,'name',original_name,'sizeBytes',byte_size) ELSE NULL END) ELSE '{}'::jsonb END ORDER BY label COLLATE "C",c),'[]'::jsonb) FROM grouped
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_read_catalog(text,uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,integer,uuid,text,uuid,uuid),
  public.forecast_read_catalog_options(text,uuid,uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,integer,uuid,text),
  public.forecast_workspace_read(text,uuid,uuid,text,jsonb),public.forecast_workspace_values(text,uuid,uuid,text,jsonb),
  public.portal_forecast_items(uuid,text,boolean) FROM PUBLIC;
