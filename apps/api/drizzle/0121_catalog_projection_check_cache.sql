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
--
-- Fail-closed rules of the reader (catalog_projection_current_cached):
-- - STABLE: the version, the stored result and, on a miss, the full check all read the calling query's snapshot, the
--   same one catalog_projection_current would read; the stored pair (version, result) is therefore always consistent;
-- - the bodies of the three guard functions are part of the key: once per transaction and epoch the reader compares
--   them (prosrc, volatility, SET options) with the bodies recorded at the last reset; after a redefinition (CREATE OR
--   REPLACE, ALTER, DROP) every call runs the full check and stores nothing until catalog_projection_cache_sync() or
--   _reset() records them again. GRANT/REVOKE on the functions change nothing;
-- - serializable transactions, a missing profile or a missing epoch row always run the full check; read-only
--   transactions use stored results and store nothing;
-- - results are stored without a unique key and without ON CONFLICT: a reader never waits for another transaction's
--   uncommitted result, and no subtransaction is opened per profile. Concurrent misses of one version may store the
--   same answer twice; the reader takes bool_and, the next bump of the organization deletes them.
-- TRUNCATE of an input table and catalog_projection_cache_reset() change the epoch. A data repair with triggers
-- disabled, or a guard that starts reading a new table (which also needs the four triggers), must call
-- catalog_projection_cache_reset(). The release step calls catalog_projection_cache_sync() (catalog-grants.ts): it
-- resets the cache when a guard body changed and otherwise keeps it.
--
-- Expand only (NFR-06): catalog_projection_current keeps its signature and body; the previous application version
-- does not use the cache and is unaffected except for the trigger writes. The application role gets no access to the
-- tables, and a statement trigger refuses their writes by anyone but the owner (the previous version's grant step
-- grants CRUD on all tables): the reader, the writer and the triggers are SECURITY DEFINER.
CREATE TABLE public.catalog_projection_input_version (
  organization_id uuid PRIMARY KEY,
  version bigint NOT NULL CHECK (version > 0)
);
--> statement-breakpoint
CREATE TABLE public.catalog_projection_epoch (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  epoch bigint NOT NULL CHECK (epoch > 0),
  -- The three guard functions as of the last reset: catalog_projection_guard_definition().
  guard_definition text NOT NULL
);
--> statement-breakpoint
CREATE TABLE public.catalog_projection_check (
  profile_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  version bigint NOT NULL,
  epoch bigint NOT NULL,
  valid boolean NOT NULL
);
--> statement-breakpoint
-- No primary key on purpose (see above); a full replica identity keeps DELETE possible under a FOR ALL TABLES publication.
ALTER TABLE public.catalog_projection_check REPLICA IDENTITY FULL;
--> statement-breakpoint
-- The reader looks up all four columns; the bump deletes older versions of an organization.
CREATE INDEX catalog_projection_check_key_idx ON public.catalog_projection_check(organization_id, version, profile_id, epoch);
--> statement-breakpoint
-- The guard functions as they are now: signatures and bodies with volatility and SET options (a missing one drops out).
CREATE FUNCTION public.catalog_projection_guard_definition() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(string_agg(p.oid::regprocedure::text||E'\n'||p.provolatile::text||E'\n'||coalesce(array_to_string(p.proconfig, E'\n'),'')
      ||E'\n'||p.prosrc, E'\n\n' ORDER BY p.oid::regprocedure::text), '')
  FROM pg_catalog.pg_proc p
  WHERE p.oid IN (to_regprocedure('public.catalog_projection_current(uuid)'), to_regprocedure('public.catalog_projection_graph_valid(uuid)'),
    to_regprocedure('public.agar_cdp_verified_graph_valid(uuid)'))
