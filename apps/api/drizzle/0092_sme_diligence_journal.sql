CREATE TABLE "sme_diligence_run" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"actor_id" uuid NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"input_sha" text NOT NULL,
	"profile_id" uuid,
	"bin" text NOT NULL,
	"company_name" text NOT NULL,
	"expert_name" text,
	"basis" text NOT NULL,
	"task_id" uuid,
	"reply" text,
	"started_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"attempt_id" uuid,
	"sent_at" timestamp (6) with time zone,
	"poll_token" text,
	"report_id" uuid,
	"finished_at" timestamp (6) with time zone,
	"failure" text,
	CONSTRAINT "sme_dd_run_input" CHECK (bin ~ '^[0-9]{12}$' and input_sha ~ '^[0-9a-f]{64}$' and length(trim(basis)) between 1 and 2000 and length(trim(company_name)) between 1 and 512 and ((task_id is null and reply is null) or (task_id is not null and profile_id is not null and length(trim(reply)) between 1 and 20000 and reply is not null))),
	CONSTRAINT "sme_dd_run_scope" CHECK ((profile_id is null and attempt_id is null or profile_id is not null and attempt_id is not null and sent_at is null and poll_token is null) and (poll_token is null or (sent_at is not null and state='running'))),
	CONSTRAINT "sme_dd_run_status" CHECK ((state in ('queued','running') and report_id is null and failure is null and finished_at is null or state='succeeded' and report_id is not null and failure is null and finished_at is not null or state='failed' and report_id is null and failure in ('not_configured','quota_exhausted','unavailable','no_answer','malformed','modules_not_connected','scope_changed') and failure is not null and finished_at is not null) and (finished_at is null or finished_at>=started_at))
);
--> statement-breakpoint
ALTER TABLE "sme_diligence_run" ADD CONSTRAINT "sme_diligence_run_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_diligence_run" ADD CONSTRAINT "sme_diligence_run_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_diligence_run" ADD CONSTRAINT "sme_diligence_run_task_id_portal_diligence_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."portal_diligence_task"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_diligence_run" ADD CONSTRAINT "sme_diligence_run_attempt_id_external_check_attempt_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."external_check_attempt"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sme_diligence_run" ADD CONSTRAINT "sme_diligence_run_report_id_portal_diligence_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."portal_diligence_report"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sme_dd_run_replay" ON "sme_diligence_run" USING btree ("actor_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sme_dd_run_active_bin" ON "sme_diligence_run" USING btree ("bin") WHERE state in ('queued','running');--> statement-breakpoint
CREATE UNIQUE INDEX "sme_dd_run_report" ON "sme_diligence_run" USING btree ("report_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sme_dd_run_attempt" ON "sme_diligence_run" USING btree ("attempt_id");--> statement-breakpoint
CREATE INDEX "sme_dd_run_page" ON "sme_diligence_run" USING btree ("started_at","id");
--> statement-breakpoint
-- Existing publications and attempts are neither reassigned to an expert nor given invented reasons.
CREATE FUNCTION public.sme_dd_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'Diligence journal is retained' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND (NEW.state<>'queued' OR NOT EXISTS(SELECT FROM user_accounts u JOIN organizations o ON o.id=u.organization_id AND o.type='imbc'
  WHERE u.id=NEW.actor_id AND u.role='expert' AND u.state='active')) THEN RAISE EXCEPTION 'Only a current SME may initiate a check' USING ERRCODE='23514';END IF;
 IF TG_OP='UPDATE' AND (OLD.state IN ('succeeded','failed') OR (OLD.id,OLD.actor_id,OLD.idempotency_key,OLD.input_sha,OLD.profile_id,OLD.bin,OLD.company_name,OLD.expert_name,OLD.basis,OLD.task_id,OLD.reply,OLD.started_at,OLD.attempt_id) IS DISTINCT FROM (NEW.id,NEW.actor_id,NEW.idempotency_key,NEW.input_sha,NEW.profile_id,NEW.bin,NEW.company_name,NEW.expert_name,NEW.basis,NEW.task_id,NEW.reply,NEW.started_at,NEW.attempt_id)
  OR (OLD.state='running' AND NEW.state='queued') OR (OLD.sent_at IS NOT NULL AND NEW.sent_at IS DISTINCT FROM OLD.sent_at)) THEN RAISE EXCEPTION 'Immutable diligence intent' USING ERRCODE='23514';END IF;
 IF TG_OP='INSERT' AND NEW.profile_id IS NOT NULL AND NOT EXISTS(SELECT FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer' AND o.bin=NEW.bin JOIN external_check c ON c.profile_id=p.id AND c.organization_id=o.id AND c.connector='adata' AND NOT c.is_mock JOIN external_check_attempt a ON a.id=NEW.attempt_id AND a.external_check_id=c.id AND a.bin=NEW.bin AND a.trigger='sme_rerun' AND NOT a.is_test_data WHERE p.id=NEW.profile_id)
 THEN RAISE EXCEPTION 'Canonical attempt does not match the company' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' AND NEW.profile_id IS NULL AND EXISTS(SELECT FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer' AND o.bin=NEW.bin) THEN RAISE EXCEPTION 'BIN has a known manufacturer' USING ERRCODE='23514';END IF;
 IF TG_OP='INSERT' AND NEW.task_id IS NOT NULL AND NOT EXISTS(SELECT FROM portal_diligence_task t WHERE t.id=NEW.task_id AND t.profile_id=NEW.profile_id AND t.bin=NEW.bin AND t.completed_at IS NULL AND NEW.actor_id=(SELECT owner_id FROM sme_task_event e WHERE e.diligence_task_id=t.id ORDER BY revision DESC LIMIT 1)) THEN RAISE EXCEPTION 'Current assigned request required' USING ERRCODE='23514';END IF;
 IF NEW.state='succeeded' AND NOT EXISTS(SELECT FROM portal_diligence_report r WHERE r.id=NEW.report_id AND r.profile_id IS NOT DISTINCT FROM NEW.profile_id AND r.bin=NEW.bin AND r.published_by=NEW.actor_id AND r.source_at>=NEW.started_at AND r.published_at>=NEW.started_at) THEN RAISE EXCEPTION 'Current scoped report required' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER sme_dd_run_guard BEFORE INSERT OR UPDATE OR DELETE ON public.sme_diligence_run FOR EACH ROW EXECUTE FUNCTION public.sme_dd_run_guard();
--> statement-breakpoint
CREATE TRIGGER sme_dd_run_guard_truncate BEFORE TRUNCATE ON public.sme_diligence_run FOR EACH STATEMENT EXECUTE FUNCTION public.sme_dd_run_guard();
