-- OPR-29 / DATA-05: validate attachment scope before refusing an extra reply.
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
  -- on an operator-to-manufacturer request must be the manufacturer's first reply.
  IF t.origin='operator' AND t.recipient='manufacturer' AND (r<>'manufacturer' OR t.replied) THEN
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
