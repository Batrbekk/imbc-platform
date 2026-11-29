CREATE TABLE "portal_diligence_command" (
	"actor" uuid NOT NULL,
	"key" uuid NOT NULL,
	"input_sha" text NOT NULL,
	"task_id" uuid,
	"report_id" uuid,
	CONSTRAINT "portal_diligence_command_actor_key_pk" PRIMARY KEY("actor","key"),
	CONSTRAINT "portal_dd_command_shape" CHECK (num_nonnulls(task_id,report_id)=1 and input_sha ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "portal_diligence_report" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"profile_id" uuid,
	"bin" text NOT NULL,
	"checked_on" date NOT NULL,
	"source_at" timestamp (6) with time zone NOT NULL,
	"published_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"published_by" uuid NOT NULL,
	"projection" jsonb NOT NULL,
	"content_sha" text NOT NULL,
	CONSTRAINT "portal_dd_report_shape" CHECK (bin ~ '^[0-9]{12}$' and content_sha ~ '^[0-9a-f]{64}$' and jsonb_typeof(projection)='object' and projection ?& array['risk','overview','registries','taxPayments','contracts'] and projection-array['risk','overview','registries','taxPayments','contracts']='{}'::jsonb)
);
--> statement-breakpoint
CREATE TABLE "portal_diligence_task" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"thread_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"bin" text NOT NULL,
	"organization_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"report_id" uuid,
	"resolved_by" uuid,
	"completed_at" timestamp (6) with time zone,
	CONSTRAINT "portal_dd_task_shape" CHECK (bin ~ '^[0-9]{12}$' and num_nonnulls(report_id,resolved_by,completed_at) in (0,3) and (completed_at is null or completed_at>=requested_at))
);
--> statement-breakpoint
ALTER TABLE "portal_diligence_command" ADD CONSTRAINT "portal_diligence_command_actor_user_accounts_id_fk" FOREIGN KEY ("actor") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_command" ADD CONSTRAINT "portal_diligence_command_task_id_portal_diligence_task_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."portal_diligence_task"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_command" ADD CONSTRAINT "portal_diligence_command_report_id_portal_diligence_report_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."portal_diligence_report"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_report" ADD CONSTRAINT "portal_diligence_report_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_report" ADD CONSTRAINT "portal_diligence_report_published_by_user_accounts_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_task" ADD CONSTRAINT "portal_diligence_task_thread_id_portal_inquiry_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."portal_inquiry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_task" ADD CONSTRAINT "portal_diligence_task_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_task" ADD CONSTRAINT "portal_diligence_task_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_task" ADD CONSTRAINT "portal_diligence_task_requested_by_user_accounts_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_diligence_task" ADD CONSTRAINT "portal_diligence_task_resolved_by_user_accounts_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_dd_report_scope_uq" ON "portal_diligence_report" USING btree ("id","profile_id","bin");--> statement-breakpoint
ALTER TABLE "portal_diligence_task" ADD CONSTRAINT "portal_dd_task_scope_fk" FOREIGN KEY ("report_id","profile_id","bin") REFERENCES "public"."portal_diligence_report"("id","profile_id","bin") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_dd_report_same_source_uq" ON "portal_diligence_report" USING btree ("profile_id","source_at","content_sha");--> statement-breakpoint
CREATE INDEX "portal_dd_report_page" ON "portal_diligence_report" USING btree ("profile_id","checked_on","published_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_dd_task_thread_uq" ON "portal_diligence_task" USING btree ("thread_id");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_dd_task_report_uq" ON "portal_diligence_task" USING btree ("report_id");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_dd_task_open_org_uq" ON "portal_diligence_task" USING btree ("profile_id","organization_id") WHERE completed_at is null;--> statement-breakpoint
CREATE INDEX "portal_dd_task_queue_idx" ON "portal_diligence_task" USING btree ("requested_at","id");
--> statement-breakpoint
-- Check the original inquiry without granting runtime SELECT on private correspondence.
CREATE FUNCTION portal_dd_task_bind() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.completed_at IS NOT NULL OR (OLD.thread_id,OLD.profile_id,OLD.bin,OLD.organization_id,OLD.requested_by,OLD.requested_at) IS DISTINCT FROM (NEW.thread_id,NEW.profile_id,NEW.bin,NEW.organization_id,NEW.requested_by,NEW.requested_at)) THEN RAISE EXCEPTION 'Sealed diligence request' USING ERRCODE='23514';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.portal_inquiry t JOIN public.manufacturer_profile p ON p.id=t.profile_id JOIN public.organizations o ON o.id=p.organization_id AND o.bin=NEW.bin WHERE t.id=NEW.thread_id AND t.origin='operator' AND t.recipient='expert' AND NOT t.anonymous AND t.creator=NEW.requested_by AND t.operator_org=NEW.organization_id AND p.id=NEW.profile_id AND t.old_imbc IS NULL AND t.old_manufacturer IS NULL) THEN RAISE EXCEPTION 'Diligence thread does not match its request' USING ERRCODE='23514'; END IF;
 IF NEW.completed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.portal_diligence_report r JOIN public.user_accounts u ON u.id=NEW.resolved_by AND u.state='active' AND u.role='expert' WHERE r.id=NEW.report_id AND r.profile_id=NEW.profile_id AND r.bin=NEW.bin AND r.source_at>=NEW.requested_at AND r.published_at>=NEW.requested_at AND r.checked_on>=(NEW.requested_at at time zone 'Asia/Almaty')::date) THEN RAISE EXCEPTION 'Diligence result is not current for this request' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_dd_task_scope BEFORE INSERT OR UPDATE ON portal_diligence_task FOR EACH ROW EXECUTE FUNCTION portal_dd_task_bind();
--> statement-breakpoint
REVOKE ALL ON FUNCTION portal_dd_task_bind() FROM PUBLIC;
