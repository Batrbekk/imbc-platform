-- LPS-09: the public field projection for observers. No document, private text, organization key, business update date, city, financial field or source metadata.
CREATE VIEW public.lps_observer_open_project WITH (security_barrier=true) AS
 SELECT e.id,c.name company_name,e.scope_description,e.status_id,e.localization_potential,e.planned_launch,
  ARRAY(SELECT DISTINCT loc.region_id FROM public.lps_location loc WHERE loc.lps_entry_id=e.id AND loc.region_id IS NOT NULL ORDER BY loc.region_id) regions,
  ARRAY(SELECT item.commodity_type_id FROM public.lps_entry_commodity item WHERE item.lps_entry_id=e.id ORDER BY item.commodity_type_id) commodity_types,
  CASE WHEN published.profile_id IS NOT NULL AND public.catalog_projection_current(published.profile_id)
    AND (SELECT bool_and(p.effect='allow' AND p.condition='visible_profile') FROM public.policy_rule p
      WHERE p.role='observer' AND p.data_class='a_register' AND p.action='catalog.search')
   THEN published.profile_id END manufacturer_profile_id
 FROM public.lps_entry e JOIN public.lps_company c ON c.id=e.lps_company_id AND c.deleted_at IS NULL
 LEFT JOIN public.catalog_visible published ON published.profile_id=e.manufacturer_profile_id
 WHERE e.deleted_at IS NULL;
--> statement-breakpoint
REVOKE ALL ON public.lps_observer_open_project FROM PUBLIC;
