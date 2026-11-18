CREATE TABLE "imbc_request" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"legacy_source_id" uuid,
	"legacy_source_hash" text,
	"sender_user_id" uuid NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"profile_id" uuid,
	"manufacturer_organization_id" uuid,
	"subject" text NOT NULL,
	"message" text NOT NULL,
	"status" "request_state" DEFAULT 'open' NOT NULL,
	"reply" text,
	"replied_by" uuid,
	"replied_at" timestamp (6) with time zone,
	"created_at" timestamp (6) with time zone NOT NULL,
	"updated_at" timestamp (6) with time zone NOT NULL,
	CONSTRAINT "imbc_request_legacy_pair_ck" CHECK (("imbc_request"."legacy_source_id"is null)=("imbc_request"."legacy_source_hash"is null)and("imbc_request"."legacy_source_id"is null or("imbc_request"."legacy_source_id"="imbc_request"."id"and "imbc_request"."legacy_source_hash"~'^[0-9a-f]{64}$'))),
	CONSTRAINT "imbc_request_profile_pair_ck" CHECK (("imbc_request"."profile_id"is null)=("imbc_request"."manufacturer_organization_id"is null)),
	CONSTRAINT "imbc_request_reply_pair_ck" CHECK (("imbc_request"."reply"is null)=("imbc_request"."replied_at"is null)and("imbc_request"."reply"is null)=("imbc_request"."replied_by"is null)and("imbc_request"."status"='closed'or "imbc_request"."reply"is null)),
	CONSTRAINT "imbc_request_text_ck" CHECK (length(btrim("imbc_request"."subject"))between 1 and 256 and length(btrim("imbc_request"."message"))between 1 and 20000)
);
--> statement-breakpoint
CREATE TABLE "operator_request" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"legacy_source_id" uuid,
	"legacy_source_hash" text,
	"profile_id" uuid NOT NULL,
	"manufacturer_organization_id" uuid NOT NULL,
	"section_kind" "section_kind",
	"free_text" text,
	"status" "request_state" DEFAULT 'open' NOT NULL,
	"reply" text,
	"replied_by" uuid,
	"replied_at" timestamp (6) with time zone,
	"created_at" timestamp (6) with time zone NOT NULL,
	"updated_at" timestamp (6) with time zone NOT NULL,
	CONSTRAINT "operator_request_legacy_pair_ck" CHECK (("operator_request"."legacy_source_id"is null)=("operator_request"."legacy_source_hash"is null)and("operator_request"."legacy_source_id"is null or("operator_request"."legacy_source_id"="operator_request"."id"and "operator_request"."legacy_source_hash"~'^[0-9a-f]{64}$'))),
	CONSTRAINT "operator_request_ask_ck" CHECK (("operator_request"."section_kind"is not null or "operator_request"."free_text"is not null)and("operator_request"."free_text"is null or length(btrim("operator_request"."free_text"))between 1 and 20000)),
	CONSTRAINT "operator_request_reply_ck" CHECK (("operator_request"."status"='open'and "operator_request"."reply"is null and "operator_request"."replied_at"is null and "operator_request"."replied_by"is null)or("operator_request"."status"='closed'and length(btrim("operator_request"."reply"))between 1 and 20000 and "operator_request"."replied_at"is not null and("operator_request"."replied_by"is not null or "operator_request"."legacy_source_id"is not null)))
);
--> statement-breakpoint
CREATE TABLE "operator_request_party" (
	"operator_request_id" uuid PRIMARY KEY NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"sender_user_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "request_legacy_capture" (
	"source_table" text NOT NULL,
	"source_id" uuid NOT NULL,
	"original_record" jsonb NOT NULL,
	"original_hash" text NOT NULL,
	"captured_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"source_revision" text NOT NULL,
	CONSTRAINT "request_legacy_source_ck" CHECK ("request_legacy_capture"."source_table"in('imbc_requests','operator_requests')),
	CONSTRAINT "request_legacy_hash_ck" CHECK ("request_legacy_capture"."original_hash"~'^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "request_legacy_mapping" (
	"source_table" text NOT NULL,
	"source_id" uuid NOT NULL,
	"imbc_request_id" uuid,
	"operator_request_id" uuid,
	"issue_codes" text[] NOT NULL,
	"mapped_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_legacy_mapping_subject_ck" CHECK (not("request_legacy_mapping"."imbc_request_id"is not null and "request_legacy_mapping"."operator_request_id"is not null))
);
--> statement-breakpoint
CREATE TABLE "request_notification_outbox" (
	"operation_id" uuid PRIMARY KEY NOT NULL,
	"rule" text NOT NULL,
	"event_key" text NOT NULL,
	"created_at" timestamp (6) with time zone NOT NULL,
	CONSTRAINT "request_notification_rule_ck" CHECK ("request_notification_outbox"."rule"in('NOT-07','NOT-08','NOT-13','NOT-14'))
);
--> statement-breakpoint
CREATE TABLE "request_operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"imbc_request_id" uuid,
	"operator_request_id" uuid,
	"sender_user_id" uuid NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"profile_id" uuid,
	"manufacturer_organization_id" uuid,
	"actor_id" uuid NOT NULL,
	"actor_organization_id" uuid NOT NULL,
	"action" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_fingerprint" text NOT NULL,
	"request_body" jsonb NOT NULL,
	"transaction_id" text DEFAULT pg_current_xact_id()::text NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	"before_record" jsonb,
	"after_record" jsonb NOT NULL,
	"response_receipt" jsonb NOT NULL,
	"before_hash" text,
	"after_hash" text NOT NULL,
	"response_hash" text NOT NULL,
	"contact_recipients" jsonb NOT NULL,
	"contacts_revision_id" uuid,
	"recorded_at" timestamp (6) with time zone NOT NULL,
	CONSTRAINT "request_operation_one_subject_ck" CHECK (("request_operation"."imbc_request_id"is null)<>("request_operation"."operator_request_id"is null)),
	CONSTRAINT "request_operation_action_ck" CHECK ("request_operation"."action"in('imbc_request.sent','imbc_request.answered','imbc_request.closed','operator_request.sent','operator_request.replied')),
	CONSTRAINT "request_operation_hash_ck" CHECK ("request_operation"."request_fingerprint"~'^[0-9a-f]{64}$'and("request_operation"."before_record"is null)=("request_operation"."before_hash"is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "imbc_request_owner_scope_uq" ON "imbc_request" USING btree ("id","sender_user_id","operator_organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operator_request_profile_scope_uq" ON "operator_request" USING btree ("id","profile_id","manufacturer_organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operator_request_party_owner_scope_uq" ON "operator_request_party" USING btree ("operator_request_id","sender_user_id","operator_organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "request_legacy_source_uq" ON "request_legacy_capture" USING btree ("source_table","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "request_legacy_mapping_source_uq" ON "request_legacy_mapping" USING btree ("source_table","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "request_notification_event_uq" ON "request_notification_outbox" USING btree ("rule","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "request_operation_actor_key_uq" ON "request_operation" USING btree ("actor_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "request_operation_audit_uq" ON "request_operation" USING btree ("audit_entry_id");--> statement-breakpoint
ALTER TABLE "imbc_request" ADD CONSTRAINT "imbc_request_sender_user_id_user_accounts_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imbc_request" ADD CONSTRAINT "imbc_request_operator_organization_id_organizations_id_fk" FOREIGN KEY ("operator_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imbc_request" ADD CONSTRAINT "imbc_request_replied_by_user_accounts_id_fk" FOREIGN KEY ("replied_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imbc_request" ADD CONSTRAINT "imbc_request_profile_scope_fk" FOREIGN KEY ("profile_id","manufacturer_organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_request" ADD CONSTRAINT "operator_request_replied_by_user_accounts_id_fk" FOREIGN KEY ("replied_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_request" ADD CONSTRAINT "operator_request_profile_scope_fk" FOREIGN KEY ("profile_id","manufacturer_organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_request_party" ADD CONSTRAINT "operator_request_party_operator_request_id_operator_request_id_fk" FOREIGN KEY ("operator_request_id") REFERENCES "public"."operator_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_request_party" ADD CONSTRAINT "operator_request_party_operator_organization_id_organizations_id_fk" FOREIGN KEY ("operator_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_request_party" ADD CONSTRAINT "operator_request_party_sender_user_id_user_accounts_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_legacy_mapping" ADD CONSTRAINT "request_legacy_mapping_imbc_request_id_imbc_request_id_fk" FOREIGN KEY ("imbc_request_id") REFERENCES "public"."imbc_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_legacy_mapping" ADD CONSTRAINT "request_legacy_mapping_operator_request_id_operator_request_id_fk" FOREIGN KEY ("operator_request_id") REFERENCES "public"."operator_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_legacy_mapping" ADD CONSTRAINT "request_legacy_mapping_capture_fk" FOREIGN KEY ("source_table","source_id") REFERENCES "public"."request_legacy_capture"("source_table","source_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_notification_outbox" ADD CONSTRAINT "request_notification_outbox_operation_id_request_operation_id_fk" FOREIGN KEY ("operation_id") REFERENCES "public"."request_operation"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_operation" ADD CONSTRAINT "request_operation_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_operation" ADD CONSTRAINT "request_operation_actor_organization_id_organizations_id_fk" FOREIGN KEY ("actor_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_operation" ADD CONSTRAINT "request_operation_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_operation" ADD CONSTRAINT "request_operation_imbc_owner_fk" FOREIGN KEY ("imbc_request_id","sender_user_id","operator_organization_id") REFERENCES "public"."imbc_request"("id","sender_user_id","operator_organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_operation" ADD CONSTRAINT "request_operation_operator_owner_fk" FOREIGN KEY ("operator_request_id","sender_user_id","operator_organization_id") REFERENCES "public"."operator_request_party"("operator_request_id","sender_user_id","operator_organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_operation" ADD CONSTRAINT "request_operation_operator_profile_fk" FOREIGN KEY ("operator_request_id","profile_id","manufacturer_organization_id") REFERENCES "public"."operator_request"("id","profile_id","manufacturer_organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_operation" ADD CONSTRAINT "request_operation_contacts_scope_fk" FOREIGN KEY ("contacts_revision_id","manufacturer_organization_id") REFERENCES "public"."section_revision"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "imbc_request_owner_idx" ON "imbc_request" USING btree ("sender_user_id","operator_organization_id","created_at","id");--> statement-breakpoint
CREATE INDEX "imbc_request_staff_idx" ON "imbc_request" USING btree ("status","created_at","id");--> statement-breakpoint
CREATE INDEX "operator_request_profile_idx" ON "operator_request" USING btree ("profile_id","status","created_at","id");--> statement-breakpoint
CREATE INDEX "operator_request_sender_idx" ON "operator_request_party" USING btree ("sender_user_id","operator_organization_id","operator_request_id");--> statement-breakpoint
CREATE INDEX "request_operation_history_idx" ON "request_operation" USING btree ("recorded_at","id");
--> statement-breakpoint
-- Source-qualified one-time continuity, before current write guards are installed.
CREATE OR REPLACE FUNCTION request_record_hash(p jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,public AS $$SELECT encode(sha256(convert_to(p::text,'UTF8')),'hex')$$;
INSERT INTO request_legacy_capture(source_table,source_id,original_record,original_hash,source_revision)
 SELECT 'imbc_requests',id,to_jsonb(r),request_record_hash(to_jsonb(r)),'073fe16c097293c17474002438a35b0e6116c1f1' FROM imbc_requests r;
INSERT INTO request_legacy_capture(source_table,source_id,original_record,original_hash,source_revision)
 SELECT 'operator_requests',id,to_jsonb(r),request_record_hash(to_jsonb(r)),'073fe16c097293c17474002438a35b0e6116c1f1' FROM operator_requests r;
DO $$
DECLARE c record; v jsonb; issues text[]; warnings text[]; owner uuid; sender uuid; profile uuid; manufacturer uuid; old_profile uuid; section section_kind; closed boolean; reply text; reply_at timestamptz; created timestamptz; replied_by uuid;
BEGIN
 FOR c IN SELECT * FROM request_legacy_capture ORDER BY source_table,source_id LOOP
  v:=c.original_record;issues:='{}';warnings:='{}';owner:=(v->>'operator_org_id')::uuid;sender:=(v->>'sender_id')::uuid;old_profile:=(v->>'profile_id')::uuid;profile:=NULL;manufacturer:=NULL;section:=NULL;closed:=(v->>'state')='closed';reply:=v->>'reply';reply_at:=(v->>'replied_at')::timestamptz;created:=(v->>'created_at')::timestamptz;replied_by:=(v->>'replied_by')::uuid;
  IF NOT EXISTS(SELECT 1 FROM organizations WHERE id=owner AND type='operator') THEN issues:=array_append(issues,'operator_organization_invalid');END IF;
  -- Original separate sender/org columns preserve history after a later userOrg/role move.
  IF NOT EXISTS(SELECT 1 FROM user_accounts WHERE id=sender) THEN issues:=array_append(issues,'sender_missing');END IF;
  IF old_profile IS NOT NULL THEN
   SELECT lp.organization_id INTO manufacturer FROM manufacturer_profiles lp JOIN organizations o ON o.id=lp.organization_id AND o.type='manufacturer' WHERE lp.id=old_profile;
   IF manufacturer IS NULL THEN issues:=array_append(issues,'legacy_profile_scope_missing');
   ELSE SELECT p.id INTO profile FROM manufacturer_profile p WHERE p.organization_id=manufacturer;IF profile IS NULL THEN issues:=array_append(issues,'canonical_profile_missing');END IF;END IF;
  ELSIF c.source_table='operator_requests' THEN issues:=array_append(issues,'profile_required');END IF;
  IF created IS NULL OR NOT isfinite(created) OR(reply_at IS NOT NULL AND(NOT isfinite(reply_at)OR reply_at<created)) THEN issues:=array_append(issues,'timestamp_invalid');END IF;
  IF NOT closed AND(reply IS NOT NULL OR reply_at IS NOT NULL OR replied_by IS NOT NULL) THEN issues:=array_append(issues,'open_reply_inconsistent');END IF;
  IF c.source_table='imbc_requests' THEN
   IF length(btrim(v->>'subject')) NOT BETWEEN 1 AND 256 OR length(btrim(v->>'message')) NOT BETWEEN 1 AND 20000 THEN issues:=array_append(issues,'text_invalid');END IF;
   IF (reply IS NULL)<>(reply_at IS NULL) OR(reply IS NULL)<>(replied_by IS NULL) OR(reply IS NOT NULL AND length(btrim(reply))NOT BETWEEN 1 AND 20000) THEN issues:=array_append(issues,'reply_inconsistent');END IF;
  ELSE
   IF v->>'section'='main' THEN section:='main_information';
   ELSIF v->>'section' IN('contacts','personnel','products','production','certificates','documents') THEN section:=(v->>'section')::section_kind;
   ELSIF v->>'section' IS NOT NULL THEN issues:=array_append(issues,'section_mapping_unresolved');END IF;
   IF section IS NULL AND v->>'free_text' IS NULL THEN issues:=array_append(issues,'ask_missing');END IF;
   IF v->>'free_text' IS NOT NULL AND length(btrim(v->>'free_text'))NOT BETWEEN 1 AND 20000 THEN issues:=array_append(issues,'text_invalid');END IF;
   IF closed AND(reply IS NULL OR reply_at IS NULL OR length(btrim(reply))NOT BETWEEN 1 AND 20000) THEN issues:=array_append(issues,'reply_inconsistent');END IF;
   IF closed AND reply IS NOT NULL THEN warnings:=array_append(warnings,'reply_author_unknown');END IF;
  END IF;
  IF cardinality(issues)=0 THEN
   IF c.source_table='imbc_requests' THEN
    INSERT INTO imbc_request(id,legacy_source_id,legacy_source_hash,sender_user_id,operator_organization_id,profile_id,manufacturer_organization_id,subject,message,status,reply,replied_by,replied_at,created_at,updated_at)VALUES(c.source_id,c.source_id,c.original_hash,sender,owner,profile,manufacturer,v->>'subject',v->>'message',(v->>'state')::request_state,reply,replied_by,reply_at,created,greatest(created,reply_at));
    INSERT INTO request_legacy_mapping(source_table,source_id,imbc_request_id,issue_codes)VALUES(c.source_table,c.source_id,c.source_id,warnings);
   ELSE
    INSERT INTO operator_request(id,legacy_source_id,legacy_source_hash,profile_id,manufacturer_organization_id,section_kind,free_text,status,reply,replied_by,replied_at,created_at,updated_at)VALUES(c.source_id,c.source_id,c.original_hash,profile,manufacturer,section,v->>'free_text',(v->>'state')::request_state,reply,NULL,reply_at,created,greatest(created,reply_at));
    INSERT INTO operator_request_party(operator_request_id,operator_organization_id,sender_user_id)VALUES(c.source_id,owner,sender);
    INSERT INTO request_legacy_mapping(source_table,source_id,operator_request_id,issue_codes)VALUES(c.source_table,c.source_id,c.source_id,warnings);
   END IF;
  ELSE INSERT INTO request_legacy_mapping(source_table,source_id,issue_codes)VALUES(c.source_table,c.source_id,issues);END IF;
 END LOOP;
 IF(SELECT count(*)FROM request_legacy_capture)<>(SELECT count(*)FROM request_legacy_mapping) THEN RAISE EXCEPTION 'Every legacy request must be accounted';END IF;
END $$;

--> statement-breakpoint
-- Candidate39 native guards. Prefix0–37 and old plural request facts remain untouched.
ALTER TABLE request_operation ALTER CONSTRAINT request_operation_imbc_owner_fk DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE request_operation ALTER CONSTRAINT request_operation_operator_owner_fk DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE request_operation ALTER CONSTRAINT request_operation_operator_profile_fk DEFERRABLE INITIALLY DEFERRED;
CREATE OR REPLACE FUNCTION request_record_hash(p jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,public AS $$SELECT encode(sha256(convert_to(p::text,'UTF8')),'hex')$$;
CREATE FUNCTION request_native_row(p jsonb,k text) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE n jsonb;
BEGIN
 IF k='imbc_request' THEN SELECT to_jsonb(t) INTO n FROM jsonb_populate_record(NULL::imbc_request,p)t;
 ELSIF k='operator_request' THEN SELECT to_jsonb(t) INTO n FROM jsonb_populate_record(NULL::operator_request,p)t;
 ELSE RAISE EXCEPTION 'Invalid request kind' USING ERRCODE='23514',CONSTRAINT='request_kind'; END IF;
 RETURN n||jsonb_build_object('created_at',to_char((n->>'created_at')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'updated_at',to_char((n->>'updated_at')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'replied_at',to_char((n->>'replied_at')::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
END $$;
CREATE FUNCTION request_assert_actor(p request_operation) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE a record; permit text; cls data_class;
BEGIN
 SELECT u.id,u.role,u.organization_id,o.type INTO a FROM user_accounts u JOIN organizations o ON o.id=u.organization_id WHERE u.id=p.actor_id AND u.state='active' FOR NO KEY UPDATE OF u FOR SHARE OF o;
 IF NOT FOUND OR a.organization_id IS DISTINCT FROM p.actor_organization_id THEN RAISE EXCEPTION 'Request actor refused' USING ERRCODE='23514',CONSTRAINT='request_actor'; END IF;
 IF p.action IN('imbc_request.sent','operator_request.sent') THEN
  permit:=CASE WHEN p.imbc_request_id IS NOT NULL THEN 'imbc_request.send' ELSE 'operator_request.send' END;cls:='d_operator';
  IF a.role<>'operator' OR a.type<>'operator' OR a.id<>p.sender_user_id OR a.organization_id<>p.operator_organization_id THEN RAISE EXCEPTION 'Request sender refused' USING ERRCODE='23514',CONSTRAINT='request_actor';END IF;
  IF p.profile_id IS NOT NULL AND (NOT operator_note_visible_profile(p.profile_id,p.manufacturer_organization_id) OR NOT EXISTS(SELECT 1 FROM policy_rule WHERE role=a.role AND action='catalog.search' AND data_class='a_register' AND effect='allow' AND condition='visible_profile') OR EXISTS(SELECT 1 FROM policy_rule WHERE role=a.role AND action='catalog.search' AND data_class='a_register' AND effect='deny')) THEN RAISE EXCEPTION 'Request profile not visible' USING ERRCODE='23514',CONSTRAINT='request_profile';END IF;
 ELSIF p.action IN('imbc_request.answered','imbc_request.closed') THEN
  permit:='imbc_request.answer';cls:='c_imbc';IF a.role<>'expert' OR a.type<>'imbc' THEN RAISE EXCEPTION 'Request answer refused' USING ERRCODE='23514',CONSTRAINT='request_actor';END IF;
 ELSIF p.action='operator_request.replied' THEN
  permit:='operator_request.reply';cls:='b_manufacturer';IF a.role<>'manufacturer' OR a.type<>'manufacturer' OR a.organization_id<>p.manufacturer_organization_id THEN RAISE EXCEPTION 'Request reply refused' USING ERRCODE='23514',CONSTRAINT='request_actor';END IF;
 ELSE RAISE EXCEPTION 'Request action refused' USING ERRCODE='23514',CONSTRAINT='request_action';END IF;
 IF EXISTS(SELECT 1 FROM policy_rule WHERE role=a.role AND action=permit AND data_class=cls AND effect='deny') OR NOT EXISTS(SELECT 1 FROM policy_rule WHERE role=a.role AND action=permit AND data_class=cls AND effect='allow' AND condition=CASE WHEN cls='d_operator' AND permit='operator_request.send' THEN 'visible_profile' WHEN cls='d_operator' THEN 'owner' WHEN cls='b_manufacturer' THEN 'own_organisation' ELSE 'none' END) THEN RAISE EXCEPTION 'Request policy refused' USING ERRCODE='23514',CONSTRAINT='request_policy';END IF;
END $$;
-- Derive the complete audience projection from the sealed native state and original locked metadata.
-- Only this insertion-time proof uses current names; historical replay never resolves names again.
CREATE FUNCTION request_expected_view(p jsonb,k text,audience text,p_sender uuid,p_operator uuid) RETURNS jsonb
 LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public AS $$
DECLARE common jsonb; own jsonb; company_name text; operator_name text; sender_name text; replied_name text;
BEGIN
 IF k NOT IN('imbc_request','operator_request') OR audience NOT IN('operator','manufacturer','staff') OR(k='imbc_request'AND audience='manufacturer') THEN
  RAISE EXCEPTION 'Invalid request projection audience' USING ERRCODE='23514',CONSTRAINT='request_receipt'; END IF;
 -- The same metadata locks are held by requestViews before its first snapshot is built.
 PERFORM id FROM organizations WHERE id IN((p->>'manufacturer_organization_id')::uuid,CASE WHEN audience<>'manufacturer' THEN p_operator ELSE NULL::uuid END) ORDER BY id FOR SHARE;
 IF audience<>'manufacturer' THEN
  PERFORM id FROM user_accounts WHERE id IN(p_sender,(p->>'replied_by')::uuid) ORDER BY id FOR SHARE;
 END IF;
 SELECT name INTO company_name FROM organizations WHERE id=(p->>'manufacturer_organization_id')::uuid;
 IF audience<>'manufacturer' THEN
  SELECT name INTO operator_name FROM organizations WHERE id=p_operator;
  SELECT full_name INTO sender_name FROM user_accounts WHERE id=p_sender;
  SELECT full_name INTO replied_name FROM user_accounts WHERE id=(p->>'replied_by')::uuid;
 END IF;
 common:=jsonb_build_object('id',p->'id','status',p->'status','reply',p->'reply','repliedAt',p->'replied_at','createdAt',p->'created_at','updatedAt',p->'updated_at');
 IF k='imbc_request' THEN
  own:=common||jsonb_build_object('senderUserId',p->'sender_user_id','operatorOrganizationId',p->'operator_organization_id','subject',p->'subject','message',p->'message',
   'profile',CASE WHEN p->>'profile_id' IS NOT NULL THEN jsonb_build_object('id',p->'profile_id','organizationName',coalesce(company_name,'')) ELSE 'null'::jsonb END);
  IF audience='staff' THEN RETURN own||jsonb_build_object('operatorOrganizationName',coalesce(operator_name,''),'senderName',sender_name,'repliedByName',replied_name);END IF;
  RETURN own;
 END IF;
 own:=common||jsonb_build_object('profileId',p->'profile_id','organizationName',coalesce(company_name,''),'sectionKind',p->'section_kind','freeText',p->'free_text');
 IF audience='manufacturer' THEN RETURN own;END IF;
 own:=own||jsonb_build_object('senderUserId',p_sender,'operatorOrganizationId',p_operator);
 IF audience='staff' THEN RETURN own||jsonb_build_object('operatorOrganizationName',coalesce(operator_name,''),'senderName',sender_name);END IF;
 RETURN own;
END $$;
-- Predicate fence shared by Requests final delivery and every relevant identity writer.
-- BEFORE STATEMENT runs before tuple locks; readers use plain MVCC reads while the
-- fixed shared transaction lock prevents commits changing their predicate snapshot.
-- Unrelated updates (login timestamps, display names) do not acquire this fence.
CREATE FUNCTION request_identity_snapshot_lock() RETURNS void
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER
 SET search_path=pg_catalog,public SET lock_timeout='2s' AS $$
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock_shared(7390039,1);
END $$;
REVOKE ALL ON FUNCTION request_identity_snapshot_lock() FROM PUBLIC;
CREATE FUNCTION request_identity_write_barrier() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER
 SET search_path=pg_catalog,public SET lock_timeout='2s' AS $$
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(7390039,1);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION request_identity_write_barrier() FROM PUBLIC;
CREATE TRIGGER request_account_identity_write BEFORE INSERT OR DELETE OR TRUNCATE OR UPDATE OF id,email,role,organization_id,state,locale ON user_accounts
 FOR EACH STATEMENT EXECUTE FUNCTION request_identity_write_barrier();
CREATE TRIGGER request_organization_identity_write BEFORE INSERT OR DELETE OR TRUNCATE OR UPDATE OF id,type,notification_mailbox ON organizations
 FOR EACH STATEMENT EXECUTE FUNCTION request_identity_write_barrier();
CREATE TRIGGER request_notice_rule_write BEFORE INSERT OR DELETE OR TRUNCATE OR UPDATE OF code,enabled,recipient_rule ON notification_rule
 FOR EACH STATEMENT EXECUTE FUNCTION request_identity_write_barrier();
-- Lock-only privilege bridge: runtime cannot UPDATE the release-owned notification rule table.
CREATE FUNCTION request_lock_notice_rule(p_code text) RETURNS boolean
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE allowed boolean; expected_recipients text;
BEGIN
 PERFORM public.request_identity_snapshot_lock();
 IF p_code NOT IN('NOT-07','NOT-08','NOT-13','NOT-14') THEN RETURN false; END IF;
 expected_recipients:=CASE p_code WHEN 'NOT-07' THEN 'imbc_mailbox' WHEN 'NOT-08' THEN 'person' WHEN 'NOT-13' THEN 'manufacturer_contacts+imbc_mailbox' WHEN 'NOT-14' THEN 'person' END;
 SELECT enabled AND recipient_rule=expected_recipients INTO allowed FROM public.notification_rule WHERE code=p_code;
 RETURN coalesce(allowed,false);
END $$;
REVOKE ALL ON FUNCTION request_lock_notice_rule(text) FROM PUBLIC;
CREATE FUNCTION request_operation_seal() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE k text; a audit_entries; expected jsonb; native jsonb; captured jsonb;lang uuid; before_view jsonb; staff_view jsonb; receipt_view jsonb; audit_diff jsonb; changed text[]:=ARRAY['reply','replied_by','replied_at','status','updated_at'];
BEGIN
 k:=CASE WHEN NEW.imbc_request_id IS NOT NULL THEN 'imbc_request' ELSE 'operator_request' END;
 IF NEW.transaction_id<>pg_current_xact_id()::text OR NEW.after_record<>request_native_row(NEW.after_record,k) OR (NEW.before_record IS NOT NULL AND NEW.before_record<>request_native_row(NEW.before_record,k)) THEN RAISE EXCEPTION 'Request native record differs' USING ERRCODE='23514',CONSTRAINT='request_seal';END IF;
 native:=NEW.after_record;
 IF (native->>'id')::uuid IS DISTINCT FROM coalesce(NEW.imbc_request_id,NEW.operator_request_id) OR (native->>'profile_id')::uuid IS DISTINCT FROM NEW.profile_id OR (native->>'manufacturer_organization_id')::uuid IS DISTINCT FROM NEW.manufacturer_organization_id OR (native->>'updated_at')::timestamptz<>NEW.recorded_at THEN RAISE EXCEPTION 'Request exact scope differs' USING ERRCODE='23514',CONSTRAINT='request_seal';END IF;
 IF k='imbc_request' AND ((native->>'sender_user_id')::uuid<>NEW.sender_user_id OR(native->>'operator_organization_id')::uuid<>NEW.operator_organization_id) THEN RAISE EXCEPTION 'Request owner differs' USING ERRCODE='23514',CONSTRAINT='request_seal';END IF;
 IF NEW.before_record IS NULL THEN
  IF NEW.action<>k||'.sent' OR native->>'status'<>'open' OR native->'reply'<>'null'::jsonb OR native->>'created_at'<>native->>'updated_at' OR native->>'legacy_source_id' IS NOT NULL THEN RAISE EXCEPTION 'Request creation differs' USING ERRCODE='23514',CONSTRAINT='request_transition';END IF;
  expected:=CASE WHEN k='imbc_request' THEN jsonb_build_object('subject',native->'subject','message',native->'message','profileId',native->'profile_id') ELSE jsonb_build_object('sectionKind',native->'section_kind','freeText',native->'free_text') END;
 ELSE
  IF NEW.before_record->>'status'<>'open' OR native->>'status'<>'closed' OR (NEW.before_record-changed)<>(native-changed) OR NEW.recorded_at<=(NEW.before_record->>'updated_at')::timestamptz THEN RAISE EXCEPTION 'Request immutable fields or transition differ' USING ERRCODE='23514',CONSTRAINT='request_transition';END IF;
  IF NEW.action=k||'.sent' OR(k='operator_request' AND NEW.action<>'operator_request.replied') OR(k='imbc_request' AND NEW.action NOT IN('imbc_request.answered','imbc_request.closed')) THEN RAISE EXCEPTION 'Wrong request transition action' USING ERRCODE='23514',CONSTRAINT='request_transition';END IF;
  IF NEW.action='imbc_request.closed' THEN
   IF native->'reply'<>'null'::jsonb OR native->'replied_by'<>'null'::jsonb OR native->'replied_at'<>'null'::jsonb THEN RAISE EXCEPTION 'Close differs' USING ERRCODE='23514',CONSTRAINT='request_transition';END IF;
  ELSIF native->>'reply' IS NULL OR length(btrim(native->>'reply'))=0 OR(native->>'replied_by')::uuid<>NEW.actor_id OR(native->>'replied_at')::timestamptz<>NEW.recorded_at THEN RAISE EXCEPTION 'Reply differs' USING ERRCODE='23514',CONSTRAINT='request_transition';END IF;
  expected:=jsonb_build_object('reply',native->'reply','expectedUpdatedAt',NEW.before_record->'updated_at');
 END IF;
 IF NEW.request_body<>expected OR NEW.request_fingerprint<>request_record_hash(jsonb_build_object('action',NEW.action,'profileId',NEW.profile_id,'requestId',CASE WHEN NEW.before_record IS NULL THEN NULL::uuid ELSE coalesce(NEW.imbc_request_id,NEW.operator_request_id) END,'input',expected)) THEN RAISE EXCEPTION 'Request full intent differs' USING ERRCODE='23514',CONSTRAINT='request_intent';END IF;
 PERFORM request_assert_actor(NEW);
 IF NEW.action='operator_request.sent' THEN
  IF NEW.contacts_revision_id IS NULL OR NOT EXISTS(SELECT 1 FROM section_revision r JOIN profile_section s ON s.id=r.profile_section_id AND s.organization_id=r.organization_id WHERE r.id=NEW.contacts_revision_id AND r.organization_id=NEW.manufacturer_organization_id AND s.profile_id=NEW.profile_id AND s.kind='contacts') THEN RAISE EXCEPTION 'Request contacts graph differs' USING ERRCODE='23514',CONSTRAINT='request_contacts';END IF;
  SELECT id INTO lang FROM user_accounts WHERE organization_id=NEW.manufacturer_organization_id AND role='manufacturer'ORDER BY id LIMIT 1;
  SELECT coalesce(jsonb_agg(jsonb_build_object('contactId',c.id,'email',nullif(btrim(c.email),''),'languageAccountId',lang)ORDER BY c.position_in_list,c.id),'[]'::jsonb)INTO captured FROM contact c WHERE c.section_revision_id=NEW.contacts_revision_id AND c.organization_id=NEW.manufacturer_organization_id;
  IF NEW.contact_recipients<>captured THEN RAISE EXCEPTION 'Request recipients differ from exact Contacts' USING ERRCODE='23514',CONSTRAINT='request_contacts';END IF;
 ELSIF NEW.contact_recipients<>'[]'::jsonb OR NEW.contacts_revision_id IS NOT NULL THEN RAISE EXCEPTION 'Unexpected request contacts capture' USING ERRCODE='23514',CONSTRAINT='request_contacts';END IF;
 staff_view:=request_expected_view(NEW.after_record,k,'staff',NEW.sender_user_id,NEW.operator_organization_id);
 before_view:=CASE WHEN NEW.before_record IS NULL THEN 'null'::jsonb ELSE request_expected_view(NEW.before_record,k,'staff',NEW.sender_user_id,NEW.operator_organization_id) END;
 receipt_view:=request_expected_view(NEW.after_record,k,CASE WHEN NEW.action=k||'.sent' THEN 'operator' WHEN k='imbc_request' THEN 'staff' ELSE 'manufacturer' END,NEW.sender_user_id,NEW.operator_organization_id);
 audit_diff:=jsonb_build_object('operationId',NEW.id,'before',NEW.before_record,'after',NEW.after_record,'beforeView',before_view,'afterView',staff_view,
  'requestBody',NEW.request_body,'requestFingerprint',NEW.request_fingerprint,'contactRecipients',NEW.contact_recipients);
 SELECT * INTO a FROM audit_entries WHERE id=NEW.audit_entry_id;
 IF NOT FOUND OR a.user_id IS DISTINCT FROM NEW.actor_id OR a.organization_id IS DISTINCT FROM NEW.actor_organization_id OR a.action IS DISTINCT FROM NEW.action OR a.object_type IS DISTINCT FROM k OR a.object_id IS DISTINCT FROM coalesce(NEW.imbc_request_id,NEW.operator_request_id)::text OR a.outcome IS DISTINCT FROM 'ok' OR a.at IS DISTINCT FROM NEW.recorded_at OR a.diff IS DISTINCT FROM audit_diff THEN RAISE EXCEPTION 'Request audit correlation differs' USING ERRCODE='23514',CONSTRAINT='request_audit';END IF;
 IF NEW.response_receipt IS DISTINCT FROM receipt_view THEN RAISE EXCEPTION 'Request full audience receipt differs' USING ERRCODE='23514',CONSTRAINT='request_receipt';END IF;
 NEW.before_hash:=request_record_hash(NEW.before_record);NEW.after_hash:=request_record_hash(NEW.after_record);NEW.response_hash:=request_record_hash(NEW.response_receipt);RETURN NEW;
END $$;
CREATE FUNCTION request_row_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE op request_operation; actual jsonb;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Requests are retained' USING ERRCODE='23514',CONSTRAINT='request_immutable';END IF;
 SELECT * INTO op FROM request_operation WHERE id=nullif(current_setting('imbc.request_operation_id',true),'')::uuid AND transaction_id=pg_current_xact_id()::text;
 IF NOT FOUND OR (TG_TABLE_NAME='imbc_request' AND op.imbc_request_id IS DISTINCT FROM NEW.id) OR(TG_TABLE_NAME='operator_request' AND op.operator_request_id IS DISTINCT FROM NEW.id) OR op.after_record<>request_native_row(to_jsonb(NEW),TG_TABLE_NAME) OR(TG_OP='INSERT' AND op.before_record IS NOT NULL) OR(TG_OP='UPDATE' AND op.before_record IS DISTINCT FROM request_native_row(to_jsonb(OLD),TG_TABLE_NAME)) THEN RAISE EXCEPTION 'Request write has no exact sealed operation' USING ERRCODE='23514',CONSTRAINT='request_operation';END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION request_party_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE op request_operation;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Request party is immutable' USING ERRCODE='23514',CONSTRAINT='request_party';END IF;
 SELECT * INTO op FROM request_operation WHERE id=nullif(current_setting('imbc.request_operation_id',true),'')::uuid AND transaction_id=pg_current_xact_id()::text;
 IF NOT FOUND OR op.action<>'operator_request.sent' OR op.operator_request_id<>NEW.operator_request_id OR op.operator_organization_id<>NEW.operator_organization_id OR op.sender_user_id<>NEW.sender_user_id THEN RAISE EXCEPTION 'Request party scope differs' USING ERRCODE='23514',CONSTRAINT='request_party';END IF;RETURN NEW;
END $$;
CREATE FUNCTION request_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$BEGIN RAISE EXCEPTION 'Request evidence is immutable' USING ERRCODE='23514',CONSTRAINT='request_append_only';END $$;
CREATE FUNCTION request_notification_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE op request_operation; rule text;
BEGIN
 SELECT * INTO op FROM request_operation WHERE id=NEW.operation_id AND transaction_id=pg_current_xact_id()::text;
 rule:=CASE op.action WHEN 'imbc_request.sent' THEN 'NOT-07' WHEN 'imbc_request.answered' THEN 'NOT-08' WHEN 'operator_request.sent' THEN 'NOT-13' WHEN 'operator_request.replied' THEN 'NOT-14' ELSE NULL END;
 IF rule IS NULL OR NEW.rule<>rule OR NEW.event_key<>rule||':request:'||op.id::text OR NEW.created_at<>op.recorded_at THEN RAISE EXCEPTION 'Request notification differs' USING ERRCODE='23514',CONSTRAINT='request_notification';END IF;RETURN NEW;
END $$;
CREATE FUNCTION request_operation_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE n jsonb; party operator_request_party; expected_rule text;
BEGIN
 IF NEW.imbc_request_id IS NOT NULL THEN SELECT request_native_row(to_jsonb(r),'imbc_request')INTO n FROM imbc_request r WHERE id=NEW.imbc_request_id AND sender_user_id=NEW.sender_user_id AND operator_organization_id=NEW.operator_organization_id;
 ELSE SELECT request_native_row(to_jsonb(r),'operator_request')INTO n FROM operator_request r WHERE id=NEW.operator_request_id AND profile_id=NEW.profile_id AND manufacturer_organization_id=NEW.manufacturer_organization_id;SELECT * INTO party FROM operator_request_party WHERE operator_request_id=NEW.operator_request_id;IF party.sender_user_id IS DISTINCT FROM NEW.sender_user_id OR party.operator_organization_id IS DISTINCT FROM NEW.operator_organization_id THEN RAISE EXCEPTION 'Request exact party missing' USING ERRCODE='23514',CONSTRAINT='request_operation';END IF;END IF;
 IF n IS DISTINCT FROM NEW.after_record THEN RAISE EXCEPTION 'Request exact operation target missing' USING ERRCODE='23514',CONSTRAINT='request_operation';END IF;
 expected_rule:=CASE NEW.action WHEN 'imbc_request.sent' THEN 'NOT-07' WHEN 'imbc_request.answered' THEN 'NOT-08' WHEN 'operator_request.sent' THEN 'NOT-13' WHEN 'operator_request.replied' THEN 'NOT-14' ELSE NULL END;
 IF expected_rule IS NOT NULL AND NOT EXISTS(SELECT 1 FROM request_notification_outbox WHERE operation_id=NEW.id AND request_notification_outbox.rule=expected_rule) THEN RAISE EXCEPTION 'Request notification event missing' USING ERRCODE='23514',CONSTRAINT='request_notification';END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER request_operation_seal BEFORE INSERT ON request_operation FOR EACH ROW EXECUTE FUNCTION request_operation_seal();
CREATE CONSTRAINT TRIGGER request_operation_complete AFTER INSERT ON request_operation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION request_operation_complete();
CREATE TRIGGER imbc_request_guard BEFORE INSERT OR UPDATE OR DELETE ON imbc_request FOR EACH ROW EXECUTE FUNCTION request_row_guard();
CREATE TRIGGER operator_request_guard BEFORE INSERT OR UPDATE OR DELETE ON operator_request FOR EACH ROW EXECUTE FUNCTION request_row_guard();
CREATE TRIGGER operator_request_party_guard BEFORE INSERT OR UPDATE OR DELETE ON operator_request_party FOR EACH ROW EXECUTE FUNCTION request_party_guard();
CREATE TRIGGER request_notification_guard BEFORE INSERT ON request_notification_outbox FOR EACH ROW EXECUTE FUNCTION request_notification_guard();
CREATE TRIGGER request_operation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON request_operation FOR EACH STATEMENT EXECUTE FUNCTION request_append_only();
CREATE TRIGGER request_notification_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON request_notification_outbox FOR EACH STATEMENT EXECUTE FUNCTION request_append_only();
CREATE TRIGGER request_legacy_capture_immutable BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON request_legacy_capture FOR EACH STATEMENT EXECUTE FUNCTION request_append_only();
CREATE TRIGGER request_legacy_mapping_immutable BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON request_legacy_mapping FOR EACH STATEMENT EXECUTE FUNCTION request_append_only();
CREATE TRIGGER imbc_request_no_truncate BEFORE TRUNCATE ON imbc_request FOR EACH STATEMENT EXECUTE FUNCTION request_append_only();
CREATE TRIGGER operator_request_no_truncate BEFORE TRUNCATE ON operator_request FOR EACH STATEMENT EXECUTE FUNCTION request_append_only();
CREATE TRIGGER request_party_no_truncate BEFORE TRUNCATE ON operator_request_party FOR EACH STATEMENT EXECUTE FUNCTION request_append_only();
