-- ADM-12–14: rediscover prepared drafts and preserved published editions.
CREATE FUNCTION public.forecast_admin_versions(p_actor uuid,p_org uuid,p_before uuid,p_size integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE payload jsonb;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_size IS NULL OR p_size NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid Forecast version page' USING ERRCODE='PFP04';
  END IF;
  WITH boundary AS (
    SELECT v.id,v.imported_at FROM public.forecast_version v JOIN public.forecast_intake_source s ON s.version_id=v.id
    WHERE v.id=p_before AND s.preparation_approval_id IS NOT NULL
  ), page AS (
    SELECT v.id,v.horizon_end_year,v.imported_at,v.published_at,v.is_current,s.source_rows
    FROM public.forecast_version v JOIN public.forecast_intake_source s ON s.version_id=v.id
    WHERE s.preparation_approval_id IS NOT NULL AND (p_before IS NULL OR EXISTS (
      SELECT 1 FROM boundary b WHERE (v.imported_at,v.id)<(b.imported_at,b.id)))
    ORDER BY v.imported_at DESC,v.id DESC LIMIT p_size+1
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',p.id,'horizonEndYear',p.horizon_end_year,'sourceRows',p.source_rows,'importedAt',p.imported_at,
    'publishedAt',p.published_at,'state',CASE WHEN p.is_current THEN 'current'
      WHEN p.published_at IS NOT NULL THEN 'superseded' ELSE 'draft' END
  ) ORDER BY p.imported_at DESC,p.id DESC),'[]'::jsonb) INTO payload FROM page p;
  RETURN jsonb_build_object('rows',CASE WHEN jsonb_array_length(payload)>p_size THEN payload-p_size ELSE payload END,
    'nextBefore',CASE WHEN jsonb_array_length(payload)>p_size THEN payload->(p_size-1)->>'id' ELSE NULL END);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_admin_version_detail(p_actor uuid,p_org uuid,p_version uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE version public.forecast_version%ROWTYPE; edition public.forecast_publication%ROWTYPE; current_id uuid;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  SELECT v.* INTO version FROM public.forecast_version v JOIN public.forecast_intake_source s ON s.version_id=v.id
    WHERE v.id=p_version AND s.preparation_approval_id IS NOT NULL FOR NO KEY UPDATE OF v;
  IF NOT FOUND THEN RAISE EXCEPTION 'Prepared Forecast version not found' USING ERRCODE='PFP08'; END IF;
  IF version.published_at IS NULL THEN
    RETURN public.forecast_preview_edition(p_actor,p_org,p_version)
      || jsonb_build_object('state','draft','publishedAt',NULL);
  END IF;
  SELECT p.* INTO STRICT edition FROM public.forecast_publication p
    WHERE p.version_id=version.id AND p.published_at=version.published_at AND p.actor_id=version.published_by;
  SELECT v.id INTO current_id FROM public.forecast_version v WHERE v.is_current;
  RETURN edition.scope || jsonb_build_object('scopeSha256',edition.scope_sha256,
    'expectedCurrentVersionId',current_id,'classificationLabels',edition.classification_labels,
    'state',CASE WHEN version.is_current THEN 'current' ELSE 'superseded' END,'publishedAt',version.published_at);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_admin_correction_evidence(p_actor uuid,p_org uuid,p_version uuid,p_row integer,p_selection jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE approval public.forecast_preparation_approval%ROWTYPE; defaults jsonb; selected jsonb; retained jsonb;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_row IS NULL OR p_row NOT BETWEEN 2 AND 1048576 OR (p_selection IS NOT NULL AND
    (jsonb_typeof(p_selection)<>'array' OR pg_column_size(p_selection)>140000)) THEN
    RAISE EXCEPTION 'Invalid Forecast correction row' USING ERRCODE='PFP04';
  END IF;
  IF jsonb_array_length(p_selection)>4 THEN
    RAISE EXCEPTION 'Invalid Forecast correction selection' USING ERRCODE='PFP04';
  END IF;
  PERFORM public.forecast_require_draft(p_version);
  approval=public.forecast_edition_preparation(p_version);
  IF NOT EXISTS (SELECT 1 FROM public.forecast_import_issue i WHERE i.forecast_version_id=p_version
       AND i.row_number=p_row AND i.resolved_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.forecast_row_resolution r WHERE r.version_id=p_version AND r.row_number=p_row)
  THEN RAISE EXCEPTION 'Forecast issue row is unavailable or already decided' USING ERRCODE='PFP03'; END IF;

  SELECT i.source_values->i.field->'correctionDefaults'->'values' INTO defaults
  FROM public.forecast_import_issue i WHERE i.forecast_version_id=p_version AND i.row_number=p_row
    AND i.source_values->i.field->'correctionDefaults'->'version'='1'::jsonb
  ORDER BY i.field,i.problem,i.id LIMIT 1;
  PERFORM pg_advisory_xact_lock_shared(2146711107,3);
  SELECT coalesce(jsonb_agg(c || jsonb_build_object('approvedSource',CASE WHEN c->>'dictionary'='kpved'
    THEN defaults->>'kpvedCode' ELSE NULL END) ORDER BY c->>'dictionary'),'[]'::jsonb) INTO selected
  FROM jsonb_array_elements(approval.classification_labels) c
  JOIN public.dictionary_entry d ON d.id=(c->>'id')::uuid AND d.retired_at IS NULL
  WHERE (c->>'dictionary',c->>'id') IN (
    ('forecast_commodity',defaults->>'commodityId'),('forecast_subcommodity',defaults->>'subcommodityId'),
    ('unit',defaults->>'unitId'),('kpved',defaults->>'kpvedEntryId'))
    AND (c->>'dictionary'<>'forecast_subcommodity' OR (
      c->>'parent'=defaults->>'commodityId' AND d.parent_entry_id::text=defaults->>'commodityId' AND EXISTS (
        SELECT 1 FROM public.dictionary_entry parent WHERE parent.id=d.parent_entry_id AND parent.retired_at IS NULL)));
  SELECT coalesce(jsonb_agg(DISTINCT s.dictionary ORDER BY s.dictionary),'[]'::jsonb) INTO retained
  FROM jsonb_to_recordset(coalesce(p_selection,'[]'::jsonb)) s(id uuid,dictionary text,parent uuid,"approvedSource" text)
  JOIN jsonb_array_elements(approval.classification_labels) c ON (c->>'id')::uuid=s.id AND c->>'dictionary'=s.dictionary
    AND (c->>'parent')::uuid IS NOT DISTINCT FROM s.parent
  JOIN public.dictionary_entry d ON d.id=s.id AND d.retired_at IS NULL
  WHERE (s.dictionary<>'forecast_subcommodity' OR (d.parent_entry_id=s.parent AND EXISTS (
      SELECT 1 FROM public.dictionary_entry parent WHERE parent.id=s.parent AND parent.retired_at IS NULL)))
    AND CASE WHEN s.dictionary='kpved' THEN EXISTS (
      SELECT 1 FROM jsonb_array_elements(approval.approved_aliases->'kpved') x
      WHERE x->>'dictionaryEntryId'=s.id::text AND x->>'source'=s."approvedSource")
    ELSE s."approvedSource" IS NULL END;
  RETURN jsonb_build_object('defaults',defaults,'selected',selected,'retained',retained);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_admin_correction_options(p_actor uuid,p_org uuid,p_version uuid,p_kind text,p_parent uuid,p_query text,p_after text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE approval public.forecast_preparation_approval%ROWTYPE; payload jsonb; after_found boolean; page_end text;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF NOT coalesce(p_kind IN ('forecast_commodity','forecast_subcommodity','unit','kpved'),false)
    OR (p_kind='forecast_subcommodity') IS DISTINCT FROM (p_parent IS NOT NULL)
    OR p_query IS NULL OR length(p_query)>120 OR (p_after IS NOT NULL AND p_after !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'Invalid Forecast correction options' USING ERRCODE='PFP04';
  END IF;
  PERFORM public.forecast_require_draft(p_version);
  approval=public.forecast_edition_preparation(p_version);
  PERFORM pg_advisory_xact_lock_shared(2146711107,3);
  WITH frozen AS (
    SELECT c,(c->>'id')::uuid AS entry_id,c->>'code' AS code
    FROM jsonb_array_elements(approval.classification_labels) c
    WHERE c->>'dictionary'=p_kind AND (p_parent IS NULL OR c->>'parent'=p_parent::text)
  ), aliases AS (
    SELECT f.c,f.entry_id,f.code,NULL::text AS approved_source FROM frozen f WHERE p_kind<>'kpved'
    UNION ALL
    SELECT f.c,f.entry_id,f.code,x->>'source' AS approved_source
    FROM frozen f JOIN jsonb_array_elements(approval.approved_aliases->'kpved') x
      ON x->>'dictionaryEntryId'=f.entry_id::text WHERE p_kind='kpved'
  ), candidates AS MATERIALIZED (
    SELECT c.*,coalesce(c.approved_source,'') AS tie FROM aliases c
    JOIN public.dictionary_entry d ON d.id=c.entry_id AND d.retired_at IS NULL
    WHERE (p_parent IS NULL OR (d.parent_entry_id=p_parent AND EXISTS
      (SELECT 1 FROM public.dictionary_entry parent WHERE parent.id=p_parent AND parent.retired_at IS NULL)))
      AND (p_query='' OR strpos(lower(c.code),lower(p_query))>0 OR strpos(lower(c.approved_source),lower(p_query))>0
        OR EXISTS (SELECT 1 FROM jsonb_each_text(c.c->'names') n WHERE strpos(lower(n.value),lower(p_query))>0))
  ), boundary AS MATERIALIZED (
    SELECT c.code,c.entry_id,c.tie FROM candidates c WHERE p_after IS NOT NULL AND
      encode(sha256(convert_to(jsonb_build_array(p_version,p_kind,p_parent,p_query,c.entry_id,c.tie)::text,'UTF8')),'hex')=p_after
  ), page AS (
    SELECT c.* FROM candidates c WHERE p_after IS NULL OR EXISTS (
      SELECT 1 FROM boundary b WHERE (c.code COLLATE "C",c.entry_id,c.tie COLLATE "C")>
        (b.code COLLATE "C",b.entry_id,b.tie COLLATE "C"))
    ORDER BY c.code COLLATE "C",c.entry_id,c.tie COLLATE "C" LIMIT 26
  )
  SELECT coalesce(jsonb_agg(p.c || jsonb_build_object('approvedSource',p.approved_source)
    ORDER BY p.code COLLATE "C",p.entry_id,p.tie COLLATE "C"),'[]'::jsonb),
    (array_agg(encode(sha256(convert_to(jsonb_build_array(p_version,p_kind,p_parent,p_query,p.entry_id,p.tie)::text,'UTF8')),'hex')
      ORDER BY p.code COLLATE "C",p.entry_id,p.tie COLLATE "C"))[25],
    p_after IS NULL OR EXISTS(SELECT 1 FROM boundary) INTO payload,page_end,after_found FROM page p;
  IF NOT after_found THEN RAISE EXCEPTION 'Forecast correction options changed' USING ERRCODE='PFP09'; END IF;
  RETURN jsonb_build_object('items',CASE WHEN jsonb_array_length(payload)>25 THEN payload-25 ELSE payload END,
    'nextAfter',CASE WHEN jsonb_array_length(payload)>25 THEN page_end ELSE NULL END);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.forecast_admin_decide_correction(p_actor uuid,p_org uuid,p_version uuid,p_row integer,
  p_operation uuid,p_reason text,p_statement text,p_line jsonb,p_confirm_clear boolean,p_ip inet)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  -- The saved source evidence is immutable, including after a successful decision or publication.
  IF p_confirm_clear IS DISTINCT FROM true AND p_line->>'kpvedCode' IS NULL AND EXISTS (
    SELECT 1 FROM public.forecast_import_issue i WHERE i.forecast_version_id=p_version AND i.row_number=p_row
      AND i.source_values->i.field->'correctionDefaults'->'version'='1'::jsonb
      AND nullif(i.source_values->i.field->'correctionDefaults'->'values'->>'kpvedCode','') IS NOT NULL)
  THEN RAISE EXCEPTION 'Removing the original Forecast KPVED requires confirmation' USING ERRCODE='PFP10'; END IF;
  RETURN public.forecast_decide_row(p_actor,p_org,p_version,p_row,p_operation,'correct',p_reason,p_statement,p_line,p_ip);
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.forecast_admin_versions(uuid,uuid,uuid,integer),
  public.forecast_admin_version_detail(uuid,uuid,uuid),public.forecast_admin_correction_evidence(uuid,uuid,uuid,integer,jsonb),
  public.forecast_admin_correction_options(uuid,uuid,uuid,text,uuid,text,text),
  public.forecast_admin_decide_correction(uuid,uuid,uuid,integer,uuid,text,text,jsonb,boolean,inet) FROM PUBLIC;
