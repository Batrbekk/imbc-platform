CREATE TABLE "portal_notice" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"role" "role" NOT NULL,
	"category" text NOT NULL,
	"event" text NOT NULL,
	"dedup_key" text NOT NULL,
	"target_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"mail_id" uuid,
	CONSTRAINT "notice_user_event_key" UNIQUE("user_id","dedup_key"),
	CONSTRAINT "portal_notice_category_ck" CHECK (category in ('inquiries','exports','reviews','programme','publications','accounts'))
);
--> statement-breakpoint
CREATE TABLE "portal_notice_preference" (
	"user_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"role" "role" NOT NULL,
	"category" text NOT NULL,
	"in_app" boolean NOT NULL,
	"email" boolean NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "portal_notice_preference_user_id_org_id_role_category_pk" PRIMARY KEY("user_id","org_id","role","category"),
	CONSTRAINT "portal_notice_pref_ck" CHECK (version>0 and category in ('inquiries','exports','reviews','programme','publications','accounts'))
);
--> statement-breakpoint
ALTER TABLE "portal_notice" ADD CONSTRAINT "portal_notice_user_id_user_accounts_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_notice" ADD CONSTRAINT "portal_notice_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_notice" ADD CONSTRAINT "portal_notice_mail_id_notification_id_fk" FOREIGN KEY ("mail_id") REFERENCES "public"."notification"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_notice_preference" ADD CONSTRAINT "portal_notice_preference_user_id_user_accounts_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_notice_preference" ADD CONSTRAINT "portal_notice_preference_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notice_recipient_cursor" ON "portal_notice" USING btree ("user_id","org_id","role","created_at","id");
--> statement-breakpoint
-- Store no email, business title, filename, note or body in the personal stream.
CREATE FUNCTION public.portal_notice_emit(a uuid,c text,e text,k text,target uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO public.portal_notice(user_id,org_id,role,category,event,dedup_key,target_id)
 SELECT u.id,u.organization_id,u.role,c,e,k,target FROM public.user_accounts u
 LEFT JOIN public.portal_notice_preference p ON p.user_id=u.id AND p.org_id=u.organization_id AND p.role=u.role AND p.category=c
 WHERE u.id=a AND u.state='active' AND coalesce(p.in_app,true)
 ON CONFLICT(user_id,dedup_key) DO NOTHING
$$;
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_capture() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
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
CREATE TRIGGER portal_notice_inquiry AFTER INSERT ON public.portal_inquiry_command FOR EACH ROW EXECUTE FUNCTION public.portal_notice_capture();
--> statement-breakpoint
CREATE TRIGGER portal_notice_export AFTER UPDATE OF state ON public.portal_export_request FOR EACH ROW EXECUTE FUNCTION public.portal_notice_capture();
--> statement-breakpoint
CREATE TRIGGER portal_notice_subscription AFTER INSERT ON public.subscription_run FOR EACH ROW EXECUTE FUNCTION public.portal_notice_capture();
--> statement-breakpoint
CREATE TRIGGER portal_notice_diligence AFTER INSERT OR UPDATE OF completed_at ON public.portal_diligence_task FOR EACH ROW EXECUTE FUNCTION public.portal_notice_capture();
--> statement-breakpoint
CREATE TRIGGER portal_notice_review AFTER INSERT OR UPDATE OF expert_id,closed_at ON public.review_assignment FOR EACH ROW EXECUTE FUNCTION public.portal_notice_capture();
--> statement-breakpoint
CREATE TRIGGER portal_notice_publication AFTER INSERT OR UPDATE OF state ON public.portal_news_item FOR EACH ROW EXECUTE FUNCTION public.portal_notice_capture();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_notice_emit(uuid,text,text,text,uuid), public.portal_notice_capture() FROM PUBLIC;

--> statement-breakpoint
-- Every read and read receipt needs the same active account, role, organization and original signed-in browser session.
CREATE FUNCTION public.portal_notice_actor(a uuid,o uuid,sid uuid,proof text) RETURNS public.role LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT u.role FROM public.user_accounts u JOIN public.organizations org ON org.id=u.organization_id JOIN public.sessions s ON s.user_id=u.id
 JOIN public.responsibility_acceptances accept ON accept.user_id=u.id AND accept.text_version='1'
 WHERE u.id=a AND u.organization_id=o AND u.state='active' AND s.id=sid AND s.idp_session_id IS NOT NULL AND s.idp_auth_time IS NOT NULL
 AND length(proof)=43 AND s.token_hash=encode(sha256(convert_to(proof,'UTF8')),'hex') AND s.mfa_passed AND s.auth_version=u.auth_version
 AND least(s.expires_at,s.last_seen_at+interval '30 minutes')>clock_timestamp()
 AND (u.credentials_changed_at IS NULL OR s.idp_auth_time>=date_trunc('second',u.credentials_changed_at))
 AND (u.idp_logged_out_at IS NULL OR s.idp_auth_time>u.idp_logged_out_at)
 AND NOT EXISTS(SELECT 1 FROM public.revoked_idp_sessions x WHERE x.sid=s.idp_session_id)
 AND ((u.role IN ('expert','administrator','director') AND org.type='imbc') OR u.role::text=org.type::text)
$$;
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_destination(n public.portal_notice) RETURNS text LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE home text;
BEGIN
 IF n.role='manufacturer' AND n.event IN ('programme','forecast','standard') AND NOT public.portal_notice_manufacturer_allowed(n.user_id,n.org_id) THEN RETURN NULL; END IF;
 IF n.event IN ('incoming','reply','diligence') THEN
  IF NOT EXISTS(SELECT FROM public.portal_inquiry t WHERE t.id=n.target_id AND public.portal_inquiry_visible(t,n.user_id,n.org_id,n.role::text)) THEN RETURN NULL; END IF;
  home=CASE n.role WHEN 'operator' THEN '/operator/requests' WHEN 'manufacturer' THEN '/manufacturer/requests' WHEN 'expert' THEN '/imbc/requests' END;
  RETURN home||'?inquiry='||n.target_id;
 ELSIF n.event IN ('exportReady','subscription') AND n.role='operator' THEN RETURN '/catalog/subscriptions';
 ELSIF n.event IN ('review','assignment') AND n.role='expert' THEN
  IF NOT EXISTS(SELECT FROM public.review_assignment x WHERE x.id=n.target_id AND x.closed_at IS NULL AND (x.expert_id=n.user_id OR (n.event='review' AND x.expert_id IS NULL))) THEN RETURN NULL; END IF;
  RETURN '/reviews';
 ELSIF n.event='reviewResult' AND n.role='manufacturer' THEN RETURN '/profile';
 ELSIF n.event='news' AND n.role IN ('operator','observer') THEN
  IF NOT EXISTS(SELECT FROM public.portal_news_item x LEFT JOIN public.catalog_visible c ON c.profile_id=x.profile_id
    WHERE x.id=n.target_id AND x.archived_at IS NULL AND x.state='published' AND (x.profile_id IS NULL OR (c.profile_id IS NOT NULL AND public.catalog_projection_current(c.profile_id)))
    AND (x.trigger_type<>'site' OR c.site_surveyed) AND (x.trigger_type<>'project' OR EXISTS (SELECT FROM public.lps_entry p JOIN public.lps_company co ON co.id=p.lps_company_id AND co.deleted_at IS NULL WHERE 'project:'||p.id::text=x.event_key AND p.deleted_at IS NULL AND p.manufacturer_profile_id IS NOT DISTINCT FROM x.profile_id))) THEN RETURN NULL; END IF;
  RETURN '/news';
 ELSIF n.event='programme' AND n.role='director' THEN RETURN '/dashboard';
 ELSIF n.event='programme' AND n.role='manufacturer' THEN RETURN '/manufacturer/development';
 ELSIF n.event='account' AND n.role='administrator' THEN RETURN '/admin/accounts';
 ELSIF n.event='forecast' AND n.role='manufacturer' THEN RETURN '/manufacturer/forecast';
 ELSIF n.event='standard' AND n.role='manufacturer' THEN RETURN '/technical-requirements';
 END IF; RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_page(a uuid,o uuid,sid uuid,proof text,lim integer,offst integer) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.role=public.portal_notice_actor(a,o,sid,proof);v jsonb;
BEGIN
 IF r IS NULL OR lim NOT BETWEEN 1 AND 100 OR offst NOT BETWEEN 0 AND 2000000 THEN RETURN NULL; END IF;
 WITH live AS MATERIALIZED (SELECT n.*,public.portal_notice_destination(n) dest FROM public.portal_notice n WHERE n.user_id=a AND n.org_id=o AND n.role=r),
 page AS (SELECT * FROM live WHERE dest IS NOT NULL ORDER BY created_at DESC,id DESC LIMIT lim OFFSET offst)
 SELECT jsonb_build_object('unread',(SELECT count(*)::int FROM live WHERE dest IS NOT NULL AND read_at IS NULL),'total',(SELECT count(*)::int FROM live WHERE dest IS NOT NULL),
 'items',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'category',category,'event',event,'createdAt',created_at,'read',read_at IS NOT NULL,'emailDelivered',mail_id IS NOT NULL,'destination',dest) ORDER BY created_at DESC,id DESC) FROM page),'[]'::jsonb)) INTO v; RETURN v;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_mark(a uuid,o uuid,sid uuid,proof text,wanted uuid,all_visible boolean) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.role=public.portal_notice_actor(a,o,sid,proof);
