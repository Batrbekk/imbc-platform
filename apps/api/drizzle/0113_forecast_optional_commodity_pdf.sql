-- ADM-12–14, FC-06 / решение владельца 01.12.2026: PDF по категории прогноза необязателен.
-- Публикация и восстановление выпуска больше не требуют PDF на каждую категорию; приложенный PDF по-прежнему
-- должен быть проверенным PDF организации IMBC. К категории опубликованного выпуска, у которой PDF нет,
-- специалист может приложить PDF позже: строки, состав и подтверждение выпуска (forecast_publication.scope)
-- не меняются, приложенный PDF не заменяется и не удаляется.
-- Expand-only (NFR-06): прежние сигнатуры; прежняя версия приложения публикует как раньше (с PDF) и без них.
CREATE OR REPLACE FUNCTION public.portal_forecast_require_files(v uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE d record; BEGIN
 -- Every attached document is still a verified, live IMBC PDF of Class F; a category may have none.
 FOR d IN SELECT x.commodity_id,x.file_object_id,x.file_version_id FROM public.portal_forecast_document x
   WHERE x.version_id=v ORDER BY x.commodity_id LOOP
   PERFORM 1 FROM public.file_object o JOIN public.file_version f ON (f.file_object_id,f.id)=(o.id,d.file_version_id)
   JOIN public.organizations org ON org.id=o.organization_id
   WHERE o.id=d.file_object_id AND org.type='imbc' AND o.purpose::text='forecast_commodity_pdf' AND o.data_class='f_forecast'
     AND o.purge_requested_at IS NULL AND f.detected_media_type='application/pdf' AND f.storage_verified_at IS NOT NULL AND f.byte_size>0 FOR SHARE OF f,o;
   IF NOT FOUND THEN RAISE EXCEPTION 'An attached forecast PDF is not a verified IMBC PDF' USING ERRCODE='PFD01'; END IF;
 END LOOP;
END $$;
--> statement-breakpoint
-- A new publication still needs its human title (portal_forecast_edition), as before.
CREATE OR REPLACE FUNCTION public.portal_forecast_capture_publication() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prev public.portal_forecast_release%ROWTYPE; BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.portal_forecast_edition d WHERE d.version_id=NEW.version_id) THEN RAISE EXCEPTION 'Forecast edition metadata required' USING ERRCODE='PFD01'; END IF;
 PERFORM public.portal_forecast_require_files(NEW.version_id);
 SELECT * INTO prev FROM public.portal_forecast_release ORDER BY number DESC LIMIT 1;
 IF prev.version_id IS DISTINCT FROM NEW.previous_version_id THEN RAISE EXCEPTION 'Current release changed' USING ERRCODE='PFP05'; END IF;
 INSERT INTO public.portal_forecast_release(version_id,operation_key,previous_id,actor_id,audit_id,created_at)
 VALUES(NEW.version_id,NEW.operation_key,prev.id,NEW.actor_id,NEW.audit_entry_id,NEW.published_at);RETURN NEW;
END $$;
--> statement-breakpoint
-- Edition title/notes stay immutable after publication. A document row of a published version may only be
-- added where none exists (the primary key refuses a second one); it is never replaced or removed.
CREATE OR REPLACE FUNCTION public.portal_forecast_draft_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' AND TG_TABLE_NAME='portal_forecast_document' AND EXISTS(
   SELECT 1 FROM public.forecast_version v WHERE v.id=NEW.version_id AND v.published_at IS NOT NULL) THEN RETURN NEW; END IF;
 IF TG_OP='DELETE' THEN PERFORM public.forecast_require_draft(OLD.version_id); RETURN OLD; END IF;
 IF TG_OP='UPDATE' AND NEW.version_id<>OLD.version_id THEN RAISE EXCEPTION 'Immutable edition identity' USING ERRCODE='23514'; END IF;
 PERFORM public.forecast_require_draft(NEW.version_id);RETURN NEW;
END $$;
--> statement-breakpoint
-- SME-06: the publisher attaches the missing PDF of one actual category of a published version. Same file
-- checks as portal_forecast_bind; the edition revision, lines, scope and release history are unchanged.
CREATE FUNCTION public.portal_forecast_attach_published(p_actor uuid,p_org uuid,v uuid,c uuid,fid uuid,p_ip inet) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE obj uuid; BEGIN
 PERFORM public.forecast_require_read_committed();PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
 PERFORM 1 FROM public.forecast_version x JOIN public.portal_forecast_edition d ON d.version_id=x.id
   WHERE x.id=v AND x.published_at IS NOT NULL FOR SHARE OF x;
 IF NOT FOUND THEN RAISE EXCEPTION 'Published forecast edition required' USING ERRCODE='PFD02'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.forecast_line l WHERE l.forecast_version_id=v AND l.commodity_id=c) THEN RAISE EXCEPTION 'Unknown source commodity' USING ERRCODE='PFP08'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('forecast-document:'||v::text||':'||c::text,0));
 IF EXISTS(SELECT 1 FROM public.portal_forecast_document d WHERE d.version_id=v AND d.commodity_id=c) THEN RAISE EXCEPTION 'A published forecast PDF is not replaced' USING ERRCODE='PFD02'; END IF;
 SELECT o.id INTO obj FROM public.file_version f JOIN public.file_object o ON o.id=f.file_object_id
 WHERE f.id=fid AND o.organization_id=p_org AND o.purpose::text='forecast_commodity_pdf' AND o.data_class='f_forecast' AND o.purge_requested_at IS NULL
 AND f.uploaded_by=p_actor AND f.detected_media_type='application/pdf' AND f.storage_verified_at IS NOT NULL FOR SHARE OF f,o;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verified staged PDF required' USING ERRCODE='PFD01'; END IF;
 INSERT INTO public.portal_forecast_document(version_id,commodity_id,file_object_id,file_version_id) VALUES(v,c,obj,fid);
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip) VALUES(p_actor,p_org,'forecast.document_attached','forecast_version',v::text,
   jsonb_build_object('commodityId',c,'fileVersionId',fid,'published',true,'decision','owner_2026_12_01'),p_ip);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_forecast_attach_published(uuid,uuid,uuid,uuid,uuid,inet) FROM PUBLIC;
