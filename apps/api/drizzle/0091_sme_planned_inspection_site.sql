CREATE TABLE "sme_planned_inspection_site" (
	"result_id" uuid PRIMARY KEY NOT NULL,
	"production_site_id" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sme_planned_inspection_site" ADD CONSTRAINT "sme_planned_inspection_site_result_id_site_survey_record_id_fk" FOREIGN KEY ("result_id") REFERENCES "public"."site_survey_record"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_planned_inspection_site" ADD CONSTRAINT "sme_planned_inspection_site_production_site_id_production_site_id_fk" FOREIGN KEY ("production_site_id") REFERENCES "public"."production_site"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Evidence belongs to the canonical survey creation in this transaction. No historical site is inferred.
CREATE FUNCTION public.sme_planned_site_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Recorded inspection sites are immutable' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(
  SELECT 1 FROM site_survey_record s JOIN site_survey_operation op ON op.survey_record_id=s.id AND op.profile_id=s.profile_id AND op.organization_id=s.organization_id
  JOIN user_accounts a ON a.id=op.actor_id AND a.id=s.recorded_by AND a.role='expert' AND a.state='active'
  JOIN organizations o ON o.id=a.organization_id AND o.type='imbc'
  JOIN profile_section sec ON sec.profile_id=s.profile_id AND sec.organization_id=s.organization_id AND sec.kind='main_information'
  JOIN main_information m ON m.section_revision_id=sec.verified_revision_id AND m.organization_id=s.organization_id
  JOIN production_site ps ON ps.main_information_id=m.id AND ps.organization_id=s.organization_id
  WHERE s.id=NEW.result_id AND ps.id=NEW.production_site_id AND s.source='expert'
  AND op.action='site_survey.created' AND op.transaction_id=pg_current_xact_id()::text AND op.id::text=current_setting('imbc.site_survey_operation_id',true)
  AND EXISTS(SELECT FROM policy_rule p WHERE p.role='expert' AND p.data_class='c_imbc' AND p.action='imbc_records.edit' AND p.effect='allow' AND p.condition='none')
  AND NOT EXISTS(SELECT FROM policy_rule p WHERE p.role='expert' AND p.data_class='c_imbc' AND p.action='imbc_records.edit' AND (p.effect='deny' OR p.condition<>'none'))
  AND (s.file_object_id IS NULL AND s.result='no' OR EXISTS(SELECT FROM file_version v WHERE v.id=s.file_version_id AND v.file_object_id=s.file_object_id AND v.detected_media_type='application/pdf'))
  AND NOT EXISTS(SELECT FROM sme_task_event e WHERE e.survey_result_id=s.id) AND NOT EXISTS(SELECT FROM sme_inspection_site x WHERE x.result_id=s.id)
  FOR SHARE OF sec
 ) THEN RAISE EXCEPTION 'Planned visits require the current expert, accepted site and their own survey operation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sme_planned_site_before_write BEFORE INSERT OR UPDATE OR DELETE ON public.sme_planned_inspection_site FOR EACH ROW EXECUTE FUNCTION public.sme_planned_site_guard();
--> statement-breakpoint
CREATE TRIGGER sme_planned_site_before_truncate BEFORE TRUNCATE ON public.sme_planned_inspection_site FOR EACH STATEMENT EXECUTE FUNCTION public.sme_planned_site_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.sme_inspection_unsigned_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE pinned boolean;
BEGIN
 SELECT EXISTS(SELECT FROM sme_inspection_site WHERE kind='result' AND result_id=NEW.id) OR EXISTS(SELECT FROM sme_planned_inspection_site WHERE result_id=NEW.id) INTO pinned;
 IF pinned AND ((NEW.expires_on IS NOT NULL AND NEW.expires_on<coalesce(NEW.visit_ended_on,NEW.visit_started_on)) OR
  greatest(NEW.visit_started_on,NEW.visit_ended_on)>(clock_timestamp() at time zone 'Asia/Almaty')::date)
 THEN RAISE EXCEPTION 'Invalid dates on the pinned inspection' USING ERRCODE='23514'; END IF;
 IF NEW.source='expert' AND NEW.file_object_id IS NULL AND (NEW.result<>'no' OR NOT pinned)
 THEN RAISE EXCEPTION 'Unsigned expert evidence must be a negative inspection of a pinned site' USING ERRCODE='23514'; END IF;
 IF NEW.file_object_id IS NOT NULL AND pinned AND NOT EXISTS (SELECT FROM file_version v WHERE v.id=NEW.file_version_id AND v.file_object_id=NEW.file_object_id AND v.detected_media_type='application/pdf')
 THEN RAISE EXCEPTION 'A signed site inspection must retain a PDF version' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.sme_planned_visit_excludes_request() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT FROM sme_planned_inspection_site p WHERE p.result_id=NEW.survey_result_id)
 THEN RAISE EXCEPTION 'A separately recorded visit cannot close a request' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sme_planned_visit_excludes_request AFTER INSERT ON public.sme_task_event DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.survey_result_id IS NOT NULL) EXECUTE FUNCTION public.sme_planned_visit_excludes_request();
