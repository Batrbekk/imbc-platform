-- FC-08; v1.4 access matrix. Published STR/KTRE only; no publisher or generic file privileges.
-- These invoker-rights projection helpers run inside the explicit role-bound entry points below.
CREATE FUNCTION public.technical_requirements_list_projection(p_scope_context jsonb,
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
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',f.id,'kind',f.kind) ORDER BY f.kind)
         FROM public.technical_requirements_live_pdf(p.id,p.organization_id) f),'[]'::jsonb) AS files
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
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_published_pdf_binding(p_identity jsonb,p_product uuid,p_file uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE owner_id uuid; pin record;
BEGIN
  SELECT p.organization_id INTO owner_id FROM public.technical_requirements_product p
    JOIN public.organizations o ON o.id=p.organization_id AND o.type='imbc'
    JOIN public.dictionary_entry g ON g.id=p.commodity_group_id AND g.retired_at IS NULL
    JOIN public.dictionary d ON d.id=g.dictionary_id AND d.code='commodity_group'
    WHERE p.id=p_product AND p.retired_at IS NULL FOR SHARE OF p,o,g,d;
  IF NOT FOUND THEN RETURN jsonb_build_object('status','document_unavailable'); END IF;
  SELECT f.* INTO pin FROM public.technical_requirements_live_pdf(p_product,owner_id) f WHERE f.id=p_file;
  IF NOT FOUND THEN RETURN jsonb_build_object('status','document_unavailable'); END IF;
  RETURN jsonb_build_object('status','ok','binding',p_identity || jsonb_build_object('productId',p_product,'ownerId',owner_id,
    'documentId',pin.id,'kind',pin.kind,'fileObjectId',pin.object_id,'fileVersionId',pin.version_id,
    'byteSize',pin.byte_size,'checksum',pin.checksum));
END $$;
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_staff_scope(p_actor uuid,p_org uuid,p_expected_actor uuid,
  p_expected_org uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actual_role public.role;
BEGIN
  PERFORM public.forecast_require_read_committed();
  SELECT a.role INTO actual_role FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
    WHERE a.id=p_actor AND a.organization_id=p_org AND a.state='active'
      AND a.role IN ('expert','administrator','director') AND o.type='imbc' FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'IMBC technical requirements access denied' USING ERRCODE='42501'; END IF;
  IF p_expected_actor IS DISTINCT FROM p_actor OR p_expected_org IS DISTINCT FROM p_org
    THEN RAISE EXCEPTION 'Technical requirements account changed' USING ERRCODE='PTR06'; END IF;
  LOCK TABLE public.policy_rule IN SHARE MODE;
  IF NOT EXISTS(SELECT 1 FROM public.policy_rule WHERE role=actual_role AND data_class='f_forecast'
        AND action='forecast.read' AND condition='none' AND effect='allow')
    OR EXISTS(SELECT 1 FROM public.policy_rule WHERE role=actual_role AND data_class='f_forecast'
        AND action='forecast.read' AND (effect='deny' OR condition<>'none'))
  THEN RAISE EXCEPTION 'IMBC technical requirements access denied' USING ERRCODE='42501'; END IF;
  RETURN actual_role::text;
END $$;
--> statement-breakpoint
-- Replace only the bodies of the installed entry points. Keep the exact v1 digest context and pin keys.
CREATE OR REPLACE FUNCTION public.technical_requirements_manufacturer_list(p_actor uuid,p_org uuid,p_expected_actor uuid,
  p_expected_org uuid,p_language text,p_group uuid,p_size int,p_after uuid,p_context text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb;
BEGIN
  gate=public.technical_requirements_manufacturer_scope(p_actor,p_org,p_expected_actor,p_expected_org);
  IF gate->>'status' IS DISTINCT FROM 'ok' THEN RETURN gate; END IF;
  RETURN public.technical_requirements_list_projection(
    jsonb_build_array('technical-requirements-list-v1',p_actor,p_org,gate->>'profileId',gate->>'ndaId'),
    p_language,p_group,p_size,p_after,p_context);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.technical_requirements_manufacturer_render_binding(p_actor uuid,p_org uuid,p_expected_actor uuid,
  p_expected_org uuid,p_product uuid,p_file uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE gate jsonb;
BEGIN
  gate=public.technical_requirements_manufacturer_scope(p_actor,p_org,p_expected_actor,p_expected_org);
  IF gate->>'status' IS DISTINCT FROM 'ok' THEN RETURN gate; END IF;
  RETURN public.technical_requirements_published_pdf_binding(
    jsonb_build_object('accountId',p_actor,'organizationId',p_org,'profileId',gate->>'profileId','ndaVersionId',gate->>'ndaId'),
    p_product,p_file);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_staff_list(p_actor uuid,p_org uuid,p_expected_actor uuid,
  p_expected_org uuid,p_language text,p_group uuid,p_size int,p_after uuid,p_context text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE staff_role text;
BEGIN
  staff_role=public.technical_requirements_staff_scope(p_actor,p_org,p_expected_actor,p_expected_org);
  RETURN public.technical_requirements_list_projection(
    jsonb_build_array('technical-requirements-staff-list-v1',p_actor,p_org,staff_role),
    p_language,p_group,p_size,p_after,p_context);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_staff_render_binding(p_actor uuid,p_org uuid,p_expected_actor uuid,
  p_expected_org uuid,p_product uuid,p_file uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE staff_role text;
BEGIN
  staff_role=public.technical_requirements_staff_scope(p_actor,p_org,p_expected_actor,p_expected_org);
  RETURN public.technical_requirements_published_pdf_binding(
    jsonb_build_object('accountId',p_actor,'organizationId',p_org,'staffRole',staff_role),p_product,p_file);
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.technical_requirements_staff_scope(uuid,uuid,uuid,uuid),
  public.technical_requirements_list_projection(jsonb,text,uuid,int,uuid,text),
  public.technical_requirements_published_pdf_binding(jsonb,uuid,uuid),
  public.technical_requirements_staff_list(uuid,uuid,uuid,uuid,text,uuid,int,uuid,text),
  public.technical_requirements_staff_render_binding(uuid,uuid,uuid,uuid,uuid,uuid) FROM PUBLIC;
