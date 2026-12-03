-- QA 02.12.2026 (P1-04, P1-12 N5/N6/N10). Expand only (NFR-06): function bodies are replaced with unchanged
-- signatures and two AFTER INSERT triggers are added; no table or column changes. The previous release keeps working:
-- it reads the same functions, and portal_notice_page still returns only its thirteen legacy events.
--
-- P1-04 / roles-matrix 28.11 «Запросы»: the SME may comment, with files, in an operator-to-manufacturer dialogue before
-- and after the manufacturer's single reply (OPR-29 still limits the manufacturer to one reply and the operator to
-- none). The director stays read-only (IMBC-18). The comment sends no email (no NOT rule); in-app copies go to the
-- operator author and the manufacturer accounts of the company, whose view still hides an anonymous operator (OPR-28).
-- Body of 0105 (attachment scope before the reply limit), only the operator-to-manufacturer guard differs.
CREATE OR REPLACE FUNCTION portal_inquiry_append(a uuid,o uuid,wanted uuid,k uuid,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o,'inquiry.write'); t public.portal_inquiry; prep jsonb; mid uuid;
 ids uuid[]:=ARRAY(SELECT jsonb_array_elements_text(p->'attachmentIds')::uuid); stamp timestamptz;
BEGIN
 prep:=public.portal_inquiry_prepare(a,o,wanted,k,p);
 IF prep ? 'replay' THEN RETURN NULL; END IF;
 IF prep ? 'legacy' THEN RAISE EXCEPTION 'First response must use R2' USING ERRCODE='PI409'; END IF;
 SELECT * INTO STRICT t FROM public.portal_inquiry WHERE id=wanted;
 IF r=t.recipient AND (t.old_imbc IS NOT NULL OR t.old_manufacturer IS NOT NULL) THEN
  SELECT m.id INTO mid FROM public.portal_inquiry_message m JOIN public.request_operation op ON op.actor_id=a AND op.idempotency_key=k
  WHERE m.inquiry_id=t.id AND m.legacy_reply AND m.sender=a AND m.body=p->>'body' AND op.xmin=pg_current_xact_id()::xid AND op.action IN ('imbc_request.answered','operator_request.replied')
  AND ((op.imbc_request_id=t.old_imbc) OR (op.operator_request_id=t.old_manufacturer));
 END IF;
 IF mid IS NULL THEN
  -- R2's first reply is attached above in the same transaction; all other writes
  -- on an operator-to-manufacturer request must be the manufacturer's first reply or an SME comment.
  IF t.origin='operator' AND t.recipient='manufacturer' AND NOT (r='expert' OR (r='manufacturer' AND NOT t.replied)) THEN
   IF cardinality(ids)>12 THEN RAISE EXCEPTION 'Too many attachments' USING ERRCODE='PI400'; END IF;
   IF (SELECT count(*) FROM public.portal_inquiry_attachment
       WHERE id=ANY(ids) AND owner_id=a AND owner_org=o AND message_id IS NULL)<>cardinality(ids) THEN
    RAISE EXCEPTION 'Attachment unavailable' USING ERRCODE='PI404';
   END IF;
   RAISE EXCEPTION 'Operator request allows one manufacturer reply' USING ERRCODE='PI409';
  END IF;
  stamp:=greatest(clock_timestamp(),t.updated_at+interval '1 microsecond');
  UPDATE public.portal_inquiry SET version=version+1,last_actor=a,updated_at=stamp,changed_xid=pg_current_xact_id(),replied=replied OR r=recipient WHERE id=wanted RETURNING * INTO t;
  INSERT INTO public.portal_inquiry_message(inquiry_id,ordinal,sender,sender_role,body,sent_at) VALUES(wanted,t.version,a,r,p->>'body',stamp) RETURNING id INTO mid;
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
  VALUES(a,o,'inquiry.message_added','inquiry',wanted::text,'ok',jsonb_build_object('messageId',mid,'version',t.version,'attachmentCount',cardinality(ids)));
 END IF;
 PERFORM public.portal_inquiry_bind(a,o,mid,ids);
 INSERT INTO public.portal_inquiry_command VALUES(a,k,jsonb_build_object('append',p,'id',wanted),wanted,mid);
 RETURN CASE WHEN t.old_imbc IS NULL AND t.old_manufacturer IS NULL THEN jsonb_build_object('threadId',wanted,'messageId',mid) END;
