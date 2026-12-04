-- OPR-01, OPR-31…34, GEN-08 (owner, 04.12.2026: «кэш проверки, чтобы было 0,1–0,2 с»). A cache of the result of
-- catalog_projection_current(profile) without any time-based staleness.
--
-- The guard reads only rows that carry the profile's organization or the profile itself: admin_registry_state,
-- manufacturer_profile, due_diligence_record, catalog_visible, organizations (bin), catalog_projection_section,
-- profile_section, section_revision, main_information, production_site, production_site_identity, product_line,
-- product_line_identity, certificate, certificate_identity, equipment_item, product_line_certificate,
-- equipment_product_line (bodies: 0081 catalog_projection_current, 0040 catalog_projection_graph_valid,
-- 0034 agar_cdp_verified_graph_valid). Every INSERT, UPDATE and DELETE of those tables bumps, in the same transaction,
-- the input version of the organizations involved: the row's organization, the organization of its profile, both old
-- and new values. A cached result is used only for exactly the version and epoch visible in the reader's own snapshot,
-- so it describes the inputs that snapshot sees; any later change makes it a miss and the full check runs again.
-- TRUNCATE of an input table, a future redefinition of the guard functions or a data repair with triggers disabled
-- must call catalog_projection_cache_reset() (bumps the epoch: every cached result becomes a miss).
--
-- Expand only (NFR-06): catalog_projection_current keeps its signature and body; the previous application version
-- does not use the cache and is unaffected except for the trigger writes. The application role gets no access to the
-- tables: the reader and the triggers are SECURITY DEFINER.
CREATE TABLE public.catalog_projection_input_version (
  organization_id uuid PRIMARY KEY,
  version bigint NOT NULL CHECK (version > 0)
);
--> statement-breakpoint
CREATE TABLE public.catalog_projection_epoch (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  epoch bigint NOT NULL CHECK (epoch > 0)
);
--> statement-breakpoint
INSERT INTO public.catalog_projection_epoch(singleton,epoch) VALUES (true,1);
--> statement-breakpoint
CREATE TABLE public.catalog_projection_check (
  profile_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  version bigint NOT NULL,
  epoch bigint NOT NULL,
  valid boolean NOT NULL,
  PRIMARY KEY (profile_id, organization_id, version, epoch)
);
--> statement-breakpoint
CREATE INDEX catalog_projection_check_org_idx ON public.catalog_projection_check(organization_id, version);
--> statement-breakpoint
CREATE FUNCTION public.catalog_projection_bump(orgs uuid[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF orgs IS NULL OR cardinality(orgs)=0 THEN RETURN; END IF;
  -- Sorted: concurrent writers of several organizations take the version rows in one order (no new deadlock).
  INSERT INTO public.catalog_projection_input_version AS v(organization_id,version)
    SELECT o,1 FROM (SELECT DISTINCT o FROM unnest(orgs) o WHERE o IS NOT NULL ORDER BY o) d
    ON CONFLICT (organization_id) DO UPDATE SET version=v.version+1;
  -- Results of older versions can never be used again.
  DELETE FROM public.catalog_projection_check k USING public.catalog_projection_input_version v
    WHERE v.organization_id=k.organization_id AND k.organization_id=ANY(orgs) AND k.version<v.version;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.catalog_projection_cache_reset() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  UPDATE public.catalog_projection_epoch SET epoch=epoch+1 WHERE singleton;
  DELETE FROM public.catalog_projection_check;
$$;
--> statement-breakpoint
-- Rows that carry organization_id only.
CREATE FUNCTION public.catalog_projection_touch_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE orgs uuid[];
BEGIN
  IF TG_OP='INSERT' THEN SELECT array_agg(organization_id) INTO orgs FROM new_rows;
  ELSIF TG_OP='DELETE' THEN SELECT array_agg(organization_id) INTO orgs FROM old_rows;
  ELSE SELECT array_agg(o) INTO orgs FROM (SELECT organization_id o FROM old_rows UNION SELECT organization_id FROM new_rows) u;
  END IF;
  PERFORM public.catalog_projection_bump(orgs);
  RETURN NULL;
END $$;
--> statement-breakpoint
-- Rows that carry organization_id and profile_id: also the organization the profile belongs to now.
CREATE FUNCTION public.catalog_projection_touch_profile_org() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE orgs uuid[];
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT array_agg(o) INTO orgs FROM (SELECT organization_id o FROM new_rows
      UNION SELECT p.organization_id FROM new_rows n JOIN public.manufacturer_profile p ON p.id=n.profile_id) u;
  ELSIF TG_OP='DELETE' THEN
    SELECT array_agg(o) INTO orgs FROM (SELECT organization_id o FROM old_rows
      UNION SELECT p.organization_id FROM old_rows n JOIN public.manufacturer_profile p ON p.id=n.profile_id) u;
  ELSE
    SELECT array_agg(o) INTO orgs FROM (SELECT organization_id o FROM old_rows UNION SELECT organization_id FROM new_rows
      UNION SELECT p.organization_id FROM old_rows n JOIN public.manufacturer_profile p ON p.id=n.profile_id
      UNION SELECT p.organization_id FROM new_rows n JOIN public.manufacturer_profile p ON p.id=n.profile_id) u;
  END IF;
  PERFORM public.catalog_projection_bump(orgs);
  RETURN NULL;
END $$;
--> statement-breakpoint
-- admin_registry_state carries profile_id only.
CREATE FUNCTION public.catalog_projection_touch_profile() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE orgs uuid[];
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT array_agg(p.organization_id) INTO orgs FROM new_rows n JOIN public.manufacturer_profile p ON p.id=n.profile_id;
  ELSIF TG_OP='DELETE' THEN
    SELECT array_agg(p.organization_id) INTO orgs FROM old_rows n JOIN public.manufacturer_profile p ON p.id=n.profile_id;
  ELSE
    SELECT array_agg(p.organization_id) INTO orgs FROM (SELECT profile_id FROM old_rows UNION SELECT profile_id FROM new_rows) n
      JOIN public.manufacturer_profile p ON p.id=n.profile_id;
  END IF;
  PERFORM public.catalog_projection_bump(orgs);
  RETURN NULL;
END $$;
--> statement-breakpoint
-- manufacturer_profile: the guard reads id, organization_id, status and verified_at only.
CREATE FUNCTION public.catalog_projection_touch_manufacturer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE orgs uuid[];
BEGIN
  IF TG_OP='INSERT' THEN SELECT array_agg(organization_id) INTO orgs FROM new_rows;
  ELSIF TG_OP='DELETE' THEN SELECT array_agg(organization_id) INTO orgs FROM old_rows;
  ELSE
    SELECT array_agg(org) INTO orgs FROM (
      SELECT o.organization_id org FROM old_rows o FULL JOIN new_rows n ON n.id=o.id
        WHERE o.id IS NULL OR n.id IS NULL OR (o.organization_id,o.status,o.verified_at) IS DISTINCT FROM (n.organization_id,n.status,n.verified_at)
      UNION
      SELECT n.organization_id FROM old_rows o FULL JOIN new_rows n ON n.id=o.id
        WHERE o.id IS NULL OR n.id IS NULL OR (o.organization_id,o.status,o.verified_at) IS DISTINCT FROM (n.organization_id,n.status,n.verified_at)) u;
  END IF;
  PERFORM public.catalog_projection_bump(orgs);
  RETURN NULL;
END $$;
--> statement-breakpoint
-- organizations: the guard reads bin by id.
CREATE FUNCTION public.catalog_projection_touch_organization() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE orgs uuid[];
BEGIN
  IF TG_OP='INSERT' THEN SELECT array_agg(id) INTO orgs FROM new_rows;
  ELSIF TG_OP='DELETE' THEN SELECT array_agg(id) INTO orgs FROM old_rows;
  ELSE
    SELECT array_agg(org) INTO orgs FROM (
      SELECT o.id org FROM old_rows o FULL JOIN new_rows n ON n.id=o.id WHERE o.id IS NULL OR n.id IS NULL OR o.bin IS DISTINCT FROM n.bin
      UNION
      SELECT n.id FROM old_rows o FULL JOIN new_rows n ON n.id=o.id WHERE o.id IS NULL OR n.id IS NULL OR o.bin IS DISTINCT FROM n.bin) u;
  END IF;
  PERFORM public.catalog_projection_bump(orgs);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.catalog_projection_touch_truncate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.catalog_projection_cache_reset();
  RETURN NULL;
END $$;
--> statement-breakpoint
DO $$
DECLARE
  item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('admin_registry_state','catalog_projection_touch_profile'),
    ('manufacturer_profile','catalog_projection_touch_manufacturer'),
    ('organizations','catalog_projection_touch_organization'),
    ('due_diligence_record','catalog_projection_touch_profile_org'),
    ('catalog_visible','catalog_projection_touch_profile_org'),
    ('catalog_projection_section','catalog_projection_touch_profile_org'),
    ('profile_section','catalog_projection_touch_profile_org'),
    ('production_site_identity','catalog_projection_touch_profile_org'),
    ('product_line_identity','catalog_projection_touch_profile_org'),
    ('certificate_identity','catalog_projection_touch_profile_org'),
    ('section_revision','catalog_projection_touch_org'),
    ('main_information','catalog_projection_touch_org'),
    ('production_site','catalog_projection_touch_org'),
    ('product_line','catalog_projection_touch_org'),
    ('certificate','catalog_projection_touch_org'),
    ('equipment_item','catalog_projection_touch_org'),
    ('product_line_certificate','catalog_projection_touch_org'),
    ('equipment_product_line','catalog_projection_touch_org')) t(tab,fn)
  LOOP
    EXECUTE format('CREATE TRIGGER catalog_projection_cache_ins AFTER INSERT ON public.%I REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%I()',item.tab,item.fn);
    EXECUTE format('CREATE TRIGGER catalog_projection_cache_upd AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%I()',item.tab,item.fn);
    EXECUTE format('CREATE TRIGGER catalog_projection_cache_del AFTER DELETE ON public.%I REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.%I()',item.tab,item.fn);
    EXECUTE format('CREATE TRIGGER catalog_projection_cache_trunc AFTER TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.catalog_projection_touch_truncate()',item.tab);
  END LOOP;
END
$$;
--> statement-breakpoint
-- The reader: the cached result of exactly the version and epoch this snapshot sees, otherwise the full check (stored
-- for the next reader when this transaction may write). The result always equals catalog_projection_current(p).
CREATE FUNCTION public.catalog_projection_current_cached(p_profile uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER COST 1000 SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE org uuid; ver bigint; ep bigint; cached boolean; result boolean;
BEGIN
  SELECT p.organization_id INTO org FROM public.manufacturer_profile p WHERE p.id=p_profile;
  IF NOT FOUND THEN RETURN public.catalog_projection_current(p_profile); END IF;
  SELECT coalesce((SELECT v.version FROM public.catalog_projection_input_version v WHERE v.organization_id=org),0) INTO ver;
  SELECT e.epoch INTO ep FROM public.catalog_projection_epoch e WHERE e.singleton;
  SELECT k.valid INTO cached FROM public.catalog_projection_check k
    WHERE k.profile_id=p_profile AND k.organization_id=org AND k.version=ver AND k.epoch=ep;
  IF FOUND THEN RETURN cached; END IF;
  result := public.catalog_projection_current(p_profile);
  BEGIN
    INSERT INTO public.catalog_projection_check(profile_id,organization_id,version,epoch,valid)
      VALUES (p_profile,org,ver,ep,result) ON CONFLICT DO NOTHING;
  EXCEPTION WHEN serialization_failure OR deadlock_detected OR read_only_sql_transaction OR insufficient_privilege OR lock_not_available THEN
    NULL; -- a concurrent reader stored it, or this transaction may not write: the computed result stands.
  END;
  RETURN result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.catalog_projection_bump(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.catalog_projection_cache_reset() FROM PUBLIC;
--> statement-breakpoint
DO $$
DECLARE
  app_role name := coalesce(nullif(current_setting('imbc.release_app_role',true),''),'imbc_app');
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=app_role) THEN
    EXECUTE format('REVOKE ALL ON public.catalog_projection_input_version, public.catalog_projection_epoch, public.catalog_projection_check FROM %I',app_role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.catalog_projection_current_cached(uuid) TO %I',app_role);
  END IF;
END
$$;
