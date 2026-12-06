-- P2 (06.12.2026; FC-04, FC-05, ADM-08; continues 0129 / P1-№3): the KPVED name of a published forecast row is the current
-- translation of its KPVED entry (kpved_entry_id) in the reader's language (kk, ru, en); only without one the name
-- frozen at publication (the book's KPVED_name). The TN VED name is the current translation of the TN VED code in
-- the reader's language (0114 had it for Russian only; there is no frozen TN VED name). Before:
-- forecast_read_catalog (the Manufacturer's table, the SME/administrator/director lists and their text search)
-- returned the frozen name in every language, and the workspace grid took the reference name in Russian only, so
-- the official KPVED names loaded on 06.12.2026 (ru, kk) did not reach every reader.
-- Display, the text search and the KPVED-name sort use the shown name. Filter choices (forecast_read_catalog_options,
-- forecast_workspace_values) carry no KPVED or TN VED names (those facets are codes) and stay as in 0129.
-- Expand-only (NFR-06): the immutable edition tables are not touched; signatures, SECURITY DEFINER (only the
-- workspace grid has it), search_path and grants stay as before (CREATE OR REPLACE keeps the ACL; the PUBLIC revokes
-- are repeated). Performance as 0129: the KPVED names are read once per request into a small in-memory map keyed by
-- entry, and only when the text search or the KPVED-name sort needs them for every row; a page (at most 100 rows)
-- joins its own entries by key. No per-row subquery over the edition, no join of the rows with a CTE.
CREATE OR REPLACE FUNCTION public.forecast_read_catalog(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_text text,
  p_commodity uuid,p_subcommodity uuid,p_unit uuid,p_group uuid,p_type uuid,p_tn_ved text,p_kpved text,
  p_size integer,p_after uuid,p_context text,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actual_profile uuid; nda_id uuid; nda_number int; edition_id uuid; horizon int;
  query_text text; context_sha text; page jsonb; live_names jsonb; live_kpved jsonb := '{}'::jsonb;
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
  -- 0132: the current KPVED names in the reader's language, once per request and only for a text search (the page
  -- itself joins its at most 100 rows by key below). KPVED entries are not edition labels: the map is the KPVED
  -- reference in the reader's language (a few hundred entries), as the workspace grid reads the TN VED reference.
  IF query_text IS NOT NULL THEN
    SELECT coalesce(jsonb_object_agg(t.dictionary_entry_id::text,t.name),'{}'::jsonb) INTO live_kpved
      FROM public.dictionary d JOIN public.dictionary_entry e ON e.dictionary_id=d.id
      JOIN public.dictionary_entry_translation t ON t.dictionary_entry_id=e.id AND t.language::text=p_locale
        AND t.name ~ '[^[:space:]]'
      WHERE d.code='kpved';
  END IF;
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
    SELECT l.line_id,l.kpved_code,l.kpved_name,l.kpved_entry_id,l.tn_ved_code,l.commodity_id,l.subcommodity_id,l.description,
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
        OR strpos(lower(coalesce(live_kpved->>l.kpved_entry_id::text,l.kpved_name)),query_text)>0
        OR strpos(lower(n.commodity),query_text)>0
        OR strpos(lower(n.subcommodity),query_text)>0 OR strpos(lower(n.unit),query_text)>0)
    ORDER BY l.line_id LIMIT p_size+1
  ), visible AS MATERIALIZED (
    SELECT s.* FROM selected s ORDER BY s.line_id LIMIT p_size
  )
  SELECT d.digest,jsonb_build_object('status','ok','edition',jsonb_build_object('id',edition_id,'horizonEndYear',horizon),
    'items',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',x.line_id,'kpvedCode',x.kpved_code,'kpvedName',coalesce(kt.name,x.kpved_name),
        'tnVedCode',x.tn_ved_code,'commodity',jsonb_build_object('id',x.commodity_id,'name',x.commodity),
        'subcommodity',jsonb_build_object('id',x.subcommodity_id,'name',x.subcommodity),'description',x.description,
        'unit',jsonb_build_object('id',x.unit_id,'name',x.unit),'totalQuantity',x.total_quantity,
        'hasApprovedManufacturerClassification',x.mapped) ORDER BY x.line_id)
      FROM visible x
      -- 0132: the page's own KPVED entries, by key: the current translation, then the name frozen at publication.
      LEFT JOIN public.dictionary_entry_translation kt ON kt.dictionary_entry_id=x.kpved_entry_id
        AND kt.language::text=p_locale AND kt.name ~ '[^[:space:]]'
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
-- Workspace grid (SME and administrator desk, compact table, Manufacturer): as 0129; the KPVED and TN VED names for
-- display, search and the KPVED-name sort are the current ones in the reader's language (0132).
CREATE OR REPLACE FUNCTION public.forecast_workspace_read(p_reader text,p_actor uuid,p_org uuid,p_locale text,p_query jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb; edition uuid; result jsonb; page_size int; page_offset int; ord text; ascending bool; q text; pub timestamptz;
  staff boolean; tn_dictionary uuid; filtered boolean; total bigint; ids uuid[]; digits text; live_names jsonb;
  live_kpved jsonb := '{}'::jsonb;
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
    -- 0132: the current KPVED names in the reader's language, once per request, when the search or the KPVED-name
    -- sort needs them for every row (the KPVED reference, a few hundred entries).
    IF q IS NOT NULL OR ord='kpvedName' THEN
      SELECT coalesce(jsonb_object_agg(t.dictionary_entry_id::text,t.name),'{}'::jsonb) INTO live_kpved
        FROM public.dictionary d JOIN public.dictionary_entry e ON e.dictionary_id=d.id
        JOIN public.dictionary_entry_translation t ON t.dictionary_entry_id=e.id AND t.language::text=p_locale
          AND t.name ~ '[^[:space:]]'
        WHERE d.code='kpved';
    END IF;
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
      -- 0132: the TN VED names in the reader's language (0114: Russian only).
      SELECT lower(e.code) AS code,t.name FROM public.dictionary_entry e JOIN public.dictionary_entry_translation t
        ON t.dictionary_entry_id=e.id AND t.language::text=p_locale AND t.name ~ '[^[:space:]]'
      WHERE q IS NOT NULL AND e.dictionary_id=tn_dictionary AND e.retired_at IS NULL
    ), named AS (
      SELECT r.line_id,r.row_number,r.total_quantity,r.source_group,r.kpved_code,r.tn_ved_code,r.description,r.fpal_code,
        -- 0132: the row's words with the shown KPVED name. The stored text (0114) is reused when the shown name is the
        -- frozen one; otherwise it is rebuilt from the same words with the shown name instead.
        CASE WHEN k.kpved_name IS NOT DISTINCT FROM r.kpved_name THEN r.search_text
          ELSE lower(concat_ws(' ',r.source_group,r.description,r.kpved_code,k.kpved_name,r.tn_ved_code,r.total_quantity::text)) END AS search_text,
        r.commodity_id,r.subcommodity_id,r.unit_id,g.print AS mapping_names,
        coalesce(live_names->>r.commodity_id::text,CASE p_locale WHEN 'kk' THEN r.commodity_kk WHEN 'ru' THEN r.commodity_ru ELSE r.commodity_en END) AS commodity,
        coalesce(live_names->>r.subcommodity_id::text,CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END) AS subcommodity,
        coalesce(live_names->>r.unit_id::text,CASE p_locale WHEN 'kk' THEN r.unit_kk WHEN 'ru' THEN r.unit_ru ELSE r.unit_en END) AS unit,
        k.kpved_name,
        tn.name AS tn_ved_name
      FROM public.forecast_edition_row r
      CROSS JOIN LATERAL (SELECT coalesce(live_kpved->>r.kpved_entry_id::text,r.kpved_name) AS kpved_name) k
      LEFT JOIN groupset g ON g.subcommodity_id=r.subcommodity_id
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
      'kpvedName',coalesce(kr.name,r.kpved_name),'tnVedCode',r.tn_ved_code,
      'tnVedName',(SELECT t.name FROM public.dictionary_entry e JOIN public.dictionary_entry_translation t
          ON t.dictionary_entry_id=e.id AND t.language::text=p_locale AND t.name ~ '[^[:space:]]'
        WHERE e.dictionary_id=tn_dictionary AND lower(e.code)=lower(r.tn_ved_code) AND e.retired_at IS NULL LIMIT 1),
      'commodity',jsonb_build_object('id',r.commodity_id,'name',coalesce(lc.name,CASE p_locale WHEN 'kk' THEN r.commodity_kk WHEN 'ru' THEN r.commodity_ru ELSE r.commodity_en END)),
      'subcommodity',jsonb_build_object('id',r.subcommodity_id,'name',coalesce(ls.name,CASE p_locale WHEN 'kk' THEN r.subcommodity_kk WHEN 'ru' THEN r.subcommodity_ru ELSE r.subcommodity_en END)),
      'description',r.description,'unit',jsonb_build_object('id',r.unit_id,'name',coalesce(lu.name,CASE p_locale WHEN 'kk' THEN r.unit_kk WHEN 'ru' THEN r.unit_ru ELSE r.unit_en END)),
      'totalQuantity',r.total_quantity::text,
      'hasApprovedManufacturerClassification',coalesce(jsonb_array_length(g.list),0)>0,'sourceGroup',r.source_group,'groups',coalesce(g.list,'[]'::jsonb))
      || CASE WHEN staff THEN jsonb_build_object('fpalCode',r.fpal_code) ELSE '{}'::jsonb END ORDER BY u.k)
      FROM unnest(coalesce(ids,'{}'::uuid[])) WITH ORDINALITY u(id,k)
      JOIN public.forecast_edition_row r ON r.version_id=edition AND r.line_id=u.id
      LEFT JOIN groupset g ON g.subcommodity_id=r.subcommodity_id
      -- 0132: the KPVED name in the reader's language (kk, ru, en), not only in Russian; then the frozen name.
      LEFT JOIN public.dictionary_entry_translation kr ON kr.dictionary_entry_id=r.kpved_entry_id AND kr.language::text=p_locale
        AND kr.name ~ '[^[:space:]]'
      -- P1-№3: the page's own entries, by key: the current translation, then the frozen name.
      LEFT JOIN public.dictionary_entry_translation lc ON lc.dictionary_entry_id=r.commodity_id AND lc.language::text=p_locale AND lc.name ~ '[^[:space:]]'
      LEFT JOIN public.dictionary_entry_translation ls ON ls.dictionary_entry_id=r.subcommodity_id AND ls.language::text=p_locale AND ls.name ~ '[^[:space:]]'
      LEFT JOIN public.dictionary_entry_translation lu ON lu.dictionary_entry_id=r.unit_id AND lu.language::text=p_locale AND lu.name ~ '[^[:space:]]'),'[]'::jsonb)) INTO result;
  RETURN result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_read_catalog(text,uuid,uuid,text,text,uuid,uuid,uuid,uuid,uuid,text,text,integer,uuid,text,uuid,uuid),
  public.forecast_workspace_read(text,uuid,uuid,text,jsonb) FROM PUBLIC;
