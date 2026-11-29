CREATE TABLE "portal_inquiry" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "portal_inquiry_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"origin" text NOT NULL,
	"recipient" text NOT NULL,
	"creator" uuid NOT NULL,
	"operator_org" uuid,
	"manufacturer_org" uuid,
	"profile_id" uuid,
	"section_kind" text,
	"subject" text NOT NULL,
	"anonymous" boolean NOT NULL,
	"old_imbc" uuid,
	"old_manufacturer" uuid,
	"replied" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"last_actor" uuid,
	"changed_xid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_inquiry_shape_ck" CHECK (origin IN ('operator','manufacturer','expert') AND recipient IN ('operator','manufacturer','expert') AND origin<>recipient AND (operator_org IS NOT NULL)=('operator' IN (origin,recipient)) AND (profile_id IS NULL OR manufacturer_org IS NOT NULL) AND ('manufacturer' NOT IN (origin,recipient) OR manufacturer_org IS NOT NULL) AND (NOT anonymous OR (origin='operator' AND recipient='manufacturer')) AND num_nonnulls(old_imbc,old_manufacturer)<=1 AND version>0 AND (last_actor IS NOT NULL OR (old_imbc IS NOT NULL OR old_manufacturer IS NOT NULL)) AND length(btrim(subject)) BETWEEN 1 AND 256)
);
--> statement-breakpoint
CREATE TABLE "portal_inquiry_attachment" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_id" uuid NOT NULL,
	"owner_org" uuid NOT NULL,
	"name" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"message_id" uuid,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_inquiry_attachment_ck" CHECK (size BETWEEN 1 AND 26214400 AND sha256 ~ '^[0-9a-f]{64}$' AND length(name) BETWEEN 1 AND 255 AND length(mime) BETWEEN 1 AND 160)
);
--> statement-breakpoint
CREATE TABLE "portal_inquiry_command" (
	"actor" uuid NOT NULL,
	"key" uuid NOT NULL,
	"input" jsonb NOT NULL,
	"thread_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	CONSTRAINT "portal_inquiry_command_actor_key_pk" PRIMARY KEY("actor","key")
);
--> statement-breakpoint
CREATE TABLE "portal_inquiry_list_snapshot" (
	"actor" uuid NOT NULL,
	"as_of" timestamp (6) with time zone NOT NULL,
	"snapshot" "pg_snapshot" NOT NULL,
	CONSTRAINT "portal_inquiry_list_snapshot_actor_as_of_pk" PRIMARY KEY("actor","as_of")
);
--> statement-breakpoint
CREATE TABLE "portal_inquiry_message" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"inquiry_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"sender" uuid,
	"sender_role" text NOT NULL,
	"body" text NOT NULL,
	"sent_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"legacy_reply" boolean DEFAULT false NOT NULL,
	CONSTRAINT "portal_inquiry_message_ck" CHECK (ordinal>0 AND sender_role IN ('operator','manufacturer','expert') AND (sender IS NOT NULL OR (legacy_reply AND ordinal>1)) AND length(trim(body)) BETWEEN 1 AND 20000)
);
--> statement-breakpoint
CREATE TABLE "portal_inquiry_read" (
	"inquiry_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"is_read" boolean NOT NULL,
	CONSTRAINT "portal_inquiry_read_inquiry_id_user_id_pk" PRIMARY KEY("inquiry_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "portal_inquiry" ADD CONSTRAINT "portal_inquiry_creator_user_accounts_id_fk" FOREIGN KEY ("creator") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry" ADD CONSTRAINT "portal_inquiry_operator_org_organizations_id_fk" FOREIGN KEY ("operator_org") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry" ADD CONSTRAINT "portal_inquiry_manufacturer_org_organizations_id_fk" FOREIGN KEY ("manufacturer_org") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry" ADD CONSTRAINT "portal_inquiry_old_imbc_imbc_request_id_fk" FOREIGN KEY ("old_imbc") REFERENCES "public"."imbc_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry" ADD CONSTRAINT "portal_inquiry_old_manufacturer_operator_request_id_fk" FOREIGN KEY ("old_manufacturer") REFERENCES "public"."operator_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry" ADD CONSTRAINT "portal_inquiry_last_actor_user_accounts_id_fk" FOREIGN KEY ("last_actor") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry" ADD CONSTRAINT "portal_inquiry_profile_id_manufacturer_org_manufacturer_profile_id_organization_id_fk" FOREIGN KEY ("profile_id","manufacturer_org") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_attachment" ADD CONSTRAINT "portal_inquiry_attachment_owner_id_user_accounts_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_attachment" ADD CONSTRAINT "portal_inquiry_attachment_owner_org_organizations_id_fk" FOREIGN KEY ("owner_org") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_attachment" ADD CONSTRAINT "portal_inquiry_attachment_message_id_portal_inquiry_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."portal_inquiry_message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_command" ADD CONSTRAINT "portal_inquiry_command_actor_user_accounts_id_fk" FOREIGN KEY ("actor") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_command" ADD CONSTRAINT "portal_inquiry_command_thread_id_portal_inquiry_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."portal_inquiry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_command" ADD CONSTRAINT "portal_inquiry_command_message_id_portal_inquiry_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."portal_inquiry_message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_list_snapshot" ADD CONSTRAINT "portal_inquiry_list_snapshot_actor_user_accounts_id_fk" FOREIGN KEY ("actor") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_message" ADD CONSTRAINT "portal_inquiry_message_inquiry_id_portal_inquiry_id_fk" FOREIGN KEY ("inquiry_id") REFERENCES "public"."portal_inquiry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_message" ADD CONSTRAINT "portal_inquiry_message_sender_user_accounts_id_fk" FOREIGN KEY ("sender") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_read" ADD CONSTRAINT "portal_inquiry_read_inquiry_id_portal_inquiry_id_fk" FOREIGN KEY ("inquiry_id") REFERENCES "public"."portal_inquiry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_inquiry_read" ADD CONSTRAINT "portal_inquiry_read_user_id_user_accounts_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_inquiry_number_uq" ON "portal_inquiry" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_inquiry_old_imbc_uq" ON "portal_inquiry" USING btree ("old_imbc");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_inquiry_old_manufacturer_uq" ON "portal_inquiry" USING btree ("old_manufacturer");--> statement-breakpoint
CREATE INDEX "portal_inquiry_op_date" ON "portal_inquiry" USING btree ("operator_org","updated_at","id");--> statement-breakpoint
CREATE INDEX "portal_inquiry_mfr_date" ON "portal_inquiry" USING btree ("manufacturer_org","updated_at","id");--> statement-breakpoint
CREATE INDEX "portal_inquiry_all_date" ON "portal_inquiry" USING btree ("updated_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_inquiry_attachment_key" ON "portal_inquiry_attachment" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "portal_inquiry_attachment_message" ON "portal_inquiry_attachment" USING btree ("message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_inquiry_message_order" ON "portal_inquiry_message" USING btree ("inquiry_id","ordinal");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_inquiry_one_legacy_reply" ON "portal_inquiry_message" USING btree ("inquiry_id") WHERE legacy_reply;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_inquiry_message_parent" ON "portal_inquiry_message" USING btree ("inquiry_id","id");--> statement-breakpoint
-- All functions below use locked database identity, never role, author or audience supplied by clients.
CREATE FUNCTION portal_inquiry_allowed(r text,act text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce(bool_and(effect='allow' AND condition=CASE r WHEN 'expert' THEN 'none' ELSE 'own_organisation' END),false)
 FROM public.policy_rule WHERE role::text=r AND action=act AND data_class::text=CASE r
 WHEN 'expert' THEN 'c_imbc' WHEN 'manufacturer' THEN 'b_manufacturer' ELSE 'd_operator' END
$$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_actor(a uuid,o uuid,act text DEFAULT 'inquiry.read') RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text;
BEGIN
 SELECT u.role::text INTO r FROM public.user_accounts u JOIN public.organizations z ON z.id=u.organization_id
 WHERE u.id=a AND u.organization_id=o AND u.state='active' AND
 ((u.role='expert' AND z.type='imbc') OR (u.role='manufacturer' AND z.type='manufacturer') OR (u.role='operator' AND z.type='operator'))
 FOR SHARE OF u,z;
 IF r IS NULL OR NOT public.portal_inquiry_allowed(r,act) THEN RAISE EXCEPTION 'Not permitted' USING ERRCODE='PI403'; END IF;
 RETURN r;
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_time(v timestamptz) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT to_char(v AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
$$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_visible(t portal_inquiry,a uuid,o uuid,r text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT r='expert' OR (r='operator' AND t.operator_org=o AND ((t.old_imbc IS NULL AND t.old_manufacturer IS NULL) OR t.creator=a))
 OR (r='manufacturer' AND 'manufacturer' IN(t.origin,t.recipient) AND t.manufacturer_org=o)
$$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_safe_filename(mime text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT 'attachment'||CASE mime WHEN 'application/pdf' THEN '.pdf' WHEN 'image/jpeg' THEN '.jpg' WHEN 'image/png' THEN '.png'
 WHEN 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' THEN '.xlsx'
 WHEN 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' THEN '.docx'
 WHEN 'application/vnd.openxmlformats-officedocument.presentationml.presentation' THEN '.pptx' ELSE '' END
$$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_rows(a uuid,o uuid,wanted uuid) RETURNS TABLE(id uuid,item jsonb,created_time timestamptz,number bigint,first_body text) LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o);
BEGIN
 RETURN QUERY SELECT t.id,jsonb_build_object('id',t.id,'displayId',(CASE WHEN t.origin='manufacturer' THEN 'MFR-REQ-' ELSE 'REQ-' END)||(CASE WHEN t.number<10000 THEN lpad(t.number::text,4,'0') ELSE t.number::text END),
 'subject',t.subject,'direction',CASE WHEN r='expert' AND 'expert' NOT IN(t.origin,t.recipient) THEN 'direct' WHEN t.origin=r THEN 'outgoing' ELSE 'incoming' END,
 'counterparty',CASE WHEN party.kind='expert' THEN 'imbc' ELSE party.kind END,
 'counterpartyName',CASE party.kind WHEN 'expert' THEN 'IMBC' WHEN 'manufacturer' THEN mf.name WHEN 'operator' THEN CASE WHEN NOT masked.value THEN op.name END END,
 'authorName',CASE WHEN NOT masked.value THEN u.full_name END,'authorRole',t.origin,
 'profile',CASE WHEN t.profile_id IS NOT NULL THEN jsonb_build_object('id',t.profile_id,'organizationName',mf.name) END,
 'sectionKind',t.section_kind,'status',CASE WHEN legacy.id IS NOT NULL AND legacy.status='closed' AND legacy.reply IS NULL THEN 'closed_without_reply' WHEN t.replied THEN 'received_reply' ELSE 'open' END,'anonymous',t.anonymous,
 'isRead',CASE WHEN rd.version=t.version THEN rd.is_read ELSE coalesce(t.last_actor=a,false) END,'createdAt',public.portal_inquiry_time(t.created_at),
 'updatedAt',public.portal_inquiry_time(t.updated_at),'version',t.version,'attachmentCount',(SELECT count(*) FROM public.portal_inquiry_attachment f
 JOIN public.portal_inquiry_message m ON m.id=f.message_id WHERE m.inquiry_id=t.id)) || CASE WHEN r='expert' AND 'expert' NOT IN(t.origin,t.recipient) THEN
 jsonb_build_object('staffDirect',jsonb_build_object('operator',op.name,'manufacturer',mf.name)) ELSE '{}'::jsonb END,t.created_at,t.number,first_message.body
 FROM public.portal_inquiry t LEFT JOIN public.imbc_request legacy ON legacy.id=t.old_imbc JOIN public.portal_inquiry_message first_message ON first_message.inquiry_id=t.id AND first_message.ordinal=1
 CROSS JOIN LATERAL(SELECT r='manufacturer' AND t.anonymous value)masked
 CROSS JOIN LATERAL(SELECT CASE WHEN t.origin=r THEN t.recipient ELSE t.origin END kind)party
 LEFT JOIN public.user_accounts u ON u.id=t.creator AND NOT masked.value
 LEFT JOIN public.organizations op ON op.id=t.operator_org AND NOT masked.value
 LEFT JOIN public.organizations mf ON mf.id=t.manufacturer_org
 LEFT JOIN public.portal_inquiry_read rd ON rd.user_id=a AND rd.inquiry_id=t.id
 WHERE (wanted IS NULL OR t.id=wanted) AND public.portal_inquiry_visible(t,a,o,r);
END $$;
--> statement-breakpoint
-- Only an active expert with write authority may look up delivery targets. A manufacturer target is its profile ID.
CREATE FUNCTION portal_inquiry_recipients(a uuid,o uuid,kind text,term text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF public.portal_inquiry_actor(a,o,'inquiry.write')<>'expert' THEN RAISE EXCEPTION 'Not permitted' USING ERRCODE='PI403'; END IF;
 IF kind NOT IN ('operator','manufacturer') OR length(btrim(term)) NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Invalid search' USING ERRCODE='PI400'; END IF;
 RETURN (SELECT jsonb_build_object('items',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) ORDER BY lower(name),id),'[]'::jsonb))
 FROM (SELECT CASE WHEN kind='operator' THEN z.id ELSE pr.id END id,z.name
 FROM public.organizations z LEFT JOIN public.manufacturer_profile pr ON kind='manufacturer' AND pr.organization_id=z.id
 WHERE z.type::text=kind AND (kind='operator' OR pr.id IS NOT NULL) AND strpos(lower(z.name),lower(btrim(term)))>0
 AND EXISTS(SELECT 1 FROM public.user_accounts u WHERE u.organization_id=z.id AND u.state='active' AND u.role::text=kind)
 ORDER BY lower(z.name),id LIMIT 25) selectable);
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_messages_for(a uuid,o uuid,wanted uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o); t public.portal_inquiry;
BEGIN
 SELECT * INTO t FROM public.portal_inquiry x WHERE x.id=wanted AND public.portal_inquiry_visible(x,a,o,r);
 IF NOT FOUND THEN RAISE EXCEPTION 'Not found' USING ERRCODE='PI404'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',m.id,'senderRole',m.sender_role,
 'authorName',u.full_name,'body',m.body,'sentAt',public.portal_inquiry_time(m.sent_at),'attachments',
 (SELECT coalesce(jsonb_agg(jsonb_build_object('id',f.id,'name',CASE WHEN hidden.value THEN public.portal_inquiry_safe_filename(f.mime) ELSE f.name END,
 'mimeType',f.mime,'sizeBytes',f.size) ORDER BY f.id),'[]') FROM public.portal_inquiry_attachment f WHERE f.message_id=m.id))
 ORDER BY m.ordinal),'[]') FROM public.portal_inquiry_message m CROSS JOIN LATERAL(SELECT t.anonymous AND r='manufacturer' AND m.sender_role='operator' value)hidden
 LEFT JOIN public.user_accounts u ON u.id=m.sender AND NOT hidden.value WHERE m.inquiry_id=t.id);
END $$;
--> statement-breakpoint
-- An asOf receipt identifies the exact listing snapshot, not merely a wall-clock bound:
-- a message written before listing but committed afterwards must not become read.
CREATE INDEX portal_inquiry_snapshot_expiry ON portal_inquiry_list_snapshot(as_of);
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_snapshot(a uuid,o uuid,snap pg_snapshot) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE stamp timestamptz:=clock_timestamp();
BEGIN
 PERFORM public.portal_inquiry_actor(a,o);
 WITH expired AS(SELECT s.actor,s.as_of FROM public.portal_inquiry_list_snapshot s WHERE s.as_of<stamp-interval '24 hours'
 ORDER BY s.as_of LIMIT 32 FOR UPDATE SKIP LOCKED)
 DELETE FROM public.portal_inquiry_list_snapshot s USING expired x WHERE s.actor=x.actor AND s.as_of=x.as_of;
 DELETE FROM public.portal_inquiry_list_snapshot s WHERE s.actor=a AND (s.as_of<stamp-interval '24 hours' OR s.as_of IN
 (SELECT previous.as_of FROM public.portal_inquiry_list_snapshot previous WHERE previous.actor=a ORDER BY previous.as_of DESC OFFSET 127));
 INSERT INTO public.portal_inquiry_list_snapshot(actor,as_of,snapshot) VALUES(a,stamp,snap);
 RETURN public.portal_inquiry_time(stamp);
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_mark(a uuid,o uuid,wanted uuid,v integer,value boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o); t public.portal_inquiry;
BEGIN
 SELECT * INTO t FROM public.portal_inquiry x WHERE x.id=wanted AND public.portal_inquiry_visible(x,a,o,r) FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Not found' USING ERRCODE='PI404'; END IF;
 IF t.version<>v THEN RAISE EXCEPTION 'Version changed' USING ERRCODE='PI409'; END IF;
 IF value=(SELECT coalesce((SELECT rd.is_read FROM public.portal_inquiry_read rd WHERE rd.inquiry_id=wanted AND rd.user_id=a AND rd.version=t.version),t.last_actor=a)) THEN RETURN; END IF;
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
 VALUES(a,o,'inquiry.read_marked','inquiry',wanted::text,'ok',jsonb_build_object('version',v,'isRead',value));
 INSERT INTO public.portal_inquiry_read VALUES(wanted,a,v,value) ON CONFLICT(inquiry_id,user_id) DO UPDATE SET version=excluded.version,is_read=excluded.is_read;
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_mark_all(a uuid,o uuid,stamp timestamptz) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o); snap pg_snapshot; count_rows integer;
BEGIN
 SELECT s.snapshot INTO snap FROM public.portal_inquiry_list_snapshot s WHERE s.actor=a AND s.as_of=stamp AND stamp>=clock_timestamp()-interval '24 hours';
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown listing snapshot' USING ERRCODE='PI409'; END IF;
 WITH visible AS(SELECT t.id,t.version FROM public.portal_inquiry t LEFT JOIN public.portal_inquiry_read rd ON rd.inquiry_id=t.id AND rd.user_id=a
 WHERE public.portal_inquiry_visible(t,a,o,r) AND pg_visible_in_snapshot(t.changed_xid,snap)
 AND NOT(CASE WHEN rd.version=t.version THEN rd.is_read ELSE coalesce(t.last_actor=a,false) END) ORDER BY t.id FOR NO KEY UPDATE OF t)
 INSERT INTO public.portal_inquiry_read SELECT id,a,version,true FROM visible
 ON CONFLICT(inquiry_id,user_id) DO UPDATE SET version=excluded.version,is_read=true;
 GET DIAGNOSTICS count_rows=ROW_COUNT;
 IF count_rows>0 THEN
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
  VALUES(a,o,'inquiry.read_all','inquiry_mailbox',a::text,'ok',jsonb_build_object('changed',count_rows)); END IF;
 RETURN count_rows;