END $$;
--> statement-breakpoint
-- Body of 0110, only the operator-to-manufacturer condition admits the SME.
CREATE OR REPLACE FUNCTION portal_inquiry_can_reply(a uuid,o uuid,wanted uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o);
BEGIN
 RETURN NOT public.portal_inquiry_read_only(a) AND public.portal_inquiry_allowed(r,'inquiry.write') AND EXISTS(SELECT 1 FROM public.portal_inquiry t WHERE t.id=wanted AND public.portal_inquiry_visible(t,a,o,r)
 AND (t.origin<>'operator' OR t.recipient<>'manufacturer' OR r='expert' OR (r='manufacturer' AND NOT t.replied)) AND NOT
 (t.old_imbc IS NOT NULL AND EXISTS(SELECT 1 FROM public.imbc_request z WHERE z.id=t.old_imbc AND z.status='closed' AND z.reply IS NULL)));
END $$;
--> statement-breakpoint
-- Body of 0077. Inquiry branch: an SME comment in an operator-to-manufacturer dialogue also reaches the manufacturer
-- accounts of that company (before its reply they are not yet earlier senders).
CREATE OR REPLACE FUNCTION public.portal_notice_capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE t public.portal_inquiry;m public.portal_inquiry_message;a uuid;k text; e text;
BEGIN
 IF TG_TABLE_NAME='portal_inquiry_command' THEN
  SELECT * INTO t FROM public.portal_inquiry WHERE id=NEW.thread_id;
  SELECT * INTO m FROM public.portal_inquiry_message WHERE id=NEW.message_id AND inquiry_id=t.id;
  IF NOT FOUND OR m.sender IS NULL THEN RETURN NULL; END IF;
  k:='inquiry:'||m.id;e:=CASE WHEN m.ordinal=1 THEN 'incoming' ELSE 'reply' END;
  -- A personal reply goes back to its author. An explicitly addressed organization/SME queue may receive the initial message.
  FOR a IN SELECT u.id FROM public.user_accounts u WHERE u.state='active' AND u.id<>m.sender
   AND public.portal_inquiry_visible(t,u.id,u.organization_id,u.role::text)
   AND ( (u.id=t.creator AND m.sender_role<>t.origin) OR
     (m.sender_role=t.origin AND u.role::text=t.recipient) OR
     (m.sender_role='expert' AND t.origin='operator' AND t.recipient='manufacturer' AND u.role='manufacturer') OR
     (m.ordinal>1 AND EXISTS(SELECT 1 FROM public.portal_inquiry_message prev WHERE prev.inquiry_id=t.id AND prev.ordinal<m.ordinal AND prev.sender=u.id)) )
  LOOP PERFORM public.portal_notice_emit(a,'inquiries',e,k,t.id);END LOOP;
 ELSIF TG_TABLE_NAME='portal_export_request' THEN
  IF NEW.state='ready' AND OLD.state<>'ready' THEN PERFORM public.portal_notice_emit(NEW.owner_id,'exports','exportReady','export:'||NEW.id,NEW.id); END IF;
 ELSIF TG_TABLE_NAME='subscription_run' THEN
  IF NEW.result='success' THEN SELECT owner_id INTO a FROM public.export_subscriptions WHERE id=NEW.export_subscription_id;
   PERFORM public.portal_notice_emit(a,'exports','subscription','subscription:'||NEW.id,NEW.export_subscription_id); END IF;
 ELSIF TG_TABLE_NAME='portal_diligence_task' THEN
  IF TG_OP='INSERT' THEN FOR a IN SELECT id FROM public.user_accounts WHERE role='expert' AND state='active' LOOP PERFORM public.portal_notice_emit(a,'reviews','diligence','dd-request:'||NEW.id,NEW.thread_id); END LOOP;
  ELSIF NEW.completed_at IS NOT NULL AND OLD.completed_at IS NULL THEN PERFORM public.portal_notice_emit(NEW.requested_by,'inquiries','diligence','dd-ready:'||NEW.id,NEW.thread_id); END IF;
 ELSIF TG_TABLE_NAME='review_assignment' THEN
  IF NEW.closed_at IS NOT NULL THEN
   IF TG_OP='UPDATE' AND OLD.closed_at IS NULL AND NEW.close_reason='review_result' THEN PERFORM public.portal_notice_emit(NEW.submitted_by,'reviews','reviewResult','review-result:'||NEW.id,NEW.id); END IF;
  ELSIF NEW.expert_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.expert_id IS DISTINCT FROM OLD.expert_id) THEN
   PERFORM public.portal_notice_emit(NEW.expert_id,'reviews','assignment','assignment:'||NEW.id||':'||NEW.assigned_at::text,NEW.id);
  ELSIF TG_OP='INSERT' AND NEW.expert_id IS NULL THEN
   FOR a IN SELECT id FROM public.user_accounts WHERE role='expert' AND state='active' LOOP PERFORM public.portal_notice_emit(a,'reviews','review','review:'||NEW.id,NEW.id); END LOOP;
  END IF;
 ELSIF TG_TABLE_NAME='portal_news_item' THEN
  IF NEW.archived_at IS NULL AND NEW.state='published' AND (TG_OP='INSERT' OR OLD.state<>'published') THEN
   FOR a IN SELECT id FROM public.user_accounts WHERE role IN ('operator','observer') AND state='active' LOOP PERFORM public.portal_notice_emit(a,'publications','news','news:'||NEW.id||':'||NEW.version,NEW.id); END LOOP;
  END IF;
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
-- Body of 0094 with three additions:
-- N10: a Due Diligence request is one notice for the SME — «Новый запрос Due Diligence» (portal_diligence_task);
--      the 'incoming' copy of its thread is not shown (also for notices already stored), so one unread and one link.
-- N5:  a survey request ('sme-survey:' assignment) opens the site-inspection task.
-- N6:  the manufacturer's survey result ('surveyed') opens «Развитие».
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
-- Body of 0104: the survey request notice names the task kind and company; the manufacturer's result notice its outcome.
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
 ELSIF n.event='assignment' AND (n.dedup_key LIKE 'sme-task:%' OR n.dedup_key LIKE 'sme-survey:%') THEN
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
 ELSIF n.event='surveyed' AND n.role='manufacturer' THEN
  RETURN (SELECT jsonb_build_object('kind',s.result::text,'reference',s.visit_started_on::text) FROM public.site_survey_record s WHERE s.id=n.target_id AND s.organization_id=n.org_id);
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
-- N5 (prototype `mfr-survey-send` → PortalNotices.publish('sme','survey')): a new request is a free task in the queue,
-- so every active SME gets one in-app notice, as for an unassigned review. No email: IMBC-20 sends none.
CREATE FUNCTION public.portal_notice_survey_request() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid;
BEGIN
 FOR a IN SELECT id FROM public.user_accounts WHERE role='expert' AND state='active' AND id IS DISTINCT FROM NEW.requested_by
 LOOP PERFORM public.portal_notice_emit(a,'reviews','assignment','sme-survey:'||NEW.id,NEW.id); END LOOP;
 RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_notice_survey_request() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER portal_notice_survey_request AFTER INSERT ON public.site_survey_request FOR EACH ROW EXECUTE FUNCTION public.portal_notice_survey_request();
--> statement-breakpoint
-- N6 (prototype `deliver('manufacturer','survey')`): the SME closes a requested survey with its result — the
-- manufacturer accounts of the company get one in-app notice. No email: NOT-11 is for operators only (NOT-34).
CREATE FUNCTION public.portal_notice_survey_result() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid;
BEGIN
 IF NEW.action='complete' AND NEW.survey_result_id IS NOT NULL THEN
  FOR a IN SELECT u.id FROM public.site_survey_record s JOIN public.user_accounts u ON u.organization_id=s.organization_id AND u.role='manufacturer' AND u.state='active'
   WHERE s.id=NEW.survey_result_id
  LOOP PERFORM public.portal_notice_emit(a,'programme','surveyed','survey-result:'||NEW.survey_result_id,NEW.survey_result_id); END LOOP;
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_notice_survey_result() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER portal_notice_survey_result AFTER INSERT ON public.sme_task_event FOR EACH ROW EXECUTE FUNCTION public.portal_notice_survey_result();
