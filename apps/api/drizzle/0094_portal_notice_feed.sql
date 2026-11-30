-- Personal notices of the approved portal design (28.11.2026): event text and object, filters, "mark as unread",
-- and in-app copies of NOT-06, NOT-10, NOT-11, NOT-12, NOT-15, NOT-16 and NOT-17 (section 8.2); administrator and
-- director events of the prototype that need no new email (registration, Pull API keys, LPS status, critical audit).
-- Expand only (NFR-06): the previous release reads portal_notice_page and parses its thirteen events strictly, so that
-- function now returns only those events. The context of a notice is read at request time and never stored:
-- the stream still holds no email, business title, filename, note or body.
CREATE OR REPLACE FUNCTION public.portal_notice_page(a uuid,o uuid,sid uuid,proof text,lim integer,offst integer) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.role=public.portal_notice_actor(a,o,sid,proof);v jsonb;
BEGIN
 IF r IS NULL OR lim NOT BETWEEN 1 AND 100 OR offst NOT BETWEEN 0 AND 2000000 THEN RETURN NULL; END IF;
 WITH live AS MATERIALIZED (SELECT n.*,public.portal_notice_destination(n) dest FROM public.portal_notice n WHERE n.user_id=a AND n.org_id=o AND n.role=r
   AND n.event=ANY(ARRAY['incoming','reply','exportReady','subscription','review','assignment','reviewResult','diligence','programme','news','forecast','standard','account'])),
 page AS (SELECT * FROM live WHERE dest IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT lim OFFSET offst)
 SELECT jsonb_build_object('unread',(SELECT count(*)::int FROM live WHERE dest IS NOT NULL AND read_at IS NULL),'total',(SELECT count(*)::int FROM live WHERE dest IS NOT NULL),
 'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'category',category,'event',event,'createdAt',created_at,'read',read_at IS NOT NULL,'emailDelivered',mail_id IS NOT NULL,'destination',dest) ORDER BY created_at DESC,id DESC) FROM page),'[]'::jsonb)) INTO v; RETURN v;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_notice_destination(n public.portal_notice) RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE home text;
BEGIN
 IF n.role='manufacturer' AND n.event IN ('programme','forecast','standard') AND NOT public.portal_notice_manufacturer_allowed(n.user_id,n.org_id) THEN RETURN NULL; END IF;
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
 ELSIF n.event='surveyed' AND n.role='operator' THEN
  -- NOT-11 links the company page; it opens only while the profile is in the operators' projection.
  IF EXISTS(SELECT FROM public.catalog_visible c WHERE c.profile_id=n.target_id AND c.site_surveyed AND public.catalog_projection_current(c.profile_id)) THEN RETURN '/companies/'||n.target_id; END IF; RETURN NULL;
 ELSIF n.event='programme' AND n.role='director' THEN RETURN '/dashboard';
 ELSIF n.event='programme' AND n.role='manufacturer' THEN RETURN '/manufacturer/development';
 ELSIF n.event='localization' AND n.role='director' THEN
  IF EXISTS(SELECT FROM public.lps_entry p JOIN public.lps_company co ON co.id=p.lps_company_id AND co.deleted_at IS NULL WHERE p.id=n.target_id AND p.deleted_at IS NULL) THEN RETURN '/lps'; END IF; RETURN NULL;
 ELSIF n.event='critical' AND n.role='director' THEN RETURN '/admin/audit';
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
--> statement-breakpoint
-- An in-app copy of an email that was really sent: the journal row is the proof and the "Email" mark of the notice.
CREATE FUNCTION public.portal_notice_emit_mailed(a uuid,want public.role,c text,e text,k text,target uuid,mail uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO public.portal_notice(user_id,org_id,role,category,event,dedup_key,target_id,mail_id)
 SELECT u.id,u.organization_id,u.role,c,e,k,target,mail FROM public.user_accounts u
 LEFT JOIN public.portal_notice_preference p ON p.user_id=u.id AND p.org_id=u.organization_id AND p.role=u.role AND p.category=c
 WHERE u.id=a AND u.role=want AND u.state='active' AND coalesce(p.in_app,true)
 ON CONFLICT(user_id,dedup_key) DO NOTHING
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_notice_delivered() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.user_account_id IS NULL OR NEW.related_object_id IS NULL THEN RETURN NULL;END IF;
 IF NEW.rule_code IN ('NOT-08','NOT-14') AND NEW.related_object_type='portal_inquiry_message' THEN
  UPDATE public.portal_notice SET mail_id=NEW.id WHERE user_id=NEW.user_account_id AND dedup_key='inquiry:'||NEW.related_object_id AND mail_id IS NULL;
 ELSIF NEW.rule_code='NOT-09' AND NEW.related_object_type='export_file' THEN
  UPDATE public.portal_notice n SET mail_id=NEW.id FROM public.subscription_run r WHERE r.export_file_id=NEW.related_object_id AND n.user_id=NEW.user_account_id AND n.dedup_key='subscription:'||r.id AND n.mail_id IS NULL;
 ELSIF NEW.rule_code='NOT-05' AND NEW.related_object_type='review_assignment' THEN
  UPDATE public.portal_notice SET mail_id=NEW.id WHERE user_id=NEW.user_account_id AND dedup_key='review-result:'||NEW.related_object_id AND mail_id IS NULL;
 ELSIF NEW.rule_code='NOT-06' AND NEW.related_object_type='certificate_expiry_batch' THEN
  PERFORM public.portal_notice_emit_mailed(NEW.user_account_id,'manufacturer','reviews','certificate','certificate:'||NEW.related_object_id,NEW.related_object_id,NEW.id);
 ELSIF NEW.rule_code IN ('NOT-12','NOT-15','NOT-16') AND NEW.related_object_type='quarterly_notice' THEN
  PERFORM public.portal_notice_emit_mailed(NEW.user_account_id,'manufacturer','reviews','freshness','freshness:'||NEW.related_object_id,NEW.related_object_id,NEW.id);
 ELSIF NEW.rule_code='NOT-10' AND NEW.related_object_type='review_assignment' THEN
  PERFORM public.portal_notice_emit_mailed(NEW.user_account_id,'expert','reviews','unlocked','unlocked:'||NEW.related_object_id,NEW.related_object_id,NEW.id);
 ELSIF NEW.rule_code='NOT-11' AND NEW.related_object_type='site_survey_notice' THEN
  PERFORM public.portal_notice_emit_mailed(NEW.user_account_id,'operator','publications','surveyed','surveyed:'||NEW.related_object_id,
   (SELECT s.profile_id FROM public.site_survey_notice_outbox s WHERE s.id=NEW.related_object_id),NEW.id);
 ELSIF NEW.rule_code='NOT-17' AND NEW.related_object_type='export_subscription_pause_warning' THEN
  PERFORM public.portal_notice_emit_mailed(NEW.user_account_id,'operator','exports','subscriptionPause','pause:'||NEW.related_object_id,NEW.related_object_id,NEW.id);
 END IF; RETURN NULL;
END $$;
--> statement-breakpoint
-- The director learns of a changed status of a localization project (prototype: "Изменился статус проекта по локализации").
CREATE FUNCTION public.portal_notice_lps_status() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid;
BEGIN
 IF NEW.deleted_at IS NULL AND NEW.status_id IS DISTINCT FROM OLD.status_id THEN
  FOR a IN SELECT id FROM public.user_accounts WHERE role='director' AND state='active' AND id IS DISTINCT FROM NEW.updated_by
  LOOP PERFORM public.portal_notice_emit(a,'programme','localization','lps:'||NEW.id||':'||NEW.status_id::text||':'||NEW.updated_at::text,NEW.id); END LOOP;
 END IF; RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_notice_lps AFTER UPDATE OF status_id ON public.lps_entry FOR EACH ROW EXECUTE FUNCTION public.portal_notice_lps_status();
--> statement-breakpoint
-- Administrators: manufacturer registered, Pull API key issued or revoked (the invitation, block and NDA stay in 0077).
-- Director: a failed operation, a blocked account, a revoked key or a sign-in lock, as on the administrator's overview;
-- denials are not copied, every refused request is audited and would flood the stream.
CREATE FUNCTION public.portal_notice_audit_events() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid;
BEGIN
 IF NEW.outcome='ok' AND NEW.action IN ('registration.created','pull_api.issued','pull_api.revoked') THEN
  FOR a IN SELECT id FROM public.user_accounts WHERE role='administrator' AND state='active' AND id IS DISTINCT FROM NEW.user_id
  LOOP PERFORM public.portal_notice_emit(a,'accounts','account',NEW.action||':'||NEW.id,NULL); END LOOP;
 END IF;
 IF NEW.outcome='failed' OR (NEW.outcome='ok' AND NEW.action IN ('account.blocked','pull_api.revoked','auth.locked_out')) THEN
  FOR a IN SELECT id FROM public.user_accounts WHERE role='director' AND state='active' AND id IS DISTINCT FROM NEW.user_id
  LOOP PERFORM public.portal_notice_emit(a,'accounts','critical','critical:'||NEW.id,NULL); END LOOP;
 END IF; RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_notice_audit_events AFTER INSERT ON public.audit_entries FOR EACH ROW
 WHEN (NEW.outcome='failed' OR (NEW.outcome='ok' AND NEW.action IN ('registration.created','pull_api.issued','pull_api.revoked','account.blocked','auth.locked_out')))
 EXECUTE FUNCTION public.portal_notice_audit_events();
--> statement-breakpoint
-- What the recipient may already see on the linked screen: request number and subject, company, file or key name.
-- Called only for notices whose destination is open to the recipient.
CREATE FUNCTION public.portal_notice_context(n public.portal_notice,lang text) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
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
  RETURN (SELECT jsonb_build_object('subject',p.product_label) FROM public.technical_requirements_file doc JOIN public.technical_requirements_product p ON p.id=doc.technical_requirements_product_id WHERE doc.id=n.target_id);
 ELSIF n.event='certificate' THEN
  RETURN (SELECT jsonb_build_object('count',jsonb_array_length(b.snapshots)) FROM public.certificate_expiry_batch b WHERE b.id=n.target_id);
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
--> statement-breakpoint
-- The page of the portal: tabs (event groups), unread, period in Asia/Almaty days, three sorts, text search.
-- The client turns its own translated event titles into q_events, so a word of a title finds the event in any page.
CREATE FUNCTION public.portal_notice_feed(a uuid,o uuid,sid uuid,proof text,lim integer,offst integer,wanted text[],unread_only boolean,since date,until date,sorting text,q text,q_events text[],lang text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.role=public.portal_notice_actor(a,o,sid,proof);v jsonb;needle text=nullif(btrim(coalesce(q,'')),'');
BEGIN
 IF r IS NULL OR lim NOT BETWEEN 1 AND 100 OR offst NOT BETWEEN 0 AND 2000000 OR sorting NOT IN ('recent','oldest','unread') OR length(coalesce(q,''))>200 OR lang NOT IN ('kk','ru','en') THEN RETURN NULL; END IF;
 needle='%'||replace(replace(replace(needle,'\','\\'),'%','\%'),'_','\_')||'%';
 WITH live AS MATERIALIZED (SELECT n.id,n.category,n.event,n.created_at,n.read_at,n.mail_id,public.portal_notice_destination(n) dest,
   CASE WHEN needle IS NOT NULL THEN public.portal_notice_context(n,lang) END ctx FROM public.portal_notice n WHERE n.user_id=a AND n.org_id=o AND n.role=r),
 visible AS MATERIALIZED (SELECT * FROM live WHERE dest IS NOT NULL),
 filtered AS MATERIALIZED (SELECT * FROM visible WHERE (wanted IS NULL OR event=ANY(wanted)) AND (NOT coalesce(unread_only,false) OR read_at IS NULL)
   AND (since IS NULL OR (created_at AT TIME ZONE 'Asia/Almaty')::date>=since) AND (until IS NULL OR (created_at AT TIME ZONE 'Asia/Almaty')::date<=until)
   AND (needle IS NULL OR event=ANY(coalesce(q_events,ARRAY[]::text[])) OR concat_ws(' ',ctx->>'subject',ctx->>'reference',ctx->>'detail',ctx->'titles'->>lang) ILIKE needle)),
 ordered AS (SELECT f.*,row_number() OVER (ORDER BY CASE WHEN sorting='unread' THEN f.read_at IS NULL END DESC NULLS LAST,
   CASE WHEN sorting='oldest' THEN f.created_at END ASC,CASE WHEN sorting='oldest' THEN f.id END ASC,f.created_at DESC,f.id DESC) nr FROM filtered f),
 page AS (SELECT * FROM ordered ORDER BY nr LIMIT lim OFFSET offst),
 shown AS (SELECT p.*,public.portal_notice_context(x,lang) context FROM page p JOIN public.portal_notice x ON x.id=p.id)
 SELECT jsonb_build_object('unread',(SELECT count(*)::int FROM visible WHERE read_at IS NULL),'total',(SELECT count(*)::int FROM filtered),
 'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'category',category,'event',event,'createdAt',created_at,'read',read_at IS NOT NULL,'emailDelivered',mail_id IS NOT NULL,'destination',dest,
   'kind',context->>'kind','subject',context->>'subject','reference',context->>'reference','detail',context->>'detail',
   'titles',CASE WHEN jsonb_typeof(context->'titles')='object' THEN context->'titles' END,'count',(context->>'count')::int) ORDER BY nr) FROM shown),'[]'::jsonb)) INTO v; RETURN v;
END $$;
--> statement-breakpoint
-- "Отметить как прочитанное / непрочитанное" of the prototype. The mark stays personal.
CREATE FUNCTION public.portal_notice_set_read(a uuid,o uuid,sid uuid,proof text,wanted uuid,state boolean) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.role=public.portal_notice_actor(a,o,sid,proof);
BEGIN IF r IS NULL OR wanted IS NULL OR state IS NULL THEN RETURN false; END IF;
 UPDATE public.portal_notice n SET read_at=CASE WHEN state THEN coalesce(n.read_at,clock_timestamp()) END WHERE n.user_id=a AND n.org_id=o AND n.role=r AND n.id=wanted AND public.portal_notice_destination(n) IS NOT NULL;
 RETURN FOUND;END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_notice_emit_mailed(uuid,public.role,text,text,text,uuid,uuid),public.portal_notice_lps_status(),public.portal_notice_audit_events(),
 public.portal_notice_context(public.portal_notice,text),public.portal_notice_feed(uuid,uuid,uuid,text,integer,integer,text[],boolean,date,date,text,text,text[],text),
 public.portal_notice_set_read(uuid,uuid,uuid,text,uuid,boolean) FROM PUBLIC;