END $$;
--> statement-breakpoint
-- Mirror the original question and its single optional R2 response. The R2 source remains authoritative
-- and keeps its own audit/outbox rules. An operator_request exists before its isolated party is inserted.
CREATE FUNCTION portal_inquiry_bridge(k text,src uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE l record; t public.portal_inquiry; msg uuid;
BEGIN
 IF k='imbc_request' THEN
  SELECT r.sender_user_id actor,r.operator_organization_id org,r.profile_id profile,r.manufacturer_organization_id mf,r.subject,r.message body,NULL::text section,
   r.created_at created,r.reply,r.replied_by,r.replied_at FROM public.imbc_request r WHERE r.id=src INTO l;
 ELSE
  SELECT p.sender_user_id actor,p.operator_organization_id org,r.profile_id profile,r.manufacturer_organization_id mf,
    left(btrim(coalesce(r.free_text,r.section_kind::text)),256) subject,coalesce(r.free_text,r.section_kind::text) body,r.section_kind::text section,r.created_at created,r.reply,r.replied_by,r.replied_at
    FROM public.operator_request r JOIN public.operator_request_party p ON p.operator_request_id=r.id WHERE r.id=src INTO l;
 END IF;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO t FROM public.portal_inquiry x WHERE (k='imbc_request' AND x.old_imbc=src) OR (k='operator_request' AND x.old_manufacturer=src) FOR NO KEY UPDATE;
 IF NOT FOUND THEN
  INSERT INTO public.portal_inquiry(origin,recipient,creator,operator_org,manufacturer_org,profile_id,section_kind,subject,anonymous,old_imbc,old_manufacturer,last_actor,created_at,updated_at)
  VALUES('operator',CASE WHEN k='imbc_request' THEN 'expert' ELSE 'manufacturer' END,l.actor,l.org,l.mf,l.profile,l.section,l.subject,k='operator_request',
  CASE WHEN k='imbc_request' THEN src END,CASE WHEN k='operator_request' THEN src END,l.actor,l.created,l.created) RETURNING * INTO t;
  INSERT INTO public.portal_inquiry_message(inquiry_id,ordinal,sender,sender_role,body,sent_at)VALUES(t.id,1,l.actor,'operator',l.body,l.created);
 END IF;
 IF l.reply IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.portal_inquiry_message WHERE inquiry_id=t.id AND legacy_reply) THEN
  UPDATE public.portal_inquiry SET version=version+1,updated_at=greatest(updated_at,l.replied_at),replied=true,last_actor=l.replied_by,changed_xid=pg_current_xact_id()
  WHERE id=t.id RETURNING * INTO t;
  INSERT INTO public.portal_inquiry_message(inquiry_id,ordinal,sender,sender_role,body,sent_at,legacy_reply)
  VALUES(t.id,t.version,l.replied_by,t.recipient,l.reply,l.replied_at,true);
 END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_bridge_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='operator_request_party' THEN PERFORM public.portal_inquiry_bridge('operator_request',NEW.operator_request_id);
 ELSE PERFORM public.portal_inquiry_bridge(TG_TABLE_NAME,NEW.id); END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_inquiry_imbc_link AFTER INSERT OR UPDATE OF reply ON imbc_request FOR EACH ROW EXECUTE FUNCTION portal_inquiry_bridge_trigger();
