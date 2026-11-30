-- Distinguish STR and KTRE publications, and carry the actual earliest certificate deadline.
CREATE OR REPLACE FUNCTION public.portal_notice_context(n public.portal_notice,lang text) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.portal_inquiry;other text;mf text;op text;v jsonb;k text;
BEGIN
 IF n.event IN ('incoming','reply','diligence') THEN
  SELECT * INTO t FROM public.portal_inquiry x WHERE x.id=n.target_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  other=CASE WHEN n.role::text IN (t.origin,t.recipient) THEN CASE WHEN t.origin=n.role::text THEN t.recipient ELSE t.origin END ELSE 'manufacturer' END;
  SELECT name INTO mf FROM public.organizations WHERE id=t.manufacturer_org;
  SELECT name INTO op FROM public.organizations WHERE id=t.operator_org;
  RETURN jsonb_build_object('reference',(CASE WHEN t.origin='manufacturer' THEN 'MFR-REQ-' ELSE 'REQ-' END)||(CASE WHEN t.number<10000 THEN lpad(t.number::text,4,'0') ELSE t.number::text END),
   'detail',t.subject,
   'subject',CASE WHEN n.role='manufacturer' THEN CASE WHEN other='expert' THEN 'IMBC' WHEN NOT t.anonymous THEN op END
     ELSE coalesce(mf,CASE WHEN other='expert' THEN 'IMBC' ELSE op END) END);
 ELSIF n.event='exportReady' THEN
  RETURN (SELECT jsonb_build_object('subject',j.name,'reference',upper(j.format::text)) FROM public.portal_export_request j WHERE j.id=n.target_id AND j.owner_id=n.user_id);
 ELSIF n.event='subscription' THEN
  RETURN (SELECT jsonb_build_object('subject',s.name,'reference',upper(s.format::text)) FROM public.export_subscriptions s WHERE s.id=n.target_id AND s.owner_id=n.user_id);
 ELSIF n.event='assignment' AND n.dedup_key LIKE 'sme-task:%' THEN
  SELECT CASE WHEN r.id IS NOT NULL THEN 'site_inspection' WHEN g.id IS NOT NULL THEN 'agar_assessment' WHEN d.id IS NOT NULL THEN 'due_diligence' END,o.name INTO k,mf
  FROM (SELECT n.target_id id) x LEFT JOIN public.site_survey_request r ON r.id=x.id LEFT JOIN public.agar_cdp_record g ON g.id=x.id LEFT JOIN public.portal_diligence_task d ON d.id=x.id
  LEFT JOIN public.organizations o ON o.id=coalesce(r.organization_id,g.organization_id,d.organization_id);
  RETURN jsonb_build_object('kind',k,'subject',mf);
 ELSIF n.event IN ('review','assignment','unlocked','reviewResult') THEN
  SELECT CASE WHEN n.event='reviewResult' THEN CASE WHEN x.submission_mode='verified_changes' THEN 'changes' ELSE (SELECT e.diff->>'status' FROM public.audit_entries e WHERE e.action='review.submit_result' AND e.object_type='review_assignment' AND e.object_id=x.id::text AND e.outcome='ok' LIMIT 1) END
    WHEN x.submission_mode='verified_changes' THEN 'changes' ELSE 'profile' END,
   CASE WHEN n.role<>'manufacturer' THEN o.name END INTO k,mf
  FROM public.review_assignment x JOIN public.organizations o ON o.id=x.organization_id WHERE x.id=n.target_id;
  RETURN jsonb_build_object('kind',k,'subject',mf);
 ELSIF n.event='news' THEN
  RETURN (SELECT jsonb_build_object('titles',x.title_i18n) FROM public.portal_news_item x WHERE x.id=n.target_id);
 ELSIF n.event='programme' THEN
  SELECT op2.action,CASE WHEN n.role='director' THEN o.name END INTO k,mf FROM public.agar_cdp_operation op2 JOIN public.organizations o ON o.id=op2.organization_id
   WHERE 'programme:'||op2.id::text=n.dedup_key;
  RETURN jsonb_build_object('kind',k,'subject',mf);
 ELSIF n.event='standard' THEN
  RETURN (SELECT jsonb_build_object('subject',p.product_label,'kind',doc.kind) FROM public.technical_requirements_file doc JOIN public.technical_requirements_product p ON p.id=doc.technical_requirements_product_id WHERE doc.id=n.target_id);
 ELSIF n.event='certificate' THEN
  RETURN (
   SELECT jsonb_build_object('count',jsonb_array_length(b.snapshots),'reference',(
     SELECT min(s.expires_on)::text
     FROM jsonb_array_elements(b.snapshots) x
     JOIN public.certificate_expiry_schedule s ON s.id=(x->>'scheduleId')::uuid
   )) FROM public.certificate_expiry_batch b WHERE b.id=n.target_id
  );
 ELSIF n.event='freshness' THEN
  RETURN (SELECT jsonb_build_object('kind',q.kind) FROM public.quarterly_notice_outbox q WHERE q.id=n.target_id);
 ELSIF n.event='surveyed' THEN
  RETURN (SELECT jsonb_build_object('subject',CASE WHEN lang='en' THEN c.name_en ELSE c.name_ru END) FROM public.catalog_visible c WHERE c.profile_id=n.target_id);
 ELSIF n.event='localization' THEN
  RETURN (SELECT jsonb_build_object('subject',co.name) FROM public.lps_entry p JOIN public.lps_company co ON co.id=p.lps_company_id WHERE p.id=n.target_id);
 ELSIF n.event IN ('account','critical') THEN
  SELECT CASE WHEN n.event='critical' AND e.outcome='failed' THEN 'failed' ELSE e.action END,
   CASE e.object_type WHEN 'account' THEN (SELECT u.full_name FROM public.user_accounts u WHERE u.id::text=e.object_id)
    WHEN 'organization' THEN (SELECT g.name FROM public.organizations g WHERE g.id::text=e.object_id)
    WHEN 'api_access' THEN (SELECT g.name FROM public.api_access x JOIN public.organizations g ON g.id=x.organization_id WHERE x.id::text=e.object_id) END INTO k,mf
  FROM public.audit_entries e WHERE e.id::text=split_part(n.dedup_key,':',2);
  RETURN jsonb_build_object('kind',CASE WHEN n.event='account' THEN coalesce(k,split_part(n.dedup_key,':',1)) ELSE k END,'subject',mf);
 END IF;
 RETURN NULL;
END $$;
