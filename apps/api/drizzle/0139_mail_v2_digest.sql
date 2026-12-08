-- Email consent is explicit and independent of the historic in-cabinet default.
ALTER TABLE portal_news_digest ADD COLUMN email_since timestamptz,
 ADD COLUMN email_through date,
 ADD CONSTRAINT portal_news_digest_email_ck CHECK (email_since IS NULL OR (enabled AND frequency IN ('weekly','monthly')));
--> statement-breakpoint
CREATE INDEX portal_news_digest_opted_in ON portal_news_digest(user_id) WHERE email_since IS NOT NULL;
--> statement-breakpoint
INSERT INTO notification_rule(code,event,recipient_rule,enabled) VALUES ('NEWS-DIGEST','news.digest','person',true);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION portal_inquiry_notice_context(mid uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',n.message_id,'rule',n.rule,'senderId',t.creator,'operatorOrg',t.operator_org,'profileId',t.profile_id,
 'manufacturerOrg',t.manufacturer_org,'contacts',n.contacts,'record',jsonb_build_object('subject',t.subject,'message',msg.body,
 'displayId',(CASE WHEN t.origin='manufacturer' THEN 'MFR-REQ-' ELSE 'REQ-' END)||(CASE WHEN t.number<10000 THEN lpad(t.number::text,4,'0') ELSE t.number::text END),
 'attachments',(select count(*) from public.portal_inquiry_attachment att where att.message_id=msg.id),
 'reply',CASE WHEN n.rule IN ('NOT-08','NOT-14') THEN msg.body END,'section_kind',t.section_kind),
 'view',jsonb_build_object('operatorOrganizationName',op.name,'senderName',author.full_name,'organizationName',org.name))
 FROM public.portal_inquiry_notice n JOIN public.portal_inquiry_message msg ON msg.id=n.message_id
 JOIN public.portal_inquiry t ON t.id=msg.inquiry_id JOIN public.portal_inquiry_command c ON c.thread_id=t.id AND c.message_id=msg.id AND c.actor=msg.sender
 JOIN public.organizations op ON op.id=t.operator_org LEFT JOIN public.organizations org ON org.id=t.manufacturer_org
 LEFT JOIN public.user_accounts author ON author.id=t.creator AND author.organization_id=t.operator_org WHERE n.message_id=mid
$$;
--> statement-breakpoint
-- The original delivery proof locks the account and notice and checks download access and expiry.
CREATE FUNCTION public.export_subscription_notice_v2(p_file uuid)
RETURNS TABLE(owner_id uuid,email text,locale text,name text,format text,row_count integer,export_date date)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT r.owner_id,r.email,r.locale,s.name,f.format::text,f.row_count,(f.created_at AT TIME ZONE 'Asia/Almaty')::date
 FROM public.export_subscription_notice_open(p_file) r JOIN public.export_files f ON f.id=p_file AND f.owner_id=r.owner_id
 JOIN public.export_subscriptions s ON s.id=f.subscription_id AND s.owner_id=r.owner_id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.export_subscription_notice_v2(uuid) FROM PUBLIC;
