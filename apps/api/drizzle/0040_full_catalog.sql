-- Additive derived projection only. Actual journal position follows genuine0038/0039 at composition.
ALTER TABLE catalog_visible ADD COLUMN projection_version integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE catalog_visible ADD CONSTRAINT catalog_projection_version_ck CHECK(projection_version IN(1,2));
--> statement-breakpoint
CREATE UNIQUE INDEX catalog_profile_org_uq ON catalog_visible(profile_id,organization_id);
--> statement-breakpoint
ALTER TABLE catalog_visible ADD CONSTRAINT catalog_profile_org_fk FOREIGN KEY(profile_id,organization_id)
 REFERENCES manufacturer_profile(id,organization_id) ON DELETE CASCADE;
--> statement-breakpoint
CREATE UNIQUE INDEX catalog_section_scope_uq ON profile_section(id,profile_id,organization_id,kind);
--> statement-breakpoint
CREATE TABLE catalog_projection_section(
 profile_id uuid NOT NULL,organization_id uuid NOT NULL,kind section_kind NOT NULL,
 profile_section_id uuid NOT NULL,section_revision_id uuid NOT NULL,
 PRIMARY KEY(profile_id,kind),
 CONSTRAINT catalog_map_profile_fk FOREIGN KEY(profile_id,organization_id) REFERENCES catalog_visible(profile_id,organization_id) ON DELETE CASCADE,
 CONSTRAINT catalog_map_section_fk FOREIGN KEY(profile_section_id,profile_id,organization_id,kind) REFERENCES profile_section(id,profile_id,organization_id,kind),
 CONSTRAINT catalog_map_revision_fk FOREIGN KEY(section_revision_id,profile_section_id,organization_id) REFERENCES section_revision(id,profile_section_id,organization_id)
);
--> statement-breakpoint
CREATE TABLE catalog_profile_facet(
 profile_id uuid NOT NULL,organization_id uuid NOT NULL,facet text NOT NULL CHECK(facet='region'),code text NOT NULL CHECK(code<>''),
 PRIMARY KEY(profile_id,facet,code),
 CONSTRAINT catalog_facet_profile_fk FOREIGN KEY(profile_id,organization_id) REFERENCES catalog_visible(profile_id,organization_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX catalog_facet_lookup_idx ON catalog_profile_facet(facet,code,profile_id);
--> statement-breakpoint
CREATE FUNCTION catalog_projection_graph_valid(p_profile uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce(EXISTS(SELECT 1 FROM catalog_visible c JOIN manufacturer_profile p ON p.id=c.profile_id AND p.organization_id=c.organization_id
 WHERE c.profile_id=p_profile AND c.projection_version=2 AND c.verified_at=p.verified_at
 AND c.bin=(SELECT bin FROM organizations WHERE id=p.organization_id)
 AND (SELECT count(*) FROM catalog_projection_section m JOIN profile_section s ON s.id=m.profile_section_id
   AND s.profile_id=m.profile_id AND s.organization_id=m.organization_id AND s.kind=m.kind
   JOIN section_revision r ON r.id=m.section_revision_id AND r.profile_section_id=s.id AND r.organization_id=s.organization_id
   WHERE m.profile_id=c.profile_id AND m.organization_id=c.organization_id AND s.verified_revision_id=r.id AND r.state='verified')=7
 AND c.card->'verifiedRevisionIds'=(SELECT jsonb_object_agg(m.kind::text,m.section_revision_id::text) FROM catalog_projection_section m WHERE m.profile_id=c.profile_id)
 AND agar_cdp_verified_graph_valid(c.profile_id)),false)
$$;
--> statement-breakpoint
CREATE FUNCTION catalog_projection_current(p_profile uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT coalesce(EXISTS(SELECT 1 FROM manufacturer_profile p JOIN due_diligence_record d ON d.profile_id=p.id AND d.organization_id=p.organization_id
 WHERE p.id=p_profile AND p.status='verified' AND p.verified_at IS NOT NULL AND d.result IN('green','amber')
 AND catalog_projection_graph_valid(p.id)),false)
$$;
--> statement-breakpoint
CREATE VIEW catalog_verified_site AS
 SELECT m.profile_id,m.organization_id,s.id AS site_id,s.identity_id,s.region_id,e.code AS region_code,s.city,s.address,s.position_in_list
 FROM catalog_projection_section m JOIN main_information main ON main.section_revision_id=m.section_revision_id AND main.organization_id=m.organization_id
 JOIN production_site s ON s.main_information_id=main.id AND s.organization_id=m.organization_id
 JOIN production_site_identity i ON i.id=s.identity_id AND i.organization_id=s.organization_id AND i.profile_id=m.profile_id
 LEFT JOIN dictionary_entry e ON e.id=s.region_id
 WHERE m.kind='main_information' AND catalog_projection_current(m.profile_id);
--> statement-breakpoint
CREATE VIEW catalog_verified_certificate AS
 SELECT m.profile_id,m.organization_id,b.id AS certificate_id,b.identity_id,b.section_revision_id,b.group,b.certificate_type_id,
 coalesce(e.code,b.custom_type_name) AS type_code,b.custom_type_name,b.not_held,b.number,b.issuing_body,b.issued_on,b.expires_on,
 b.file_object_id,capture.file_version_id,v.version_number,f.purpose,
 item.id AS item_decision_id,item.outcome AS item_outcome,fd.id AS file_decision_id,fd.outcome AS file_outcome,
 coalesce(item.outcome='verified' AND (b.not_held OR (fd.outcome IS DISTINCT FROM 'rejected' AND (fd.outcome='verified' OR profile_review_effective_section_acceptance(profile_review_effective_decision(m.profile_id,m.organization_id,m.section_revision_id),m.section_revision_id,m.profile_id,m.organization_id)) AND v.id IS NOT NULL AND f.data_class='b_manufacturer'
   AND ((b.group='product' AND f.purpose IN('certificate_file','conformity_certificate')) OR (b.group IS DISTINCT FROM 'product' AND f.purpose='certificate_file')))),false) AS verified,
 coalesce(v.storage_verified_at IS NOT NULL AND f.purge_requested_at IS NULL,false) AS content_available
 FROM catalog_projection_section m JOIN certificate b ON b.section_revision_id=m.section_revision_id AND b.organization_id=m.organization_id
 JOIN certificate_identity i ON i.id=b.identity_id AND i.organization_id=b.organization_id AND i.profile_id=m.profile_id
 LEFT JOIN dictionary_entry e ON e.id=b.certificate_type_id
 LEFT JOIN revision_file_version capture ON capture.section_revision_id=b.section_revision_id AND capture.organization_id=b.organization_id AND capture.file_object_id=b.file_object_id
 LEFT JOIN file_version v ON v.id=capture.file_version_id AND v.file_object_id=capture.file_object_id
 LEFT JOIN file_object f ON f.id=b.file_object_id AND f.organization_id=b.organization_id
 LEFT JOIN review_decision item ON item.id=profile_review_effective_decision(m.profile_id,m.organization_id,NULL,b.id,NULL,NULL)
 LEFT JOIN review_decision fd ON fd.id=profile_review_effective_decision(m.profile_id,m.organization_id,NULL,NULL,NULL,capture.file_version_id)
 WHERE m.kind='certificates' AND catalog_projection_current(m.profile_id);
--> statement-breakpoint
CREATE FUNCTION catalog_projection_final_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE pid uuid; version integer;
BEGIN
 pid=CASE WHEN TG_OP='DELETE' THEN OLD.profile_id ELSE NEW.profile_id END;
 SELECT projection_version INTO version FROM catalog_visible WHERE profile_id=pid;
 IF version IS NULL OR version=1 THEN RETURN NULL; END IF;
 IF NOT catalog_projection_graph_valid(pid) THEN RAISE EXCEPTION 'catalog v2 requires exact seven current verified sections' USING ERRCODE='23514'; END IF;
 IF EXISTS((SELECT code FROM catalog_profile_facet WHERE profile_id=pid AND facet='region'
   EXCEPT SELECT DISTINCT e.code FROM catalog_projection_section m JOIN main_information main ON main.section_revision_id=m.section_revision_id AND main.organization_id=m.organization_id
   JOIN production_site s ON s.main_information_id=main.id AND s.organization_id=main.organization_id JOIN dictionary_entry e ON e.id=s.region_id
   WHERE m.profile_id=pid AND m.kind='main_information' AND e.code<>'')
   UNION ALL (SELECT DISTINCT e.code FROM catalog_projection_section m JOIN main_information main ON main.section_revision_id=m.section_revision_id AND main.organization_id=m.organization_id
   JOIN production_site s ON s.main_information_id=main.id AND s.organization_id=main.organization_id JOIN dictionary_entry e ON e.id=s.region_id
   WHERE m.profile_id=pid AND m.kind='main_information' AND e.code<>''
   EXCEPT SELECT code FROM catalog_profile_facet WHERE profile_id=pid AND facet='region'))
 THEN RAISE EXCEPTION 'catalog region facets must equal all verified Main sites' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER catalog_header_final AFTER INSERT OR UPDATE ON catalog_visible DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION catalog_projection_final_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER catalog_map_final AFTER INSERT OR UPDATE OR DELETE ON catalog_projection_section DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION catalog_projection_final_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER catalog_facet_final AFTER INSERT OR UPDATE OR DELETE ON catalog_profile_facet DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION catalog_projection_final_guard();
--> statement-breakpoint
-- The sole runtime full writer holds the existing profile lock. Other accepted hooks retain column-scoped scalar updates.
CREATE FUNCTION catalog_replace_projection(p_profile uuid,p_org uuid,p_header jsonb,p_map jsonb,p_regions jsonb) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 PERFORM 1 FROM manufacturer_profile WHERE id=p_profile AND organization_id=p_org FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'catalog profile scope mismatch' USING ERRCODE='23514'; END IF;
 INSERT INTO catalog_visible(profile_id,organization_id,bin,name_en,name_ru,name_normalized,region,commodity_groups,commodity_types,tnved_codes,kpved_codes,oked_codes,
 certificate_types,certificates_valid_until,main_tnved,headcount_total,site_surveyed,unified_register,works_with_count,update_status,pending_changes,verified_at,card,refreshed_at,projection_version)
 SELECT p_profile,p_org,h.bin,h.name_en,h.name_ru,h.name_normalized,h.region,h.commodity_groups,h.commodity_types,h.tnved_codes,h.kpved_codes,h.oked_codes,
 h.certificate_types,h.certificates_valid_until,h.main_tnved,h.headcount_total,h.site_surveyed,h.unified_register,works_with_major_count(p_profile),h.update_status,
 h.pending_changes,h.verified_at,h.card,clock_timestamp(),2 FROM jsonb_to_record(p_header) AS h(bin text,name_en text,name_ru text,name_normalized text,region text,
 commodity_groups commodity_group[],commodity_types text[],tnved_codes text[],kpved_codes text[],oked_codes text[],certificate_types text[],certificates_valid_until jsonb,
 main_tnved text,headcount_total bigint,site_surveyed boolean,unified_register boolean,update_status update_status,pending_changes boolean,verified_at timestamptz,card jsonb)
 ON CONFLICT(profile_id) DO UPDATE SET organization_id=excluded.organization_id,bin=excluded.bin,name_en=excluded.name_en,name_ru=excluded.name_ru,name_normalized=excluded.name_normalized,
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
--> statement-breakpoint
ALTER TABLE api_access ADD COLUMN expires_at timestamptz;
--> statement-breakpoint
CREATE UNIQUE INDEX api_access_active_org_uq ON api_access(organization_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE FUNCTION catalog_policy_serialization() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(19761118,40);
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER catalog_policy_serialization BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON policy_rule
 FOR EACH STATEMENT EXECUTE FUNCTION catalog_policy_serialization();
--> statement-breakpoint
CREATE FUNCTION catalog_acquire_policy_snapshot_lock() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT pg_advisory_lock_shared(19761118,40)
$$;
--> statement-breakpoint
CREATE FUNCTION catalog_release_policy_snapshot_lock() RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT pg_advisory_unlock_shared(19761118,40)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION catalog_acquire_policy_snapshot_lock(),catalog_release_policy_snapshot_lock() FROM PUBLIC;

