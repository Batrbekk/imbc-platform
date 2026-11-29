CREATE TABLE "portal_inquiry_notice" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"rule" text NOT NULL,
	"contacts" jsonb NOT NULL,
	CONSTRAINT "portal_inquiry_notice_rule_ck" CHECK (rule IN ('NOT-07','NOT-08','NOT-13','NOT-14') AND jsonb_typeof(contacts)='array')
);
--> statement-breakpoint
ALTER TABLE "portal_inquiry_notice" ADD CONSTRAINT "portal_inquiry_notice_message_id_portal_inquiry_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."portal_inquiry_message"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Derive notifications only from a committed native command and the original counterparty's first answer.
CREATE FUNCTION portal_inquiry_notice_capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t public.portal_inquiry; m public.portal_inquiry_message; code text; rev uuid; audience jsonb:='[]';
BEGIN
 SELECT * INTO STRICT t FROM public.portal_inquiry WHERE id=NEW.thread_id;
 IF t.old_imbc IS NOT NULL OR t.old_manufacturer IS NOT NULL OR t.origin<>'operator' THEN RETURN NEW; END IF;
 SELECT * INTO STRICT m FROM public.portal_inquiry_message WHERE id=NEW.message_id AND inquiry_id=t.id AND sender=NEW.actor;
 IF m.ordinal=1 THEN code:=CASE t.recipient WHEN 'expert' THEN 'NOT-07' WHEN 'manufacturer' THEN 'NOT-13' END;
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
CREATE TRIGGER portal_inquiry_command_notice AFTER INSERT ON portal_inquiry_command FOR EACH ROW EXECUTE FUNCTION portal_inquiry_notice_capture();
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_notice_context(mid uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',n.message_id,'rule',n.rule,'senderId',t.creator,'operatorOrg',t.operator_org,'profileId',t.profile_id,
 'manufacturerOrg',t.manufacturer_org,'contacts',n.contacts,'record',jsonb_build_object('subject',t.subject,'message',msg.body,
 'reply',CASE WHEN n.rule IN ('NOT-08','NOT-14') THEN msg.body END,'section_kind',t.section_kind),
 'view',jsonb_build_object('operatorOrganizationName',op.name,'senderName',author.full_name,'organizationName',org.name))
 FROM public.portal_inquiry_notice n JOIN public.portal_inquiry_message msg ON msg.id=n.message_id
 JOIN public.portal_inquiry t ON t.id=msg.inquiry_id JOIN public.portal_inquiry_command c ON c.thread_id=t.id AND c.message_id=msg.id AND c.actor=msg.sender
 JOIN public.organizations op ON op.id=t.operator_org LEFT JOIN public.organizations org ON org.id=t.manufacturer_org
 LEFT JOIN public.user_accounts author ON author.id=t.creator AND author.organization_id=t.operator_org WHERE n.message_id=mid
$$;
--> statement-breakpoint
-- HTTP producers get only non-sensitive queue metadata; recipients and mail content stay out of the job.
CREATE FUNCTION portal_inquiry_notice_job(a uuid,o uuid,mid uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('rule',n.rule,'eventKey',n.rule||':inquiry:'||n.message_id::text,
 'related',jsonb_build_object('type','portal_inquiry_message','id',n.message_id),'profileId',t.profile_id,
 'accountId',CASE WHEN n.rule IN ('NOT-08','NOT-14') THEN t.creator END,'params','{}'::jsonb))
 FROM public.portal_inquiry_notice n JOIN public.portal_inquiry_message m ON m.id=n.message_id
 JOIN public.portal_inquiry t ON t.id=m.inquiry_id WHERE n.message_id=mid AND m.sender=a AND m.sender_role=public.portal_inquiry_actor(a,o,'inquiry.write')
$$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_badge(a uuid,o uuid) RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o);
BEGIN RETURN (SELECT count(*)::integer FROM public.portal_inquiry t LEFT JOIN public.portal_inquiry_read rd ON rd.inquiry_id=t.id AND rd.user_id=a
 WHERE t.replied AND public.portal_inquiry_visible(t,a,o,r) AND NOT (CASE WHEN rd.version=t.version THEN rd.is_read ELSE coalesce(t.last_actor=a,false) END)); END $$;
--> statement-breakpoint
REVOKE ALL ON portal_inquiry_notice FROM PUBLIC;
REVOKE ALL ON FUNCTION portal_inquiry_notice_capture(),portal_inquiry_notice_context(uuid),portal_inquiry_notice_job(uuid,uuid,uuid),portal_inquiry_badge(uuid,uuid) FROM PUBLIC;