BEGIN IF r IS NULL OR (wanted IS NULL)<>all_visible THEN RETURN false; END IF;
 UPDATE public.portal_notice n SET read_at=coalesce(n.read_at,clock_timestamp()) WHERE n.user_id=a AND n.org_id=o AND n.role=r AND (all_visible OR n.id=wanted) AND public.portal_notice_destination(n) IS NOT NULL;
 RETURN all_visible OR FOUND;END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_channels(r public.role) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
 SELECT CASE r WHEN 'operator' THEN ARRAY['inquiries','exports','publications'] WHEN 'manufacturer' THEN ARRAY['inquiries','reviews','programme','publications'] WHEN 'expert' THEN ARRAY['inquiries','reviews'] WHEN 'administrator' THEN ARRAY['accounts'] WHEN 'director' THEN ARRAY['programme'] ELSE ARRAY['publications'] END
$$;
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_settings(a uuid,o uuid,sid uuid,proof text,c text DEFAULT NULL,iv boolean DEFAULT NULL,ev boolean DEFAULT NULL,baseline int DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r public.role=public.portal_notice_actor(a,o,sid,proof); result jsonb; ok integer;
BEGIN IF r IS NULL THEN RETURN NULL; END IF;
 IF c IS NOT NULL THEN
 IF NOT (c=ANY(public.portal_notice_channels(r))) OR iv IS NULL OR ev IS NULL OR baseline IS NULL OR baseline<0 OR (NOT ev AND NOT(r='operator' AND c IN ('inquiries','exports'))) THEN RETURN NULL;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('portal-notice-pref:'||a::text||':'||c,0));
 IF baseline=0 THEN INSERT INTO public.portal_notice_preference(user_id,org_id,role,category,in_app,email) VALUES(a,o,r,c,iv,ev) ON CONFLICT DO NOTHING RETURNING 1 INTO ok;
 ELSE UPDATE public.portal_notice_preference SET in_app=iv,email=ev,version=version+1 WHERE user_id=a AND org_id=o AND role=r AND category=c AND version=baseline RETURNING 1 INTO ok; END IF;
 IF ok IS NULL THEN RETURN jsonb_build_object('conflict',true); END IF; END IF;
 SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('category',x,'inApp',coalesce(p.in_app,true),'email',coalesce(p.email,true),'emailConfigurable',(r='operator' AND x IN ('inquiries','exports')),'version',coalesce(p.version,0)) ORDER BY nr),'[]')) INTO result FROM unnest(public.portal_notice_channels(r)) WITH ORDINALITY s(x,nr) LEFT JOIN public.portal_notice_preference p ON p.user_id=a AND p.org_id=o AND p.role=r AND p.category=x;
 RETURN result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_notice_actor(uuid,uuid,uuid,text),public.portal_notice_destination(public.portal_notice),public.portal_notice_page(uuid,uuid,uuid,text,integer,integer),public.portal_notice_mark(uuid,uuid,uuid,text,uuid,boolean),public.portal_notice_settings(uuid,uuid,uuid,text,text,boolean,boolean,int),public.portal_notice_channels(public.role) FROM PUBLIC;
