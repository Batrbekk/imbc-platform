CREATE TABLE "sme_task_event" (
	"revision" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sme_task_event_revision_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"assignment_id" uuid,
	"survey_request_id" uuid,
	"agar_record_id" uuid,
	"diligence_task_id" uuid,
	"actor_id" uuid NOT NULL,
	"previous_owner_id" uuid,
	"owner_id" uuid,
	"action" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"comment" text,
	"survey_result_id" uuid,
	CONSTRAINT "sme_task_event_source_ck" CHECK (num_nonnulls("sme_task_event"."assignment_id","sme_task_event"."survey_request_id","sme_task_event"."agar_record_id","sme_task_event"."diligence_task_id")=1),
	CONSTRAINT "sme_task_event_action_ck" CHECK ("sme_task_event"."action" in ('claim','assign','release','complete') and (("sme_task_event"."action"='release')=("sme_task_event"."owner_id" is null)) and (("sme_task_event"."action"='complete')=("sme_task_event"."survey_result_id" is not null)) and ("sme_task_event"."survey_result_id" is null or "sme_task_event"."survey_request_id" is not null)),
	CONSTRAINT "sme_task_event_comment_ck" CHECK ("sme_task_event"."comment" is null or length(trim("sme_task_event"."comment")) between 1 and 2000)
);
--> statement-breakpoint
ALTER TABLE "sme_task_event" ADD CONSTRAINT "sme_task_event_assignment_id_review_assignment_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."review_assignment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_task_event" ADD CONSTRAINT "sme_task_event_survey_request_id_site_survey_request_id_fk" FOREIGN KEY ("survey_request_id") REFERENCES "public"."site_survey_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_task_event" ADD CONSTRAINT "sme_task_event_agar_record_id_agar_cdp_record_id_fk" FOREIGN KEY ("agar_record_id") REFERENCES "public"."agar_cdp_record"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_task_event" ADD CONSTRAINT "sme_task_event_diligence_task_id_portal_diligence_task_id_fk" FOREIGN KEY ("diligence_task_id") REFERENCES "public"."portal_diligence_task"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_task_event" ADD CONSTRAINT "sme_task_event_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_task_event" ADD CONSTRAINT "sme_task_event_previous_owner_id_user_accounts_id_fk" FOREIGN KEY ("previous_owner_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_task_event" ADD CONSTRAINT "sme_task_event_owner_id_user_accounts_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_task_event" ADD CONSTRAINT "sme_task_event_survey_result_id_site_survey_record_id_fk" FOREIGN KEY ("survey_result_id") REFERENCES "public"."site_survey_record"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sme_task_event_assignment_idx" ON "sme_task_event" USING btree ("assignment_id","revision") WHERE "sme_task_event"."assignment_id" is not null;--> statement-breakpoint
CREATE INDEX "sme_task_event_survey_idx" ON "sme_task_event" USING btree ("survey_request_id","revision") WHERE "sme_task_event"."survey_request_id" is not null;--> statement-breakpoint
CREATE INDEX "sme_task_event_agar_idx" ON "sme_task_event" USING btree ("agar_record_id","revision") WHERE "sme_task_event"."agar_record_id" is not null;--> statement-breakpoint
CREATE INDEX "sme_task_event_diligence_idx" ON "sme_task_event" USING btree ("diligence_task_id","revision") WHERE "sme_task_event"."diligence_task_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sme_task_event_survey_result_uq" ON "sme_task_event" USING btree ("survey_result_id") WHERE "sme_task_event"."survey_result_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sme_task_event_survey_completed_uq" ON "sme_task_event" USING btree ("survey_request_id") WHERE "sme_task_event"."survey_result_id" is not null;
--> statement-breakpoint
-- A non-sensitive subset of immutable evidence; neither the ordering worker nor a client can access pinned files here.
CREATE FUNCTION public.sme_task_agar_sources(p_actor uuid,p_org uuid) RETURNS TABLE(record_id uuid,product_id uuid,requested_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT e.record_id,e.product_line_identity_id,e.requested_at FROM public.agar_cdp_request_evidence e
  WHERE EXISTS(SELECT 1 FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
    WHERE a.id=p_actor AND a.organization_id=p_org AND a.state='active' AND a.role IN ('expert','administrator') AND o.type='imbc')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sme_task_agar_sources(uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
-- Existing review endpoints and the new queue must advance the very same revision, under the same profile/assignment locks.
-- An inherited assignee on a repeat submission is already recorded on the native assignment, not a new manual action.
CREATE FUNCTION public.sme_track_review_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE editor uuid; note text;
BEGIN
  IF NEW.expert_id IS NOT DISTINCT FROM OLD.expert_id THEN RETURN NEW; END IF;
  editor := coalesce(NEW.assigned_by, nullif(current_setting('imbc.sme_actor',true),'')::uuid);
  IF editor IS NULL THEN RAISE EXCEPTION 'release requires its active owner' USING ERRCODE='23514'; END IF;
  IF NEW.expert_id IS NULL AND (editor IS DISTINCT FROM OLD.expert_id OR NOT EXISTS(SELECT 1 FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id WHERE a.id=editor AND a.role='expert' AND a.state='active' AND o.type='imbc')) THEN
    RAISE EXCEPTION 'release requires its active owner' USING ERRCODE='23514'; END IF;
  note:=nullif(current_setting('imbc.sme_note',true),'');
  INSERT INTO public.sme_task_event(assignment_id,actor_id,previous_owner_id,owner_id,action,comment)
  VALUES(NEW.id,editor,OLD.expert_id,NEW.expert_id,CASE WHEN NEW.expert_id IS NULL THEN 'release' WHEN editor=NEW.expert_id THEN 'claim' ELSE 'assign' END,note);
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sme_track_review_owner() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER sme_track_review_owner AFTER UPDATE OF expert_id ON public.review_assignment FOR EACH ROW EXECUTE FUNCTION public.sme_track_review_owner();

--> statement-breakpoint
-- A manual assignment notifies its recipient according to their established review preferences.
CREATE FUNCTION public.sme_notice_assignment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF NEW.action='assign' AND NEW.assignment_id IS NULL THEN
    PERFORM public.portal_notice_emit(NEW.owner_id,'reviews','assignment','sme-task:'||NEW.revision::text,coalesce(NEW.survey_request_id,NEW.agar_record_id,NEW.diligence_task_id));
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.sme_notice_assignment() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER sme_notice_assignment AFTER INSERT ON public.sme_task_event FOR EACH ROW EXECUTE FUNCTION public.sme_notice_assignment();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_notice_destination(n public.portal_notice) RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE home text;
BEGIN
 IF n.role='manufacturer' AND n.event IN ('programme','forecast','standard') AND NOT public.portal_notice_manufacturer_allowed(n.user_id,n.org_id) THEN RETURN NULL; END IF;
 IF n.event IN ('incoming','reply','diligence') THEN
  IF NOT EXISTS(SELECT FROM public.portal_inquiry t WHERE t.id=n.target_id AND public.portal_inquiry_visible(t,n.user_id,n.org_id,n.role::text)) THEN RETURN NULL; END IF;
  home=CASE n.role WHEN 'operator' THEN '/operator/requests' WHEN 'manufacturer' THEN '/manufacturer/requests' WHEN 'expert' THEN '/imbc/requests' END;
  RETURN home||'?inquiry='||n.target_id;
 ELSIF n.event IN ('exportReady','subscription') AND n.role='operator' THEN RETURN '/catalog/subscriptions';
 ELSIF n.event='assignment' AND n.role='expert' AND n.dedup_key LIKE 'sme-task:%' THEN
  SELECT CASE WHEN e.survey_request_id IS NOT NULL THEN 'site_inspection' WHEN e.agar_record_id IS NOT NULL THEN 'agar_assessment' WHEN e.diligence_task_id IS NOT NULL THEN 'due_diligence' END INTO home
  FROM public.sme_task_event e WHERE e.owner_id=n.user_id AND e.action='assign' AND n.dedup_key='sme-task:'||e.revision::text AND n.target_id=coalesce(e.survey_request_id,e.agar_record_id,e.diligence_task_id)
    AND NOT EXISTS (SELECT 1 FROM public.sme_task_event newer WHERE newer.revision>e.revision AND (newer.survey_request_id=e.survey_request_id OR newer.agar_record_id=e.agar_record_id OR newer.diligence_task_id=e.diligence_task_id));
  RETURN '/reviews?source='||home||'&task='||n.target_id;
 ELSIF n.event IN ('review','assignment') AND n.role='expert' THEN
  IF NOT EXISTS(SELECT FROM public.review_assignment x WHERE x.id=n.target_id AND x.closed_at IS NULL AND (x.expert_id=n.user_id OR (n.event='review' AND x.expert_id IS NULL))) THEN RETURN NULL; END IF;
  SELECT CASE WHEN x.submission_mode='verified_changes' THEN 'profile_changes' ELSE 'initial_profile' END INTO home FROM public.review_assignment x WHERE x.id=n.target_id;
  RETURN '/reviews?source='||home||'&task='||n.target_id;
 ELSIF n.event='reviewResult' AND n.role='manufacturer' THEN RETURN '/profile';
 ELSIF n.event='news' AND n.role IN ('operator','observer') THEN
  IF NOT EXISTS(SELECT FROM public.portal_news_item x LEFT JOIN public.catalog_visible c ON c.profile_id=x.profile_id
    WHERE x.id=n.target_id AND x.archived_at IS NULL AND x.state='published' AND (x.profile_id IS NULL OR (c.profile_id IS NOT NULL AND public.catalog_projection_current(c.profile_id)))
    AND (x.trigger_type<>'site' OR c.site_surveyed) AND (x.trigger_type<>'project' OR EXISTS (SELECT FROM public.lps_entry p JOIN public.lps_company co ON co.id=p.lps_company_id AND co.deleted_at IS NULL WHERE 'project:'||p.id::text=x.event_key AND p.deleted_at IS NULL AND p.manufacturer_profile_id IS NOT DISTINCT FROM x.profile_id))) THEN RETURN NULL; END IF;
  RETURN '/news';
 ELSIF n.event='programme' AND n.role='director' THEN RETURN '/dashboard';
 ELSIF n.event='programme' AND n.role='manufacturer' THEN RETURN '/manufacturer/development';
 ELSIF n.event='account' AND n.role='administrator' THEN RETURN '/admin/accounts';
 ELSIF n.event='forecast' AND n.role='manufacturer' THEN RETURN '/manufacturer/forecast';
 ELSIF n.event='standard' AND n.role='manufacturer' THEN RETURN '/technical-requirements';
 END IF; RETURN NULL;
END $$;
