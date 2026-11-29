-- Release rollback may redeploy an older app image. Keep the roster owner-only for all statements,
-- even if a historical release tool reissues its broad schema-wide DML grant.
CREATE FUNCTION public.agar_roster_owner_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid=TG_RELID), 'USAGE') THEN
    RAISE EXCEPTION 'annual roster writes require its owner' USING ERRCODE='42501';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.agar_roster_owner_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER agar_roster_owner_writes BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON public.agar_program_participant FOR EACH STATEMENT EXECUTE FUNCTION public.agar_roster_owner_guard();
--> statement-breakpoint
-- DB_APP_ROLE is supplied on the same connection by the release migrator. Keep independent
-- analyst/backup grants intact. The canonical role also covers a manual migration run.
REVOKE ALL PRIVILEGES ON TABLE public.agar_program_participant FROM PUBLIC CASCADE;
--> statement-breakpoint
REVOKE ALL PRIVILEGES (program_year,profile_id,status,tier_at_entry,source_reference,updated_at)
  ON TABLE public.agar_program_participant FROM PUBLIC CASCADE;
--> statement-breakpoint
DO $$
DECLARE
  app_role name := coalesce(nullif(current_setting('imbc.release_app_role',true),''),'imbc_app');
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=app_role) THEN
    IF pg_has_role(app_role,(SELECT relowner FROM pg_class WHERE oid='public.agar_program_participant'::regclass),'USAGE') THEN
      RAISE EXCEPTION 'the runtime must not have roster ownership' USING ERRCODE='42501';
    END IF;
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.agar_program_participant FROM %I CASCADE',app_role);
    EXECUTE format('REVOKE ALL PRIVILEGES (program_year,profile_id,status,tier_at_entry,source_reference,updated_at) ON TABLE public.agar_program_participant FROM %I CASCADE',app_role);
    EXECUTE format('GRANT SELECT (program_year,profile_id,status) ON TABLE public.agar_program_participant TO %I',app_role);
  END IF;
END
$$;