--> statement-breakpoint
-- The existing SMTP queue is the sole sender. Security/OTP/NDA and statutory notices never opt out here.
CREATE FUNCTION public.portal_notice_email_allowed(a uuid,rulecode text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c text;enabled boolean;
BEGIN
 c=CASE WHEN rulecode IN ('NOT-08','NOT-14') THEN 'inquiries' WHEN rulecode IN ('NOT-09','NOT-17') THEN 'exports' END;
 IF c IS NULL OR a IS NULL THEN RETURN true; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('portal-notice-pref:'||a::text||':'||c,0));
 SELECT coalesce(p.email,true) INTO enabled FROM public.user_accounts u LEFT JOIN public.portal_notice_preference p ON p.user_id=u.id AND p.org_id=u.organization_id AND p.role=u.role AND p.category=c WHERE u.id=a AND u.state='active' AND u.role='operator';
 RETURN coalesce(enabled,true);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_delivered() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.user_account_id IS NULL THEN RETURN NULL;END IF;
 IF NEW.rule_code IN ('NOT-08','NOT-14') AND NEW.related_object_type='portal_inquiry_message' THEN
  UPDATE public.portal_notice SET mail_id=NEW.id WHERE user_id=NEW.user_account_id AND dedup_key='inquiry:'||NEW.related_object_id AND mail_id IS NULL;
 ELSIF NEW.rule_code='NOT-09' AND NEW.related_object_type='export_file' THEN
  UPDATE public.portal_notice n SET mail_id=NEW.id FROM public.subscription_run r WHERE r.export_file_id=NEW.related_object_id AND n.user_id=NEW.user_account_id AND n.dedup_key='subscription:'||r.id AND n.mail_id IS NULL;
 END IF; RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_notice_link_email AFTER INSERT ON public.notification FOR EACH ROW EXECUTE FUNCTION public.portal_notice_delivered();
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_manufacturer_allowed(a uuid,o uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.manufacturer_profile p JOIN public.nda_version v ON v.is_current AND v.body ~ '[^[:space:]]'
 JOIN public.account_nda_acceptance ac ON ac.user_account_id=a AND ac.organization_id=o AND ac.nda_version_id=v.id
 WHERE p.organization_id=o AND p.status='verified' AND p.verified_at IS NOT NULL AND public.manufacturer_portal_lifecycle(p.id,o) IN ('verified','pending_changes')
 AND(EXISTS(SELECT FROM public.nda_acceptance x WHERE x.account_nda_acceptance_id=ac.id AND x.profile_id=p.id AND x.organization_id=o AND x.nda_version_id=v.id)
 OR EXISTS(SELECT FROM public.nda_acceptance_bridge x WHERE x.account_nda_acceptance_id=ac.id AND x.profile_id=p.id AND x.organization_id=o AND x.nda_version_id=v.id)))
