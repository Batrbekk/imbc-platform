-- Keep survey preferences and digest delivery independent of the news opt-in.
ALTER TABLE public.portal_notice_preference DROP CONSTRAINT portal_notice_pref_ck,
 ADD CONSTRAINT portal_notice_pref_ck CHECK (version>0 AND (category IN ('inquiries','exports','reviews','programme','publications','accounts') OR (role='operator' AND category='news')));
--> statement-breakpoint
INSERT INTO public.portal_notice_preference(user_id,org_id,role,category,in_app,email)
 SELECT user_id,org_id,role,'news',in_app,email FROM public.portal_notice_preference WHERE role='operator' AND category='publications';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_notice_channels(r public.role) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE r WHEN 'operator' THEN ARRAY['inquiries','exports','publications','news'] WHEN 'manufacturer' THEN ARRAY['inquiries','reviews','programme','publications'] WHEN 'expert' THEN ARRAY['inquiries','reviews'] WHEN 'administrator' THEN ARRAY['accounts'] WHEN 'director' THEN ARRAY['programme'] ELSE ARRAY['publications'] END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION portal_inquiry_notice_capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t public.portal_inquiry; m public.portal_inquiry_message; code text; rev uuid; audience jsonb:='[]';
BEGIN
 SELECT * INTO STRICT t FROM public.portal_inquiry WHERE id=NEW.thread_id;
 IF t.old_imbc IS NOT NULL OR t.old_manufacturer IS NOT NULL THEN RETURN NEW; END IF;
 SELECT * INTO STRICT m FROM public.portal_inquiry_message WHERE id=NEW.message_id AND inquiry_id=t.id AND sender=NEW.actor;
 IF t.origin='manufacturer' AND t.recipient='expert' AND m.ordinal>1 AND m.sender_role='expert' AND m.sender<>t.creator THEN code:='NOT-08';
 ELSIF t.origin<>'operator' THEN RETURN NEW;
 ELSIF m.ordinal=1 THEN code:=CASE t.recipient WHEN 'expert' THEN 'NOT-07' WHEN 'manufacturer' THEN 'NOT-13' END;
 ELSIF m.sender_role=t.recipient AND NOT EXISTS (SELECT 1 FROM public.portal_inquiry_message x WHERE x.inquiry_id=t.id AND x.ordinal<m.ordinal AND x.sender_role=t.recipient)
 THEN code:=CASE t.recipient WHEN 'expert' THEN 'NOT-08' WHEN 'manufacturer' THEN 'NOT-14' END;
 END IF;
 IF code IS NULL THEN RETURN NEW; END IF;
 IF code='NOT-13' THEN
   -- The same precedence as profileCandidateRevisions: working, pending, matching review candidate, verified.
   SELECT coalesce(s.working_revision_id,s.pending_revision_id,(SELECT mapp.section_revision_id FROM public.profile_section_candidate c
    JOIN public.review_assignment_section mapp ON mapp.review_assignment_id=c.review_assignment_id AND mapp.profile_section_id=c.profile_section_id
      AND mapp.section_revision_id=c.section_revision_id AND mapp.organization_id=c.organization_id
    WHERE c.profile_section_id=s.id AND c.organization_id=s.organization_id AND mapp.profile_id=s.profile_id),s.verified_revision_id)
   INTO rev FROM public.profile_section s WHERE s.profile_id=t.profile_id AND s.organization_id=t.manufacturer_org AND s.kind='contacts';
   SELECT coalesce(jsonb_agg(jsonb_build_object('contactId',c.id,'email',nullif(btrim(c.email),''),
    'languageAccountId',(SELECT a.id FROM public.user_accounts a WHERE a.organization_id=t.manufacturer_org AND a.role='manufacturer' ORDER BY a.id LIMIT 1))
    ORDER BY c.position_in_list,c.id),'[]'::jsonb) INTO audience FROM public.contact c WHERE c.section_revision_id=rev AND c.organization_id=t.manufacturer_org;
 END IF;
 INSERT INTO public.portal_inquiry_notice(message_id,rule,contacts) VALUES(m.id,code,audience);
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION portal_inquiry_notice_context(mid uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',n.message_id,'rule',n.rule,'senderId',t.creator,'operatorOrg',t.operator_org,'profileId',t.profile_id,
 'manufacturerOrg',t.manufacturer_org,'contacts',n.contacts,'record',jsonb_build_object('threadId',t.id,'subject',t.subject,'message',msg.body,
 'displayId',(CASE WHEN t.origin='manufacturer' THEN 'MFR-REQ-' ELSE 'REQ-' END)||(CASE WHEN t.number<10000 THEN lpad(t.number::text,4,'0') ELSE t.number::text END),
 'attachments',(select count(*) from public.portal_inquiry_attachment att where att.message_id=msg.id),
 'reply',CASE WHEN n.rule IN ('NOT-08','NOT-14') THEN msg.body END,'section_kind',t.section_kind),
 'view',jsonb_build_object('operatorOrganizationName',op.name,'senderName',author.full_name,'organizationName',org.name))
 FROM public.portal_inquiry_notice n JOIN public.portal_inquiry_message msg ON msg.id=n.message_id
 JOIN public.portal_inquiry t ON t.id=msg.inquiry_id JOIN public.portal_inquiry_command c ON c.thread_id=t.id AND c.message_id=msg.id AND c.actor=msg.sender
 LEFT JOIN public.organizations op ON op.id=t.operator_org LEFT JOIN public.organizations org ON org.id=t.manufacturer_org
 LEFT JOIN public.user_accounts author ON author.id=t.creator AND author.organization_id=coalesce(t.operator_org,t.manufacturer_org) WHERE n.message_id=mid
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_notice_emit(a uuid,c text,e text,k text,target uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO public.portal_notice(user_id,org_id,role,category,event,dedup_key,target_id)
 SELECT u.id,u.organization_id,u.role,c,e,k,target FROM public.user_accounts u
 LEFT JOIN public.portal_notice_preference p ON p.user_id=u.id AND p.org_id=u.organization_id AND p.role=u.role AND p.category=CASE WHEN u.role='operator' AND c='publications' AND e='news' THEN 'news' ELSE c END
 WHERE u.id=a AND u.state='active' AND coalesce(p.in_app,NOT (u.role='operator' AND c='publications' AND e='news'))
 ON CONFLICT(user_id,dedup_key) DO NOTHING
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_notice_settings(a uuid,o uuid,sid uuid,proof text,c text DEFAULT NULL,iv boolean DEFAULT NULL,ev boolean DEFAULT NULL,baseline int DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.role=public.portal_notice_actor(a,o,sid,proof); result jsonb; ok integer;
BEGIN IF r IS NULL THEN RETURN NULL; END IF;
 IF c IS NOT NULL THEN
 IF NOT (c=ANY(public.portal_notice_channels(r))) OR iv IS NULL OR ev IS NULL OR baseline IS NULL OR baseline<0 OR (NOT ev AND NOT(r='operator' AND c IN ('inquiries','exports'))) THEN RETURN NULL;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('portal-notice-pref:'||a::text||':'||c,0));
 IF baseline=0 THEN INSERT INTO public.portal_notice_preference(user_id,org_id,role,category,in_app,email) VALUES(a,o,r,c,iv,ev) ON CONFLICT DO NOTHING RETURNING 1 INTO ok;
 ELSE UPDATE public.portal_notice_preference SET in_app=iv,email=ev,version=version+1 WHERE user_id=a AND org_id=o AND role=r AND category=c AND version=baseline RETURNING 1 INTO ok; END IF;
 IF ok IS NULL THEN RETURN jsonb_build_object('conflict',true); END IF; END IF;
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('category',x,'inApp',coalesce(p.in_app,NOT (r='operator' AND x='news')),'email',coalesce(p.email,true),'emailConfigurable',(r='operator' AND x IN ('inquiries','exports')),'version',coalesce(p.version,0)) ORDER BY nr),'[]')) INTO result FROM unnest(public.portal_notice_channels(r)) WITH ORDINALITY s(x,nr) LEFT JOIN public.portal_notice_preference p ON p.user_id=a AND p.org_id=o AND p.role=r AND p.category=x;
 RETURN result;
END $$;
