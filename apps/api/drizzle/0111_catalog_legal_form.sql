-- Delta v1.4 (analyst, 01.12.2026; MAN-06, OPR-06): the short legal form (ТОО, АО, ИП…) is a separate catalogue column,
-- the displayed name is the Adata legal name without it. Expand-only (NFR-06): a nullable column and the same function
-- signature. The previous application sends no `legal_form` key: jsonb_to_record gives NULL and its rows keep working.
-- Existing rows are recomputed by the migrator after the migrations (catalog-display-names.ts), not here: the parser
-- lives in @imbc/contracts and is shared with the projection writer.
-- A rollout that applies several migrations in one transaction may hold deferred trigger events of catalog_visible
-- (for example the 0102 UPDATE); ALTER TABLE refuses a table with pending events. Fire exactly the deferred constraint
-- triggers of this table now and return them to DEFERRED afterwards; nothing else changes its timing.
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT DISTINCT k.conname FROM pg_trigger t JOIN pg_constraint k ON k.oid=t.tgconstraint
  WHERE t.tgrelid='public.catalog_visible'::regclass AND t.tgdeferrable AND t.tginitdeferred AND k.connamespace='public'::regnamespace LOOP
  EXECUTE format('SET CONSTRAINTS public.%I IMMEDIATE', c.conname);
 END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE catalog_visible ADD COLUMN IF NOT EXISTS legal_form text;
--> statement-breakpoint
DO $$
DECLARE c record;
BEGIN
 FOR c IN SELECT DISTINCT k.conname FROM pg_trigger t JOIN pg_constraint k ON k.oid=t.tgconstraint
  WHERE t.tgrelid='public.catalog_visible'::regclass AND t.tgdeferrable AND t.tginitdeferred AND k.connamespace='public'::regnamespace LOOP
  EXECUTE format('SET CONSTRAINTS public.%I DEFERRED', c.conname);
 END LOOP;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION catalog_replace_projection(p_profile uuid,p_org uuid,p_header jsonb,p_map jsonb,p_regions jsonb) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM 1 FROM manufacturer_profile WHERE id=p_profile AND organization_id=p_org FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'catalog profile scope mismatch' USING ERRCODE='23514'; END IF;
 INSERT INTO catalog_visible(profile_id,organization_id,bin,name_en,name_ru,name_normalized,legal_form,region,commodity_groups,commodity_types,tnved_codes,kpved_codes,oked_codes,
 certificate_types,certificates_valid_until,main_tnved,headcount_total,site_surveyed,unified_register,works_with_count,update_status,pending_changes,verified_at,card,refreshed_at,projection_version)
 SELECT p_profile,p_org,h.bin,h.name_en,h.name_ru,h.name_normalized,nullif(btrim(h.legal_form),''),h.region,h.commodity_groups,h.commodity_types,h.tnved_codes,h.kpved_codes,h.oked_codes,
 h.certificate_types,h.certificates_valid_until,h.main_tnved,h.headcount_total,h.site_surveyed,h.unified_register,works_with_major_count(p_profile),h.update_status,
 h.pending_changes,h.verified_at,h.card,clock_timestamp(),2 FROM jsonb_to_record(p_header) AS h(bin text,name_en text,name_ru text,name_normalized text,legal_form text,region text,
 commodity_groups commodity_group[],commodity_types text[],tnved_codes text[],kpved_codes text[],oked_codes text[],certificate_types text[],certificates_valid_until jsonb,
 main_tnved text,headcount_total bigint,site_surveyed boolean,unified_register boolean,update_status update_status,pending_changes boolean,verified_at timestamptz,card jsonb)
 ON CONFLICT(profile_id) DO UPDATE SET organization_id=excluded.organization_id,bin=excluded.bin,name_en=excluded.name_en,name_ru=excluded.name_ru,name_normalized=excluded.name_normalized,
 legal_form=excluded.legal_form,
 region=excluded.region,commodity_groups=excluded.commodity_groups,commodity_types=excluded.commodity_types,tnved_codes=excluded.tnved_codes,kpved_codes=excluded.kpved_codes,
 oked_codes=excluded.oked_codes,certificate_types=excluded.certificate_types,certificates_valid_until=excluded.certificates_valid_until,main_tnved=excluded.main_tnved,
 headcount_total=excluded.headcount_total,site_surveyed=excluded.site_surveyed,unified_register=excluded.unified_register,works_with_count=excluded.works_with_count,
 update_status=excluded.update_status,pending_changes=excluded.pending_changes,verified_at=excluded.verified_at,card=excluded.card,refreshed_at=excluded.refreshed_at,projection_version=2;
 DELETE FROM catalog_projection_section WHERE profile_id=p_profile;
 INSERT INTO catalog_projection_section SELECT p_profile,p_org,s.kind,s.id,m.value::uuid FROM jsonb_each_text(p_map) m
 JOIN profile_section s ON s.profile_id=p_profile AND s.organization_id=p_org AND s.kind::text=m.key;
 DELETE FROM catalog_profile_facet WHERE profile_id=p_profile;
 INSERT INTO catalog_profile_facet SELECT p_profile,p_org,'region',value FROM jsonb_array_elements_text(p_regions);
 IF NOT catalog_projection_graph_valid(p_profile) THEN RAISE EXCEPTION 'catalog source map mismatch' USING ERRCODE='23514'; END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION catalog_replace_projection(uuid,uuid,jsonb,jsonb,jsonb) FROM PUBLIC;
