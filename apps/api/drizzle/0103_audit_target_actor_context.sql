-- The ledger retains the target organization for these operations. Resolve the actor independently
-- at event time for the two explicit cross-organization operations, without changing old entries.
CREATE OR REPLACE FUNCTION public.capture_audit_event_actor_context() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.at>=transaction_timestamp() AND NEW.at<=clock_timestamp() AND NEW.user_id IS NOT NULL AND NEW.organization_id IS NOT NULL THEN
   INSERT INTO public.audit_event_actor_context(event_id,actor_role,actor_name,organization_name)
   SELECT NEW.id,u.role,left(regexp_replace(u.full_name,'[[:cntrl:]]',' ','g'),512),left(regexp_replace(target.name,'[[:cntrl:]]',' ','g'),512)
   FROM public.user_accounts u
   JOIN public.organizations actor_org ON actor_org.id=u.organization_id
   JOIN public.organizations target ON target.id=NEW.organization_id
   WHERE u.id=NEW.user_id AND (
     actor_org.id=target.id OR
     (actor_org.type='imbc' AND target.type='operator' AND (
       (u.role='expert' AND NEW.action='works_with.decided' AND NEW.object_type='works_with') OR
       (u.role='administrator' AND NEW.action IN ('pull_api.issued','pull_api.revoked') AND NEW.object_type='api_access')
     ))
   );
 END IF;
 RETURN NULL;
END $$;