--> statement-breakpoint
CREATE TRIGGER portal_inquiry_mfr_link AFTER UPDATE OF reply ON operator_request FOR EACH ROW EXECUTE FUNCTION portal_inquiry_bridge_trigger();
--> statement-breakpoint
CREATE TRIGGER portal_inquiry_party_link AFTER INSERT ON operator_request_party FOR EACH ROW EXECUTE FUNCTION portal_inquiry_bridge_trigger();
--> statement-breakpoint
DO $$ DECLARE row_id uuid; BEGIN
 FOR row_id IN SELECT id FROM public.imbc_request ORDER BY created_at,id LOOP PERFORM public.portal_inquiry_bridge('imbc_request',row_id); END LOOP;
 FOR row_id IN SELECT id FROM public.operator_request ORDER BY created_at,id LOOP PERFORM public.portal_inquiry_bridge('operator_request',row_id); END LOOP;
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_register_file(a uuid,o uuid,f uuid,n text,mt text,sz integer,sk text,sha text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.portal_inquiry_actor(a,o,'inquiry.write');
 INSERT INTO public.portal_inquiry_attachment(id,owner_id,owner_org,name,mime,size,storage_key,sha256)VALUES(f,a,o,n,mt,sz,sk,sha);
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_file(a uuid,o uuid,wanted uuid,fid uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o); value jsonb;
BEGIN
 SELECT jsonb_build_object('id',f.id,'name',CASE WHEN t.anonymous AND r='manufacturer' AND m.sender_role='operator' THEN public.portal_inquiry_safe_filename(f.mime) ELSE f.name END,
 'mimeType',f.mime,'sizeBytes',f.size,'storageKey',f.storage_key,'sha256',f.sha256) INTO value
 FROM public.portal_inquiry t JOIN public.portal_inquiry_message m ON m.inquiry_id=t.id JOIN public.portal_inquiry_attachment f ON f.message_id=m.id
 WHERE t.id=wanted AND f.id=fid AND public.portal_inquiry_visible(t,a,o,r);
 IF NOT FOUND THEN RAISE EXCEPTION 'Not found' USING ERRCODE='PI404'; END IF;
 RETURN value;
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_bind(a uuid,o uuid,mid uuid,files uuid[]) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE cnt integer;
BEGIN
 IF cardinality(files)>12 THEN RAISE EXCEPTION 'Too many attachments' USING ERRCODE='PI400'; END IF;
 PERFORM 1 FROM public.portal_inquiry_attachment WHERE id=ANY(files) AND owner_id=a AND owner_org=o ORDER BY id FOR NO KEY UPDATE;
 UPDATE public.portal_inquiry_attachment SET message_id=mid WHERE id=ANY(files) AND owner_id=a AND owner_org=o AND message_id IS NULL;
 GET DIAGNOSTICS cnt=ROW_COUNT;
 IF cnt<>cardinality(files) THEN RAISE EXCEPTION 'Attachment unavailable' USING ERRCODE='PI404'; END IF;
END $$;
--> statement-breakpoint
-- Serialize a retry with the original command *before* reading its receipt, including concurrent processes.
CREATE FUNCTION portal_inquiry_command_lock(a uuid,o uuid,k uuid,body jsonb) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c public.portal_inquiry_command;
BEGIN
 PERFORM public.portal_inquiry_actor(a,o,'inquiry.write');
 PERFORM pg_advisory_xact_lock(hashtextextended('portal-command:'||a::text||':'||k::text,0));
 SELECT * INTO c FROM public.portal_inquiry_command q WHERE q.actor=a AND q.key=k;
 IF FOUND THEN
  IF c.input<>body THEN RAISE EXCEPTION 'Key conflict' USING ERRCODE='PI409'; END IF;
  RETURN c.thread_id;
 END IF;
 IF EXISTS(SELECT 1 FROM public.request_operation op WHERE op.actor_id=a AND op.idempotency_key=k AND op.xmin<>pg_current_xact_id()::xid)
 THEN RAISE EXCEPTION 'Key used by R2 command' USING ERRCODE='PI409'; END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_create(a uuid,o uuid,k uuid,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o,'inquiry.write'); to_r text:=CASE WHEN p->>'counterparty'='imbc' THEN 'expert' ELSE p->>'counterparty' END;
 t uuid; mid uuid; op uuid; mf uuid; pid uuid:=(p->>'profileId')::uuid; anon boolean:=coalesce((p->>'anonymous')::boolean,false);
 req jsonb:=jsonb_build_object('create',p); ids uuid[]:=ARRAY(SELECT jsonb_array_elements_text(p->'attachmentIds')::uuid);
BEGIN
 t:=public.portal_inquiry_command_lock(a,o,k,req); IF t IS NOT NULL THEN RETURN jsonb_build_object('id',t); END IF;
 IF to_r NOT IN('expert','manufacturer','operator') OR to_r=r OR (r='manufacturer' AND to_r<>'expert') OR (anon AND NOT(r='operator' AND to_r='manufacturer'))
 OR (to_r<>'operator' AND p->>'operatorOrganizationId' IS NOT NULL) THEN RAISE EXCEPTION 'Not permitted' USING ERRCODE='PI403'; END IF;
 IF r='operator' THEN op:=o; ELSIF to_r='operator' THEN
   SELECT z.id INTO op FROM public.organizations z WHERE z.id=(p->>'operatorOrganizationId')::uuid AND z.type='operator' FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Not found' USING ERRCODE='PI404'; END IF;
 END IF;
 IF pid IS NOT NULL THEN
   SELECT pr.organization_id INTO mf FROM public.manufacturer_profile pr JOIN public.organizations z ON z.id=pr.organization_id AND z.type='manufacturer'
   WHERE pr.id=pid FOR SHARE OF pr,z;
   IF r='operator' AND (NOT EXISTS(SELECT 1 FROM public.policy_rule WHERE role='operator' AND action='catalog.search' AND data_class='a_register' AND condition='visible_profile' AND effect='allow')
    OR EXISTS(SELECT 1 FROM public.policy_rule WHERE role='operator' AND action='catalog.search' AND data_class='a_register' AND (condition<>'visible_profile' OR effect='deny')))
   THEN RAISE EXCEPTION 'No catalogue access' USING ERRCODE='PI403'; END IF;
   IF mf IS NULL OR (r='manufacturer' AND mf<>o) OR (r='operator' AND NOT public.operator_note_visible_profile(pid,mf)) THEN RAISE EXCEPTION 'Not found' USING ERRCODE='PI404'; END IF;
 ELSIF r='manufacturer' THEN
   mf:=o; SELECT pr.id INTO pid FROM public.manufacturer_profile pr WHERE pr.organization_id=o;
 ELSIF to_r='manufacturer' THEN RAISE EXCEPTION 'Missing manufacturer' USING ERRCODE='PI404';
 END IF;
 IF p->>'sectionKind' IS NOT NULL AND pid IS NULL THEN RAISE EXCEPTION 'Missing company context' USING ERRCODE='PI400'; END IF;
 INSERT INTO public.portal_inquiry(origin,recipient,creator,operator_org,manufacturer_org,profile_id,section_kind,subject,anonymous,last_actor)
 VALUES(r,to_r,a,op,mf,pid,p->>'sectionKind',p->>'subject',anon,a) RETURNING id INTO t;
 INSERT INTO public.portal_inquiry_message(inquiry_id,ordinal,sender,sender_role,body) VALUES(t,1,a,r,p->>'body') RETURNING id INTO mid;
 PERFORM public.portal_inquiry_bind(a,o,mid,ids);
 INSERT INTO public.portal_inquiry_command VALUES(a,k,req,t,mid);
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
 VALUES(a,o,'inquiry.created','inquiry',t::text,'ok',jsonb_build_object('messageId',mid,'version',1,'attachmentCount',cardinality(ids)));
 RETURN jsonb_build_object('id',t,'event',jsonb_build_object('threadId',t,'messageId',mid));
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_prepare(a uuid,o uuid,wanted uuid,k uuid,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o,'inquiry.write'); t public.portal_inquiry; replay uuid;
 old_state text; old_reply text; stamp timestamptz; kind text; legacy_id uuid;
BEGIN
 replay:=public.portal_inquiry_command_lock(a,o,k,jsonb_build_object('append',p,'id',wanted));
 SELECT * INTO t FROM public.portal_inquiry x WHERE x.id=wanted AND public.portal_inquiry_visible(x,a,o,r);
 IF NOT FOUND THEN RAISE EXCEPTION 'Not found' USING ERRCODE='PI404'; END IF;
 IF replay IS NOT NULL THEN RETURN jsonb_build_object('replay',true); END IF;
 -- Old lifecycle locks source first, then its AFTER trigger locks the mirror: always use the same order.
 IF t.old_imbc IS NOT NULL THEN kind:='imbc_request';legacy_id:=t.old_imbc;
  SELECT l.status::text,l.reply,l.updated_at INTO old_state,old_reply,stamp FROM public.imbc_request l WHERE l.id=legacy_id FOR NO KEY UPDATE;
 ELSIF t.old_manufacturer IS NOT NULL THEN kind:='operator_request';legacy_id:=t.old_manufacturer;
  SELECT l.status::text,l.reply,l.updated_at INTO old_state,old_reply,stamp FROM public.operator_request l WHERE l.id=legacy_id FOR NO KEY UPDATE;
 END IF;
 PERFORM 1 FROM public.portal_inquiry WHERE id=wanted FOR NO KEY UPDATE;
 IF kind='imbc_request' AND old_state='closed' AND old_reply IS NULL THEN RAISE EXCEPTION 'Closed without a reply' USING ERRCODE='PI409'; END IF;
 IF kind IS NOT NULL AND r=t.recipient AND old_reply IS NULL THEN
  IF old_state<>'open' THEN RAISE EXCEPTION 'Closed without a reply' USING ERRCODE='PI409'; END IF;
  RETURN jsonb_build_object('legacy',jsonb_build_object('kind',kind,'id',legacy_id,'updatedAt',public.portal_inquiry_time(stamp)));
 END IF;
 RETURN '{}'::jsonb;
END $$;
--> statement-breakpoint
CREATE FUNCTION portal_inquiry_append(a uuid,o uuid,wanted uuid,k uuid,p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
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
CREATE FUNCTION portal_inquiry_can_reply(a uuid,o uuid,wanted uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o);
BEGIN
 RETURN public.portal_inquiry_allowed(r,'inquiry.write') AND EXISTS(SELECT 1 FROM public.portal_inquiry t WHERE t.id=wanted AND public.portal_inquiry_visible(t,a,o,r) AND NOT
 (t.old_imbc IS NOT NULL AND EXISTS(SELECT 1 FROM public.imbc_request z WHERE z.id=t.old_imbc AND z.status='closed' AND z.reply IS NULL)));
END $$;
--> statement-breakpoint
-- No raw runtime access to identities, receipts, file keys, or private helper functions.
DO $$ DECLARE f record; BEGIN
 FOR f IN SELECT oid::regprocedure signature FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname LIKE 'portal\_inquiry\_%' ESCAPE '\' LOOP
 EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.signature);
 END LOOP;
END $$;
