CREATE TABLE "sme_inspection_site" (
	"request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"production_site_id" uuid NOT NULL,
	"result_id" uuid,
	CONSTRAINT "sme_inspection_site_request_id_kind_pk" PRIMARY KEY("request_id","kind"),
	CONSTRAINT "sme_inspection_site_kind_ck" CHECK (("sme_inspection_site"."kind"='requested' and "sme_inspection_site"."result_id" is null) or ("sme_inspection_site"."kind"='result' and "sme_inspection_site"."result_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "site_survey_record" DROP CONSTRAINT "survey_record_expert_ck";--> statement-breakpoint
ALTER TABLE "sme_inspection_site" ADD CONSTRAINT "sme_inspection_site_request_id_site_survey_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."site_survey_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_inspection_site" ADD CONSTRAINT "sme_inspection_site_production_site_id_production_site_id_fk" FOREIGN KEY ("production_site_id") REFERENCES "public"."production_site"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_inspection_site" ADD CONSTRAINT "sme_inspection_site_result_id_site_survey_record_id_fk" FOREIGN KEY ("result_id") REFERENCES "public"."site_survey_record"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sme_inspection_site_result_uq" ON "sme_inspection_site" USING btree ("result_id");--> statement-breakpoint
ALTER TABLE "site_survey_record" ADD CONSTRAINT "survey_record_expert_ck" CHECK ("site_survey_record"."source" <> 'expert' or ("site_survey_record"."recorded_by" is not null and ("site_survey_record"."file_object_id" is not null or "site_survey_record"."result" = 'no')));
--> statement-breakpoint
-- The request and the completion are separate immutable facts. A later profile publication cannot reassign a historical visit.
CREATE FUNCTION public.sme_inspection_site_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE parent record; site record; prior uuid;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Inspection site evidence is immutable' USING ERRCODE='23514'; END IF;
  SELECT * INTO STRICT parent FROM site_survey_request WHERE id=NEW.request_id;
  SELECT m.section_revision_id,sec.verified_revision_id,sec.profile_id,sec.organization_id INTO STRICT site FROM production_site ps
    JOIN main_information m ON m.id=ps.main_information_id AND m.organization_id=ps.organization_id
    JOIN section_revision rev ON rev.id=m.section_revision_id AND rev.organization_id=m.organization_id
    JOIN profile_section sec ON sec.id=rev.profile_section_id AND sec.organization_id=rev.organization_id AND sec.kind='main_information'
    WHERE ps.id=NEW.production_site_id;
  IF site.profile_id IS DISTINCT FROM parent.profile_id OR site.organization_id IS DISTINCT FROM parent.organization_id THEN
    RAISE EXCEPTION 'Inspection site does not belong to the submitted company' USING ERRCODE='23514';
  END IF;
  IF NEW.kind='requested' THEN
    IF parent.transaction_id IS DISTINCT FROM pg_current_xact_id()::text OR site.section_revision_id IS DISTINCT FROM site.verified_revision_id THEN
      RAISE EXCEPTION 'An inspection request must capture its currently approved site' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT production_site_id INTO prior FROM sme_inspection_site WHERE request_id=NEW.request_id AND kind='requested';
    IF (prior IS NOT NULL AND prior<>NEW.production_site_id) OR (prior IS NULL AND site.section_revision_id IS DISTINCT FROM site.verified_revision_id) OR NOT EXISTS(
      SELECT 1 FROM sme_task_event e JOIN site_survey_record s ON s.id=e.survey_result_id
      JOIN site_survey_operation op ON op.survey_record_id=s.id AND op.action='site_survey.created' AND op.actor_id=e.actor_id
      WHERE e.survey_request_id=parent.id AND e.action='complete' AND s.id=NEW.result_id AND s.profile_id=parent.profile_id
        AND s.organization_id=parent.organization_id AND s.recorded_by=e.actor_id AND op.transaction_id=pg_current_xact_id()::text
        AND e.xmin::text::bigint=mod(pg_current_xact_id()::text::numeric,4294967296)
        AND (s.file_object_id IS NULL OR EXISTS(SELECT FROM file_version v WHERE v.id=s.file_version_id AND v.file_object_id=s.file_object_id AND v.detected_media_type='application/pdf'))
    ) THEN RAISE EXCEPTION 'A task inspection must capture its completed survey and exact site together' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sme_inspection_site_guard BEFORE INSERT OR UPDATE OR DELETE ON public.sme_inspection_site FOR EACH ROW EXECUTE FUNCTION public.sme_inspection_site_guard();
--> statement-breakpoint
CREATE TRIGGER sme_inspection_site_no_truncate BEFORE TRUNCATE ON public.sme_inspection_site FOR EACH STATEMENT EXECUTE FUNCTION public.sme_inspection_site_guard();
--> statement-breakpoint
CREATE FUNCTION public.sme_inspection_unsigned_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.source='expert' AND NEW.file_object_id IS NULL AND (NEW.result<>'no' OR NOT EXISTS(SELECT FROM sme_inspection_site s WHERE s.kind='result' AND s.result_id=NEW.id))
 THEN RAISE EXCEPTION 'Unsigned expert evidence must be a negative inspection of a pinned site' USING ERRCODE='23514'; END IF;
 IF NEW.file_object_id IS NOT NULL AND EXISTS (SELECT FROM sme_inspection_site s WHERE s.kind='result' AND s.result_id=NEW.id)
   AND NOT EXISTS (SELECT FROM file_version v WHERE v.id=NEW.file_version_id AND v.file_object_id=NEW.file_object_id AND v.detected_media_type='application/pdf')
 THEN RAISE EXCEPTION 'A signed site inspection must retain a PDF version' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sme_inspection_unsigned_guard AFTER INSERT OR UPDATE ON public.site_survey_record DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sme_inspection_unsigned_guard();

--> statement-breakpoint
CREATE FUNCTION public.sme_inspection_completion_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.survey_request_id IS NOT NULL AND NEW.action='complete' AND EXISTS(SELECT FROM sme_inspection_site s WHERE s.request_id=NEW.survey_request_id AND s.kind='requested')
   AND NOT EXISTS(SELECT FROM sme_inspection_site s WHERE s.request_id=NEW.survey_request_id AND s.kind='result' AND s.result_id=NEW.survey_result_id)
 THEN RAISE EXCEPTION 'A site-specific request cannot be completed with an unrelated survey' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sme_inspection_completion_guard AFTER INSERT ON public.sme_task_event DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.sme_inspection_completion_guard();
