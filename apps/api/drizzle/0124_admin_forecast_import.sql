-- P1-10 (wave 2 дизайнера, решение владельца 05.12.2026), ADM-12…15, SME-06. NFR-06: только расширение.
-- Прогноз спроса импортирует и публикует Администратор IMBC (forecast.manage) и, как прежде, Специалист IMBC
-- (forecast.publish). Новых действий политики нет. STR/KTRE по матрице ролей публикует только SME: их писатели
-- переходят на проверку forecast_assert_sme_publisher напрямую. Прежняя версия API пускает к записи прогноза
-- только SME, поэтому она остаётся совместимой с этой схемой. Номер миграции может смениться при слиянии веток.
CREATE FUNCTION public.forecast_assert_edition_writer(p_actor uuid,p_org uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor_role public.role;
BEGIN
  SELECT a.role INTO actor_role FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
  WHERE a.id=p_actor AND a.organization_id=p_org AND a.state='active' AND a.role IN ('expert','administrator') AND o.type='imbc'
  FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Forecast staging not allowed' USING ERRCODE='42501'; END IF;
  IF actor_role='expert' THEN PERFORM public.forecast_assert_sme_publisher(p_actor,p_org); RETURN; END IF;
  LOCK TABLE public.policy_rule IN SHARE MODE;
  IF NOT EXISTS(SELECT 1 FROM public.policy_rule WHERE role='administrator' AND data_class='f_forecast'
      AND action='forecast.manage' AND condition='none' AND effect='allow')
    OR EXISTS(SELECT 1 FROM public.policy_rule WHERE role='administrator' AND data_class='f_forecast'
      AND action='forecast.manage' AND (effect='deny' OR condition<>'none'))
  THEN RAISE EXCEPTION 'Forecast staging not allowed' USING ERRCODE='42501'; END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_assert_edition_writer(uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
-- STR/KTRE (SME-06, матрица ролей): по-прежнему только SME.
CREATE OR REPLACE FUNCTION public.technical_requirements_admin_read(p_actor uuid,p_org uuid,p_product uuid,p_after uuid,p_limit int)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE product public.technical_requirements_product%ROWTYPE; items jsonb; next_id uuid;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_assert_sme_publisher(p_actor,p_org);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid technical requirements page' USING ERRCODE='PTR03';
  END IF;
  IF p_product IS NULL THEN
    WITH page AS MATERIALIZED (
      SELECT p AS row_value,p.id FROM public.technical_requirements_product p
        WHERE p.organization_id=p_org AND (p_after IS NULL OR p.id>p_after) ORDER BY p.id LIMIT p_limit+1
    ), displayed AS (SELECT * FROM page ORDER BY id LIMIT p_limit)
    SELECT coalesce(jsonb_agg(public.technical_requirements_product_view(row_value) ORDER BY id),'[]'::jsonb),
      CASE WHEN (SELECT count(*) FROM page)>p_limit THEN (array_agg(id ORDER BY id DESC))[1] END
      INTO items,next_id FROM displayed;
    RETURN jsonb_build_object('mode','products','items',items,'nextAfter',next_id);
  END IF;
  -- A product lock keeps the current file list and requested history page in one consistent revision.
  SELECT p.* INTO product FROM public.technical_requirements_product p
    WHERE p.id=p_product AND p.organization_id=p_org FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Technical requirements product unavailable' USING ERRCODE='PTR01'; END IF;
  WITH page AS MATERIALIZED (
    SELECT f AS row_value,f.id FROM public.technical_requirements_file f
      WHERE f.technical_requirements_product_id=p_product AND f.organization_id=p_org
        AND (p_after IS NULL OR f.id<p_after) ORDER BY f.id DESC LIMIT p_limit+1
  ), displayed AS (SELECT * FROM page ORDER BY id DESC LIMIT p_limit)
  SELECT coalesce(jsonb_agg(public.technical_requirements_file_view(row_value) ORDER BY id DESC),'[]'::jsonb),
    CASE WHEN (SELECT count(*) FROM page)>p_limit THEN (array_agg(id ORDER BY id))[1] END
    INTO items,next_id FROM displayed;
  RETURN jsonb_build_object('mode','product','product',public.technical_requirements_product_view(product),'history',items,'nextAfter',next_id);
END $$;
--> statement-breakpoint
-- STR/KTRE (SME-06, матрица ролей): по-прежнему только SME.
CREATE OR REPLACE FUNCTION public.technical_requirements_admin_product(p_actor uuid,p_org uuid,p_product uuid,p_change text,
  p_group uuid,p_label text,p_expected_label text,p_expected_str uuid,p_expected_ktre uuid,p_ip inet) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE product public.technical_requirements_product%ROWTYPE; prior jsonb; event text; changed_at timestamptz;
  current_str uuid; current_ktre uuid;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_assert_sme_publisher(p_actor,p_org);
  IF NOT coalesce(p_change IN ('create','rename','retire'),false)
    OR ((p_change='create') IS DISTINCT FROM (p_product IS NULL AND p_group IS NOT NULL AND p_expected_label IS NULL))
    OR (p_change<>'create' AND (p_product IS NULL OR p_group IS NOT NULL OR p_expected_label IS NULL))
    OR ((p_change='retire') IS DISTINCT FROM (p_label IS NULL))
    OR (p_change<>'retire' AND (p_expected_str IS NOT NULL OR p_expected_ktre IS NOT NULL))
    OR (p_label IS NOT NULL AND (char_length(p_label) NOT BETWEEN 1 AND 240
      OR p_label<>btrim(p_label) OR p_label ~ '[[:cntrl:]]'))
  THEN RAISE EXCEPTION 'Invalid technical requirements product change' USING ERRCODE='PTR03'; END IF;
  IF p_change='create' THEN
    INSERT INTO public.technical_requirements_product(organization_id,commodity_group_id,product_label)
      VALUES(p_org,p_group,p_label) RETURNING * INTO product;
    event='technical_requirements.product_created';
  ELSE
    SELECT p.* INTO product FROM public.technical_requirements_product p
      WHERE p.id=p_product AND p.organization_id=p_org FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Technical requirements product unavailable' USING ERRCODE='PTR01'; END IF;
    IF product.retired_at IS NOT NULL OR product.product_label IS DISTINCT FROM p_expected_label
    THEN RAISE EXCEPTION 'Technical requirements product changed' USING ERRCODE='PTR02'; END IF;
    prior=public.technical_requirements_product_view(product);
    IF p_change='rename' THEN
      IF product.product_label=p_label THEN RETURN prior; END IF;
      UPDATE public.technical_requirements_product SET product_label=p_label WHERE id=p_product RETURNING * INTO product;
      event='technical_requirements.product_renamed';
    ELSE
      -- File writers take the same product lock. The reviewed slots must still match before either is closed.
      SELECT
        (SELECT f.id FROM public.technical_requirements_file f WHERE f.technical_requirements_product_id=p_product
          AND f.organization_id=p_org AND f.kind='str' AND f.removed_at IS NULL),
        (SELECT f.id FROM public.technical_requirements_file f WHERE f.technical_requirements_product_id=p_product
          AND f.organization_id=p_org AND f.kind='ktre' AND f.removed_at IS NULL)
        INTO current_str,current_ktre;
      IF current_str IS DISTINCT FROM p_expected_str OR current_ktre IS DISTINCT FROM p_expected_ktre THEN
        RAISE EXCEPTION 'Current technical requirements files changed' USING ERRCODE='PTR02';
      END IF;
      changed_at=clock_timestamp();
      UPDATE public.technical_requirements_file SET removed_at=changed_at
        WHERE technical_requirements_product_id=p_product AND organization_id=p_org AND removed_at IS NULL;
      UPDATE public.technical_requirements_product SET retired_at=changed_at WHERE id=p_product RETURNING * INTO product;
      event='technical_requirements.product_retired';
    END IF;
  END IF;
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
    VALUES(p_actor,p_org,event,'technical_requirements_product',product.id::text,
      jsonb_build_object('before',prior,'after',public.technical_requirements_product_view(product)),p_ip);
  RETURN public.technical_requirements_product_view(product);
END $$;
--> statement-breakpoint
-- STR/KTRE (SME-06, матрица ролей): по-прежнему только SME.
CREATE OR REPLACE FUNCTION public.technical_requirements_admin_upload_target(p_actor uuid,p_org uuid,p_product uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_assert_sme_publisher(p_actor,p_org);
  PERFORM 1 FROM public.technical_requirements_product p WHERE p.id=p_product AND p.organization_id=p_org AND p.retired_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active technical requirements product unavailable' USING ERRCODE='PTR01'; END IF;
  RETURN true;
END $$;
--> statement-breakpoint
-- STR/KTRE (SME-06, матрица ролей): по-прежнему только SME.
CREATE OR REPLACE FUNCTION public.technical_requirements_admin_file(p_actor uuid,p_org uuid,p_product uuid,
  p_kind public.technical_requirements_kind,p_expected uuid,p_object uuid,p_version uuid,p_statement text,p_ip inet)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE was public.technical_requirements_file%ROWTYPE; replacement public.technical_requirements_file%ROWTYPE;
  event text; changed_at timestamptz;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_assert_sme_publisher(p_actor,p_org);
  IF p_kind IS NULL OR (p_object IS NULL) IS DISTINCT FROM (p_version IS NULL)
    OR (p_object IS NOT NULL AND p_statement IS DISTINCT FROM 'imbc_technical_requirements_prepared_pdf_v1')
    OR (p_object IS NULL AND (p_expected IS NULL OR p_statement IS NOT NULL))
  THEN RAISE EXCEPTION 'Invalid technical requirements file change' USING ERRCODE='PTR03'; END IF;
  PERFORM 1 FROM public.technical_requirements_product p WHERE p.id=p_product AND p.organization_id=p_org AND p.retired_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active technical requirements product unavailable' USING ERRCODE='PTR01'; END IF;
  SELECT f.* INTO was FROM public.technical_requirements_file f WHERE f.technical_requirements_product_id=p_product
    AND f.organization_id=p_org AND f.kind=p_kind AND f.removed_at IS NULL;
  IF was.id IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'Current technical requirements file changed' USING ERRCODE='PTR02';
  END IF;
  changed_at=clock_timestamp();
  IF was.id IS NOT NULL THEN
    UPDATE public.technical_requirements_file SET removed_at=changed_at WHERE id=was.id;
  END IF;
  IF p_object IS NOT NULL THEN
    INSERT INTO public.technical_requirements_file(technical_requirements_product_id,organization_id,kind,file_object_id,
      file_version_id,uploaded_by,uploaded_at) VALUES(p_product,p_org,p_kind,p_object,p_version,p_actor,changed_at)
      RETURNING * INTO replacement;
  END IF;
  event=CASE WHEN p_object IS NULL THEN 'technical_requirements.file_removed'
    WHEN was.id IS NULL THEN 'technical_requirements.file_added' ELSE 'technical_requirements.file_replaced' END;
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
    VALUES(p_actor,p_org,event,'technical_requirements_product',p_product::text,jsonb_build_object(
      'kind',p_kind,'beforeFileId',was.id,'beforeVersionId',was.file_version_id,
      'afterFileId',replacement.id,'afterVersionId',replacement.file_version_id,'statement',p_statement),p_ip);
  RETURN jsonb_build_object('productId',p_product,'kind',p_kind,
    'file',CASE WHEN replacement.id IS NULL THEN NULL ELSE public.technical_requirements_file_view(replacement) END);
END $$;
--> statement-breakpoint
-- Та же сигнатура у всех писателей прогноза SECURITY DEFINER: теперь — SME или Администратор IMBC.
CREATE OR REPLACE FUNCTION public.forecast_intake_assert_admin(p_actor uuid,p_org uuid) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.forecast_assert_edition_writer(p_actor,p_org)
$$;
--> statement-breakpoint
-- Журнал подготовки записывает фактическое право автора: forecast.manage Администратора или forecast.publish SME.
CREATE OR REPLACE FUNCTION public.forecast_preparation_approve(p_actor uuid,p_org uuid,p_sha text,p_size integer,p_horizon integer,
 p_aliases jsonb,p_expected_ref text,p_statement text,p_ip inet)
RETURNS TABLE(approval_id uuid,source_sha256 text,horizon_end_year integer,reference_sha256 text,approved_by uuid,
 approved_at timestamptz,replayed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE original public.forecast_preparation_approval%ROWTYPE; actor_role public.role; new_id uuid; audit_id uuid; ref text; at_time timestamptz; labels jsonb; codes jsonb;
BEGIN
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  SELECT a.role INTO STRICT actor_role FROM public.user_accounts a WHERE a.id=p_actor;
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
      jsonb_build_object('role',actor_role::text,'action',
        CASE WHEN actor_role='administrator' THEN 'forecast.manage' ELSE 'forecast.publish' END,'dataClass','f_forecast')),p_ip) RETURNING id,at INTO audit_id,at_time;
  INSERT INTO public.forecast_preparation_approval(id,source_sha256,source_bytes,horizon_end_year,approved_aliases,
    approved_tn_ved_codes,classification_labels,reference_sha256,statement,approved_by,organization_id,approved_at,audit_entry_id)
  VALUES(new_id,p_sha,p_size,p_horizon,p_aliases,codes,labels,ref,p_statement,p_actor,p_org,at_time,audit_id);
  RETURN QUERY SELECT new_id,p_sha,p_horizon,ref,p_actor,at_time,false;
END $$;