$$;
--> statement-breakpoint
INSERT INTO public.catalog_projection_epoch(singleton,epoch,guard_definition) VALUES (true,1,public.catalog_projection_guard_definition());
--> statement-breakpoint
-- Writes to the cache tables only as their owner (or a role acting as it), i.e. through the SECURITY DEFINER functions.
CREATE FUNCTION public.catalog_projection_cache_owner_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT pg_has_role(current_user, (SELECT c.relowner FROM pg_class c WHERE c.oid=TG_RELID), 'USAGE') THEN
    RAISE EXCEPTION 'the projection guard cache is written only by its owner' USING ERRCODE='42501';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['catalog_projection_input_version','catalog_projection_epoch','catalog_projection_check'] LOOP
    EXECUTE format('CREATE TRIGGER catalog_projection_cache_owner_only BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.catalog_projection_cache_owner_only()',tab);
  END LOOP;
END
$$;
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
  UPDATE public.catalog_projection_epoch SET epoch=epoch+1,guard_definition=public.catalog_projection_guard_definition() WHERE singleton;
  DELETE FROM public.catalog_projection_check;
$$;
--> statement-breakpoint
-- Release step: a guard body changed since the last reset discards every stored result; otherwise nothing changes.
CREATE FUNCTION public.catalog_projection_cache_sync() RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.catalog_projection_epoch e WHERE e.singleton AND e.guard_definition=public.catalog_projection_guard_definition()) THEN
    PERFORM public.catalog_projection_cache_reset();
  END IF;
END $$;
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
-- Stores one result; called by the reader only. Skips a result this transaction already sees stored.
CREATE FUNCTION public.catalog_projection_store(p_profile uuid, p_org uuid, p_version bigint, p_epoch bigint, p_valid boolean)
RETURNS void LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  INSERT INTO public.catalog_projection_check(profile_id,organization_id,version,epoch,valid)
    SELECT p_profile,p_org,p_version,p_epoch,p_valid
    WHERE NOT EXISTS (SELECT 1 FROM public.catalog_projection_check k
      WHERE k.organization_id=p_org AND k.version=p_version AND k.profile_id=p_profile AND k.epoch=p_epoch);
$$;
--> statement-breakpoint
-- The reader: the result stored for exactly the version, epoch and guard bodies this snapshot sees, otherwise the full
-- check (stored for the next reader when this transaction may write). The result always equals catalog_projection_current(p).
CREATE FUNCTION public.catalog_projection_current_cached(p_profile uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER COST 1000 SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s record; result boolean;
BEGIN
  IF current_setting('transaction_isolation')='serializable' THEN RETURN public.catalog_projection_current(p_profile); END IF;
  SELECT p.organization_id AS org, coalesce(v.version,0) AS ver, e.epoch AS ep,
    (SELECT bool_and(k.valid) FROM public.catalog_projection_check k
      WHERE k.organization_id=p.organization_id AND k.version=coalesce(v.version,0) AND k.profile_id=p.id AND k.epoch=e.epoch) AS cached
  INTO s
  FROM public.manufacturer_profile p
  JOIN public.catalog_projection_epoch e ON e.singleton
  LEFT JOIN public.catalog_projection_input_version v ON v.organization_id=p.organization_id
  WHERE p.id=p_profile;
  IF NOT FOUND THEN RETURN public.catalog_projection_current(p_profile); END IF;
  -- The recorded guard bodies, compared once per transaction and epoch (the memo is transaction-local).
  IF current_setting('imbc.catalog_projection_guard_epoch', true) IS DISTINCT FROM s.ep::text THEN
    IF NOT EXISTS (SELECT 1 FROM public.catalog_projection_epoch e WHERE e.singleton AND e.epoch=s.ep
        AND e.guard_definition=public.catalog_projection_guard_definition()) THEN
      RETURN public.catalog_projection_current(p_profile);
    END IF;
    PERFORM set_config('imbc.catalog_projection_guard_epoch', s.ep::text, true);
  END IF;
  IF s.cached IS NOT NULL THEN RETURN s.cached; END IF;
  result := public.catalog_projection_current(p_profile);
  IF result IS NOT NULL AND current_setting('transaction_read_only')='off' THEN
    PERFORM public.catalog_projection_store(p_profile, s.org, s.ver, s.ep, result);
  END IF;
  RETURN result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.catalog_projection_bump(uuid[]) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.catalog_projection_cache_reset() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.catalog_projection_cache_sync() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.catalog_projection_store(uuid,uuid,bigint,bigint,boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.catalog_projection_guard_definition() FROM PUBLIC;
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
