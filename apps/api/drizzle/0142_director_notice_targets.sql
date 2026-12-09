-- IMBC №3: resolve the object behind a director notification. Existing detail readers enforce scope.
CREATE OR REPLACE FUNCTION public.portal_notice_destination(n public.portal_notice) RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE home text;
BEGIN
 IF n.role='manufacturer' AND n.event IN ('programme','forecast','standard') AND NOT public.portal_notice_manufacturer_allowed(n.user_id,n.org_id) THEN RETURN NULL; END IF;
 IF n.event='incoming' AND n.role='expert' AND EXISTS(SELECT FROM public.portal_diligence_task d WHERE d.thread_id=n.target_id) THEN RETURN NULL; END IF;
 IF n.event IN ('incoming','reply','diligence') THEN
  IF NOT EXISTS(SELECT FROM public.portal_inquiry t WHERE t.id=n.target_id AND public.portal_inquiry_visible(t,n.user_id,n.org_id,n.role::text)) THEN RETURN NULL; END IF;
  home=CASE n.role WHEN 'operator' THEN '/operator/requests' WHEN 'manufacturer' THEN '/manufacturer/requests' WHEN 'expert' THEN '/imbc/requests' END;
  RETURN home||'?inquiry='||n.target_id;
 ELSIF n.event='exportReady' AND n.role='operator' THEN
  IF EXISTS(SELECT FROM public.portal_export_request j WHERE j.owner_id=n.user_id AND j.org_id=n.org_id AND j.id=n.target_id AND j.state='ready' AND j.purged_at IS NULL)
  THEN RETURN '/catalog/subscriptions?tab=history'; END IF; RETURN NULL;
 ELSIF n.event='subscription' AND n.role='operator' THEN
  IF EXISTS(SELECT FROM public.export_subscriptions s WHERE s.id=n.target_id AND s.owner_id=n.user_id AND (s.portal_owner_org IS NULL OR s.portal_owner_org=n.org_id) AND s.deleted_at IS NULL)
  THEN RETURN '/catalog/subscriptions?tab=subscriptions'; END IF; RETURN NULL;
 ELSIF n.event='subscriptionPause' AND n.role='operator' THEN
  IF EXISTS(SELECT FROM public.export_subscription_pause_warning w WHERE w.id=n.target_id AND w.account_id=n.user_id) THEN RETURN '/catalog/subscriptions?tab=subscriptions'; END IF; RETURN NULL;
 ELSIF n.event='assignment' AND n.role='expert' AND n.dedup_key LIKE 'sme-task:%' THEN
  SELECT CASE WHEN e.survey_request_id IS NOT NULL THEN 'site_inspection' WHEN e.agar_record_id IS NOT NULL THEN 'agar_assessment' WHEN e.diligence_task_id IS NOT NULL THEN 'due_diligence' END INTO home
  FROM public.sme_task_event e WHERE e.owner_id=n.user_id AND e.action='assign' AND n.dedup_key='sme-task:'||e.revision::text AND n.target_id=coalesce(e.survey_request_id,e.agar_record_id,e.diligence_task_id)
    AND NOT EXISTS (SELECT 1 FROM public.sme_task_event newer WHERE newer.revision>e.revision AND (newer.survey_request_id=e.survey_request_id OR newer.agar_record_id=e.agar_record_id OR newer.diligence_task_id=e.diligence_task_id));
  RETURN '/reviews?source='||home||'&task='||n.target_id;
 ELSIF n.event='assignment' AND n.role='expert' AND n.dedup_key LIKE 'sme-survey:%' THEN
  IF EXISTS(SELECT FROM public.site_survey_request s WHERE s.id=n.target_id) THEN RETURN '/reviews?source=site_inspection&task='||n.target_id; END IF; RETURN NULL;
 ELSIF n.event IN ('review','assignment') AND n.role='expert' THEN
  IF NOT EXISTS(SELECT FROM public.review_assignment x WHERE x.id=n.target_id AND x.closed_at IS NULL AND (x.expert_id=n.user_id OR (n.event='review' AND x.expert_id IS NULL))) THEN RETURN NULL; END IF;
  SELECT CASE WHEN x.submission_mode='verified_changes' THEN 'profile_changes' ELSE 'initial_profile' END INTO home FROM public.review_assignment x WHERE x.id=n.target_id;
  RETURN '/reviews?source='||home||'&task='||n.target_id;
 ELSIF n.event='unlocked' AND n.role='expert' THEN RETURN '/reviews';
 ELSIF n.event='reviewResult' AND n.role='manufacturer' THEN RETURN '/profile';
 ELSIF n.event='certificate' AND n.role='manufacturer' THEN RETURN '/profile';
 ELSIF n.event='freshness' AND n.role='manufacturer' THEN RETURN '/profile';
 ELSIF n.event='news' AND n.role IN ('operator','observer') THEN
  IF NOT EXISTS(SELECT FROM public.portal_news_item x LEFT JOIN public.catalog_visible c ON c.profile_id=x.profile_id
    WHERE x.id=n.target_id AND x.archived_at IS NULL AND x.state='published' AND (x.profile_id IS NULL OR (c.profile_id IS NOT NULL AND public.catalog_projection_current(c.profile_id)))
    AND (x.trigger_type<>'site' OR c.site_surveyed) AND (x.trigger_type<>'project' OR EXISTS (SELECT FROM public.lps_entry p JOIN public.lps_company co ON co.id=p.lps_company_id AND co.deleted_at IS NULL WHERE 'project:'||p.id::text=x.event_key AND p.deleted_at IS NULL AND p.manufacturer_profile_id IS NOT DISTINCT FROM x.profile_id))) THEN RETURN NULL; END IF;
  RETURN '/news';
 ELSIF n.event='surveyed' AND n.role='manufacturer' THEN
  IF NOT public.portal_notice_manufacturer_allowed(n.user_id,n.org_id) THEN RETURN NULL; END IF;
  IF EXISTS(SELECT FROM public.site_survey_record s WHERE s.id=n.target_id AND s.organization_id=n.org_id) THEN RETURN '/manufacturer/development'; END IF; RETURN NULL;
 ELSIF n.event='surveyed' AND n.role='operator' THEN
  -- NOT-11 links the company page; it opens only while the profile is in the operators' projection.
  IF EXISTS(SELECT FROM public.catalog_visible c WHERE c.profile_id=n.target_id AND c.site_surveyed AND public.catalog_projection_current(c.profile_id)) THEN RETURN '/companies/'||n.target_id; END IF; RETURN NULL;
 ELSIF n.event='programme' AND n.role='director' THEN
  IF EXISTS(SELECT FROM public.agar_cdp_operation op JOIN public.manufacturer_profile mp ON mp.id=op.profile_id
     WHERE 'programme:'||op.id::text=n.dedup_key AND op.profile_id=n.target_id)
  THEN RETURN '/companies/'||n.target_id; END IF; RETURN NULL;
 ELSIF n.event='programme' AND n.role='manufacturer' THEN RETURN '/manufacturer/development';
 ELSIF n.event='localization' AND n.role='director' THEN
  IF EXISTS(SELECT FROM public.lps_entry p JOIN public.lps_company co ON co.id=p.lps_company_id AND co.deleted_at IS NULL WHERE p.id=n.target_id AND p.deleted_at IS NULL) THEN RETURN '/lps#project='||n.target_id; END IF; RETURN NULL;
 ELSIF n.event='critical' AND n.role='director' THEN
  SELECT e.id::text INTO home FROM public.audit_entries e WHERE 'critical:'||e.id::text=n.dedup_key;
  RETURN '/admin/audit#audit='||home;
 ELSIF n.event='account' AND n.role='administrator' THEN RETURN CASE WHEN n.dedup_key LIKE 'pull_api.%' THEN '/admin/system' ELSE '/admin/accounts' END;
 ELSIF n.event='forecast' AND n.role='manufacturer' THEN RETURN '/manufacturer/forecast';
 ELSIF n.event='standard' AND n.role='manufacturer' THEN
  SELECT p.commodity_group_id::text INTO home FROM public.technical_requirements_file doc
    JOIN public.technical_requirements_product p ON p.id=doc.technical_requirements_product_id AND p.organization_id=doc.organization_id AND p.retired_at IS NULL
    JOIN public.dictionary_entry g ON g.id=p.commodity_group_id AND g.retired_at IS NULL
    JOIN LATERAL public.technical_requirements_live_pdf(p.id,p.organization_id) live ON live.id=doc.id
    WHERE doc.id=n.target_id;
  IF home IS NOT NULL THEN RETURN '/technical-requirements?groupId='||home; END IF; RETURN NULL;
 END IF; RETURN NULL;
END $$;
