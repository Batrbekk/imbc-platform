CREATE TABLE "audit_event_actor_context" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"actor_role" "role" NOT NULL,
	"actor_name" text,
	"organization_name" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "audit_event_actor_context" ADD CONSTRAINT "audit_event_actor_context_event_id_audit_entries_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."audit_entries"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- AUD-01/02: capture how this actor was recorded at the event. Never look up present identity for a historical import.
CREATE FUNCTION public.capture_audit_event_actor_context() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.at>=transaction_timestamp() AND NEW.at<=clock_timestamp() AND NEW.user_id IS NOT NULL AND NEW.organization_id IS NOT NULL THEN
   INSERT INTO public.audit_event_actor_context(event_id,actor_role,actor_name,organization_name)
   SELECT NEW.id,u.role,left(regexp_replace(u.full_name,'[[:cntrl:]]',' ','g'),512),left(regexp_replace(o.name,'[[:cntrl:]]',' ','g'),512)
   FROM public.user_accounts u JOIN public.organizations o ON o.id=u.organization_id
   WHERE u.id=NEW.user_id AND o.id=NEW.organization_id;
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.capture_audit_event_actor_context() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER capture_audit_event_actor_context AFTER INSERT ON public.audit_entries
FOR EACH ROW EXECUTE FUNCTION public.capture_audit_event_actor_context();
