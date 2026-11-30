-- SME-06 / ADM-12…15. Change future publication authority without rewriting approved editions, PDF bindings, audit history or NDA policy.
CREATE FUNCTION public.forecast_assert_sme_publisher(p_actor uuid,p_org uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
  WHERE a.id=p_actor AND a.organization_id=p_org AND a.state='active' AND a.role='expert' AND o.type='imbc'
  FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forecast staging not allowed' USING ERRCODE='42501'; END IF;
  LOCK TABLE public.policy_rule IN SHARE MODE;
  IF NOT EXISTS(SELECT 1 FROM public.policy_rule WHERE role='expert' AND data_class='f_forecast'
      AND action='forecast.publish' AND condition='none' AND effect='allow')
    OR EXISTS(SELECT 1 FROM public.policy_rule WHERE role='expert' AND data_class='f_forecast'
      AND action='forecast.publish' AND (effect='deny' OR condition<>'none'))
  THEN RAISE EXCEPTION 'Forecast staging not allowed' USING ERRCODE='42501'; END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_assert_sme_publisher(uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
-- Keep the signature used by every existing SECURITY DEFINER writer, including STR/KTRE.
CREATE OR REPLACE FUNCTION public.forecast_intake_assert_admin(p_actor uuid,p_org uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.forecast_assert_sme_publisher(p_actor,p_org)
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.forecast_preparation_approve(p_actor uuid,p_org uuid,p_sha text,p_size integer,p_horizon integer,
 p_aliases jsonb,p_expected_ref text,p_statement text,p_ip inet)
RETURNS TABLE(approval_id uuid,source_sha256 text,horizon_end_year integer,reference_sha256 text,approved_by uuid,
 approved_at timestamptz,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE original public.forecast_preparation_approval%ROWTYPE; new_id uuid; audit_id uuid; ref text; at_time timestamptz; labels jsonb; codes jsonb;
BEGIN
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 67108864
    OR p_horizon IS NULL OR p_horizon NOT BETWEEN 1000 AND 9999
    OR p_expected_ref IS NULL OR p_expected_ref !~ '^[0-9a-f]{64}$'
    OR p_statement IS DISTINCT FROM 'imbc_retained_forecast_prepared_v1'
  THEN RAISE EXCEPTION 'Explicit Forecast preparation statement required' USING ERRCODE='PFI07'; END IF;
  PERFORM public.forecast_require_read_committed();
  PERFORM pg_advisory_xact_lock(hashtextextended('forecast-prepare:'||p_actor::text||':'||p_org::text||':'||p_sha||':'||p_expected_ref||':'||p_horizon::text,0));
  SELECT a.* INTO original FROM public.forecast_preparation_approval a WHERE a.approved_by=p_actor AND a.organization_id=p_org
    AND a.source_sha256=p_sha AND a.source_bytes=p_size AND a.horizon_end_year=p_horizon AND a.reference_sha256=p_expected_ref;
  IF FOUND THEN
    IF original.approved_aliases IS DISTINCT FROM p_aliases
    THEN RAISE EXCEPTION 'Forecast prepared reference changed' USING ERRCODE='PFI03'; END IF;
    RETURN QUERY SELECT original.id,original.source_sha256,original.horizon_end_year,original.reference_sha256,
      original.approved_by,original.approved_at,true;
    RETURN;
  END IF;
  SELECT r.reference_sha256,r.classification_labels,r.tn_ved_codes INTO STRICT ref,labels,codes FROM public.forecast_preparation_reference(p_actor,p_org,p_sha,p_horizon,p_aliases) r;
  IF ref IS DISTINCT FROM p_expected_ref
  THEN RAISE EXCEPTION 'Forecast reviewed reference has changed' USING ERRCODE='PFI03'; END IF;
  new_id=gen_random_uuid();
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
  VALUES(p_actor,p_org,'forecast.preparation.approved','forecast_preparation_approval',new_id::text,
    jsonb_build_object('sourceSha256',p_sha,'sourceBytes',p_size,'horizonEndYear',p_horizon,
      'referenceSha256',ref,'statement',p_statement,'authority',
      jsonb_build_object('role','expert','action','forecast.publish','dataClass','f_forecast')),p_ip) RETURNING id,at INTO audit_id,at_time;
  INSERT INTO public.forecast_preparation_approval(id,source_sha256,source_bytes,horizon_end_year,approved_aliases,
    approved_tn_ved_codes,classification_labels,reference_sha256,statement,approved_by,organization_id,approved_at,audit_entry_id)
  VALUES(new_id,p_sha,p_size,p_horizon,p_aliases,codes,labels,ref,p_statement,p_actor,p_org,at_time,audit_id);
  RETURN QUERY SELECT new_id,p_sha,p_horizon,ref,p_actor,at_time,false;
END $$;
--> statement-breakpoint
-- SME-06: the publisher sees the verified PDF name and date, never a storage key.
CREATE OR REPLACE FUNCTION public.technical_requirements_list_projection(p_scope_context jsonb,
  p_language text,p_group uuid,p_size int,p_after uuid,p_context text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE context_sha text; found_anchor boolean; result jsonb;
BEGIN
  IF NOT coalesce(p_language IN ('kk','ru','en') AND p_size BETWEEN 1 AND 100,false)
    OR (p_after IS NULL) IS DISTINCT FROM (p_context IS NULL)
    OR (p_context IS NOT NULL AND p_context !~ '^[0-9a-f]{64}$')
  THEN RAISE EXCEPTION 'Invalid technical requirements page' USING ERRCODE='22023'; END IF;

  -- The page and its continuation share one committed catalog snapshot. Unavailable files drop out;
  -- the product can still be listed with no documents. No manufacturer product/crosswalk participates.
  WITH visible_groups AS MATERIALIZED (
    SELECT g.id,g.sort_order,coalesce(t.provided,t.kk,t.ru,t.en,g.code) AS label
    FROM public.dictionary_entry g JOIN public.dictionary d ON d.id=g.dictionary_id AND d.code='commodity_group'
    LEFT JOIN LATERAL (SELECT max(name) FILTER(WHERE language::text=p_language) AS provided,
        max(name) FILTER(WHERE language='kk') AS kk,max(name) FILTER(WHERE language='ru') AS ru,
        max(name) FILTER(WHERE language='en') AS en
      FROM public.dictionary_entry_translation WHERE dictionary_entry_id=g.id) t ON true
    WHERE g.retired_at IS NULL AND (p_group IS NULL OR g.id=p_group)
  ), products AS MATERIALIZED (
    SELECT g.id AS group_id,g.sort_order,g.label,p.id,p.product_label,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'kind',f.kind) ||
           CASE WHEN p_scope_context->>0='technical-requirements-staff-list-v1' AND p_scope_context->>3='expert'
                  AND p_scope_context->>2=p.organization_id::text
             THEN jsonb_build_object('publication',jsonb_build_object('filename',v.original_name,'uploadedAt',tf.uploaded_at))
             ELSE '{}'::jsonb END ORDER BY f.kind)
         FROM public.technical_requirements_live_pdf(p.id,p.organization_id) f
         JOIN public.technical_requirements_file tf ON tf.id=f.id
         JOIN public.file_version v ON v.id=tf.file_version_id),'[]'::jsonb) AS files
    FROM visible_groups g JOIN public.technical_requirements_product p ON p.commodity_group_id=g.id AND p.retired_at IS NULL
    JOIN public.organizations o ON o.id=p.organization_id AND o.type='imbc'
  ), context AS MATERIALIZED (
    SELECT encode(sha256(convert_to((p_scope_context || jsonb_build_array(p_language,p_group,p_size,coalesce((SELECT jsonb_agg(
        jsonb_build_array(x.group_id,x.sort_order,x.label,x.id,x.product_label,x.files)
        ORDER BY x.sort_order,x.group_id,x.id) FROM products x),'[]'::jsonb)))::text,'UTF8')),'hex') AS digest
  ), anchor AS MATERIALIZED (
    SELECT x.sort_order,x.group_id,x.id FROM products x WHERE x.id=p_after
  ), selected AS MATERIALIZED (
    SELECT x.* FROM products x CROSS JOIN context c LEFT JOIN anchor a ON true
    WHERE p_context IS NULL OR (p_context=c.digest AND (x.sort_order,x.group_id,x.id)>(a.sort_order,a.group_id,a.id))
    ORDER BY x.sort_order,x.group_id,x.id LIMIT p_size+1
  ), displayed AS MATERIALIZED (
    SELECT x.* FROM selected x ORDER BY x.sort_order,x.group_id,x.id LIMIT p_size
  ), grouped AS (
    SELECT x.group_id,x.sort_order,x.label,
      jsonb_agg(jsonb_build_object('id',x.id,'label',x.product_label,'files',x.files) ORDER BY x.id) AS products
    FROM displayed x GROUP BY x.group_id,x.sort_order,x.label
  )
  SELECT c.digest,EXISTS(SELECT 1 FROM anchor),jsonb_build_object('status','ok',
    'groups',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.group_id,'label',a.label,'products',a.products)
      ORDER BY a.sort_order,a.group_id) FROM grouped a),'[]'::jsonb),
    'next',CASE WHEN (SELECT count(*) FROM selected)>p_size THEN jsonb_build_object('version',1,'context',c.digest,
      'after',(SELECT x.id FROM displayed x ORDER BY x.sort_order DESC,x.group_id DESC,x.id DESC LIMIT 1)) END)
    INTO context_sha,found_anchor,result FROM context c;
  IF p_context IS NOT NULL AND (p_context IS DISTINCT FROM context_sha OR NOT found_anchor)
    THEN RAISE EXCEPTION 'Technical requirements page changed' USING ERRCODE='PTR05'; END IF;
  RETURN result;
END $$;
