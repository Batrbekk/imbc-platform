-- Wave 2 QA 04.12.2026 (P1-12, N1). Expand only (NFR-06): the body of portal_notice_capture() from 0118 with one
-- condition; same signature, no table, column or trigger changes. The previous release reads the same function.
-- Number may change when branches are merged (parallel branches also start at 0124).
--
-- N1: when an SME takes a free review (review.take / SME queue claim sets expert_id = assigned_by = the SME), the
-- trigger used to add «Вам назначена задача» to the SME's own «Новый профиль на проверку» for the same submission —
-- two unread notices for one event. Only the actually assigned SME of a reused or delegated review gets 'assignment'.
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
  -- 0124 (P1-12): an SME who takes a free review is not told that it was assigned to them (one notice per event);
  -- a reused or someone else's assignment still is.
  ELSIF NEW.expert_id IS NOT NULL AND (TG_OP='INSERT' OR (NEW.expert_id IS DISTINCT FROM OLD.expert_id AND NEW.assigned_by IS DISTINCT FROM NEW.expert_id)) THEN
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