$$;
--> statement-breakpoint
CREATE FUNCTION public.portal_notice_domain_publications() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a uuid;
BEGIN
 IF TG_TABLE_NAME='forecast_publication' THEN FOR a IN SELECT u.id FROM public.user_accounts u WHERE u.role='manufacturer' AND u.state='active' AND public.portal_notice_manufacturer_allowed(u.id,u.organization_id) LOOP PERFORM public.portal_notice_emit(a,'publications','forecast','forecast:'||NEW.version_id,NEW.version_id);END LOOP;
 ELSIF TG_TABLE_NAME='agar_cdp_operation' THEN FOR a IN SELECT id FROM public.user_accounts WHERE state='active' AND (role='director' OR (role='manufacturer' AND organization_id=NEW.organization_id)) LOOP PERFORM public.portal_notice_emit(a,'programme','programme','programme:'||NEW.id,NEW.profile_id);END LOOP;
 ELSIF TG_TABLE_NAME='audit_entries' AND NEW.action IN ('account.invited','account.blocked','nda.published') AND NEW.outcome='ok' THEN
  FOR a IN SELECT id FROM public.user_accounts WHERE role='administrator' AND state='active' AND id IS DISTINCT FROM NEW.user_id LOOP PERFORM public.portal_notice_emit(a,'accounts','account',NEW.action||':'||NEW.id,NULL);END LOOP;
 END IF; RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_notice_forecast AFTER INSERT ON public.forecast_publication FOR EACH ROW EXECUTE FUNCTION public.portal_notice_domain_publications();
--> statement-breakpoint
CREATE TRIGGER portal_notice_programme AFTER INSERT ON public.agar_cdp_operation FOR EACH ROW EXECUTE FUNCTION public.portal_notice_domain_publications();
--> statement-breakpoint
CREATE TRIGGER portal_notice_account AFTER INSERT ON public.audit_entries FOR EACH ROW WHEN(NEW.action IN ('account.invited','account.blocked','nda.published') AND NEW.outcome='ok') EXECUTE FUNCTION public.portal_notice_domain_publications();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_notice_email_allowed(uuid,text),public.portal_notice_domain_publications(),public.portal_notice_manufacturer_allowed(uuid,uuid),public.portal_notice_delivered() FROM PUBLIC;
