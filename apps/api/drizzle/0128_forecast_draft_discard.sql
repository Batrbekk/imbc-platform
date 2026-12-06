-- A-22 (дизайнер, 06.12.2026): «Отменить импорт» снимает именно текущую подготовленную книгу. Строки книги, проверка и
-- журнал остаются как доказательство (forecast_version защищён от изменений), а отмена — отдельная запись: черновик
-- пропадает из «Подготовленных книг», карточка не открывается, правка, PDF и публикация отказывают (PFP01).
-- Expand only (NFR-06): новая таблица и функция; у прежних функций та же сигнатура и тот же тип результата. Прежняя версия
-- приложения не умеет отменять и работает как раньше. Номер миграции может смениться при слиянии веток пакета 2.
CREATE TABLE public.forecast_draft_discard (
  version_id uuid PRIMARY KEY REFERENCES public.forecast_version(id),
  discarded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  discarded_by uuid NOT NULL REFERENCES public.user_accounts(id)
);
--> statement-breakpoint
CREATE FUNCTION public.forecast_draft_discard_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'Forecast draft discard is immutable' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER forecast_draft_discard_immutable BEFORE UPDATE OR DELETE ON public.forecast_draft_discard
FOR EACH ROW EXECUTE FUNCTION public.forecast_draft_discard_immutable();
--> statement-breakpoint
CREATE TRIGGER forecast_draft_discard_no_truncate BEFORE TRUNCATE ON public.forecast_draft_discard
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_draft_discard_immutable();
--> statement-breakpoint
REVOKE ALL ON public.forecast_draft_discard FROM PUBLIC;
--> statement-breakpoint
-- Body of 0048; a discarded draft is no longer editable.
CREATE OR REPLACE FUNCTION public.forecast_require_draft(p_version uuid) RETURNS public.forecast_version
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v public.forecast_version%ROWTYPE;
BEGIN
  SELECT x.* INTO v FROM public.forecast_version x WHERE x.id=p_version FOR NO KEY UPDATE;
  IF NOT FOUND OR v.published_at IS NOT NULL
    OR EXISTS(SELECT 1 FROM public.forecast_draft_discard d WHERE d.version_id=p_version) THEN
    RAISE EXCEPTION 'Forecast draft is not editable' USING ERRCODE='PFP01';
  END IF;
  RETURN v;
END $$;
--> statement-breakpoint
-- Body of 0055; «Подготовленные книги» no longer list a discarded draft.
CREATE OR REPLACE FUNCTION public.forecast_admin_versions(p_actor uuid,p_org uuid,p_before uuid,p_size integer)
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
    WHERE s.preparation_approval_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.forecast_draft_discard d WHERE d.version_id=v.id)
      AND (p_before IS NULL OR EXISTS (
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
-- Body of 0090; a discarded draft is not found (PFP08 → 404), as after F5 in the list.
CREATE OR REPLACE FUNCTION public.portal_forecast_admin_desk(p_actor uuid,p_org uuid,v uuid,lang text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE result jsonb;BEGIN
 PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
 SELECT jsonb_build_object('versionId',b.id,'title',d.title,'notes',coalesce(d.notes,''),'revision',coalesce(d.revision,0),
 'state',CASE WHEN b.is_current THEN 'current' WHEN b.published_at IS NULL THEN 'draft' ELSE 'superseded' END,'items',public.portal_forecast_items(v,lang,true)) INTO result
 FROM public.forecast_version b JOIN public.forecast_intake_source s ON s.version_id=b.id AND s.preparation_approval_id IS NOT NULL LEFT JOIN public.portal_forecast_edition d ON d.version_id=b.id
 WHERE b.id=v AND NOT EXISTS(SELECT 1 FROM public.forecast_draft_discard x WHERE x.version_id=b.id);
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown forecast source version' USING ERRCODE='PFP08';END IF;RETURN result;
END $$;
--> statement-breakpoint
-- A-22: the administrator or the SME who may stage a book cancels one unpublished prepared book. A repeat is a no-op.
CREATE FUNCTION public.portal_forecast_discard(p_actor uuid,p_org uuid,v uuid,p_ip inet) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 PERFORM public.forecast_require_read_committed();PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
 IF NOT EXISTS(SELECT 1 FROM public.forecast_intake_source s WHERE s.version_id=v AND s.preparation_approval_id IS NOT NULL) THEN
  RAISE EXCEPTION 'Unknown forecast source version' USING ERRCODE='PFP08';
 END IF;
 PERFORM pg_advisory_xact_lock(19761118,48);
 IF EXISTS(SELECT 1 FROM public.forecast_draft_discard d WHERE d.version_id=v) THEN RETURN; END IF;
 PERFORM public.forecast_require_draft(v);
 INSERT INTO public.forecast_draft_discard(version_id,discarded_by) VALUES(v,p_actor);
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
 VALUES(p_actor,p_org,'forecast.draft_discarded','forecast_version',v::text,jsonb_build_object('discarded',true),p_ip);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_draft_discard_immutable(),public.portal_forecast_discard(uuid,uuid,uuid,inet) FROM PUBLIC;
