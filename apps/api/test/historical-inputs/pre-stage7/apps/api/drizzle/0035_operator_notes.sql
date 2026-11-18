-- Unnumbered Stage6 operator_note candidate. AGAR owns future production0032; this number is test-only.
CREATE FUNCTION operator_note_valid_body(value text) RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT value IS NOT NULL
AND length(value)<=10000
AND value !~ U&'^[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]*$' $$;
--> statement-breakpoint
CREATE TABLE "operator_note" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"manufacturer_organization_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "operator_note_body_ck" CHECK (operator_note_valid_body("operator_note"."body")),
	CONSTRAINT "operator_note_clock_ck" CHECK ("operator_note"."deleted_at" is null or "operator_note"."deleted_at">"operator_note"."created_at")
);

--> statement-breakpoint

CREATE TABLE "operator_note_operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"manufacturer_organization_id" uuid NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_fingerprint" text NOT NULL,
	"transaction_id" text DEFAULT pg_current_xact_id()::text NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	"before_record" jsonb,
	"after_record" jsonb NOT NULL,
	"response_receipt" jsonb NOT NULL,
	"before_hash" text,
	"after_hash" text NOT NULL,
	"response_hash" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "operator_note_operation_action_ck" CHECK ("operator_note_operation"."action" in ('operator_note.created','operator_note.deleted')),
	CONSTRAINT "operator_note_operation_fingerprint_ck" CHECK ("operator_note_operation"."request_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "operator_note_operation_before_ck" CHECK (("operator_note_operation"."action"='operator_note.created')=("operator_note_operation"."before_record" is null) and ("operator_note_operation"."before_record" is null)=("operator_note_operation"."before_hash" is null))
);

--> statement-breakpoint

CREATE UNIQUE INDEX "operator_note_id_profile_owners_uq" ON "operator_note" USING btree ("id","profile_id","manufacturer_organization_id","operator_organization_id");
--> statement-breakpoint

CREATE INDEX "operator_note_list_idx" ON "operator_note" USING btree ("profile_id","operator_organization_id","created_at","id");
--> statement-breakpoint

CREATE UNIQUE INDEX "operator_note_operation_actor_key_uq" ON "operator_note_operation" USING btree ("actor_id","idempotency_key");
--> statement-breakpoint

CREATE UNIQUE INDEX "operator_note_operation_note_transaction_uq" ON "operator_note_operation" USING btree ("note_id","transaction_id");
--> statement-breakpoint

CREATE UNIQUE INDEX "operator_note_operation_audit_uq" ON "operator_note_operation" USING btree ("audit_entry_id");
--> statement-breakpoint

CREATE INDEX "operator_note_operation_history_idx" ON "operator_note_operation" USING btree ("profile_id","note_id","recorded_at","id");
--> statement-breakpoint

ALTER TABLE "operator_note" ADD CONSTRAINT "operator_note_operator_organization_id_organizations_id_fk" FOREIGN KEY ("operator_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

ALTER TABLE "operator_note" ADD CONSTRAINT "operator_note_manufacturer_scope_fk" FOREIGN KEY ("profile_id","manufacturer_organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

ALTER TABLE "operator_note" ADD CONSTRAINT "operator_note_author_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

ALTER TABLE "operator_note_operation" ADD CONSTRAINT "operator_note_operation_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

ALTER TABLE "operator_note_operation" ADD CONSTRAINT "operator_note_operation_scope_fk" FOREIGN KEY ("note_id","profile_id","manufacturer_organization_id","operator_organization_id") REFERENCES "public"."operator_note"("id","profile_id","manufacturer_organization_id","operator_organization_id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint

ALTER TABLE "operator_note_operation" ADD CONSTRAINT "operator_note_operation_actor_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION operator_note_row_hash(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN NULL
ELSE encode(sha256(convert_to(value::text,'UTF8')),'hex') END $$;
--> statement-breakpoint
CREATE FUNCTION operator_note_native_row(value jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN 'null'::jsonb ELSE to_jsonb(r) END
FROM jsonb_populate_record(null::operator_note,coalesce(nullif(value,'null'::jsonb),'{}'::jsonb))r $$;
--> statement-breakpoint
CREATE FUNCTION operator_note_view(value jsonb) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN 'null'::jsonb ELSE
jsonb_build_object('id',r.id,'profileId',r.profile_id,'manufacturerOrganizationId',r.manufacturer_organization_id,
'operatorOrganizationId',r.operator_organization_id,'operatorOrganizationName',o.name,'authorId',r.author_id,'authorName',a.full_name,
'body',r.body,'createdAt',to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
'deletedAt',case when r.deleted_at is null then null else to_char(r.deleted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end,
'updatedAt',to_char(coalesce(r.deleted_at,r.created_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END
FROM jsonb_populate_record(null::operator_note,coalesce(nullif(value,'null'::jsonb),'{}'::jsonb))r
LEFT JOIN organizations o ON o.id=r.operator_organization_id LEFT JOIN user_accounts a ON a.id=r.author_id $$;
--> statement-breakpoint
-- Exact current verified company graph, matching the shared validateProfileRevisionGraph.
CREATE FUNCTION operator_note_visible_profile(target_profile uuid,target_org uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
WITH revisions AS (
 SELECT r.id,s.kind,s.organization_id FROM profile_section s JOIN section_revision r ON r.id=s.verified_revision_id
  AND r.profile_section_id=s.id AND r.organization_id=s.organization_id AND r.state='verified'
 WHERE s.profile_id=target_profile AND s.organization_id=target_org
),sites AS (
 SELECT r.id AS revision_id,p.identity_id,i.id IS NOT NULL AS valid FROM revisions r
 JOIN main_information m ON m.section_revision_id=r.id AND m.organization_id=r.organization_id
 JOIN production_site p ON p.main_information_id=m.id AND p.organization_id=m.organization_id
 LEFT JOIN production_site_identity i ON i.id=p.identity_id AND i.organization_id=p.organization_id AND i.profile_id=target_profile
),products AS (
 SELECT r.id AS revision_id,p.id,p.organization_id,p.identity_id,p.production_site_identity_id,i.id IS NOT NULL AS valid
 FROM revisions r JOIN product_line p ON p.section_revision_id=r.id AND p.organization_id=r.organization_id
 LEFT JOIN product_line_identity i ON i.id=p.identity_id AND i.organization_id=p.organization_id AND i.profile_id=target_profile
),certificates AS (
 SELECT r.id AS revision_id,c.identity_id,i.id IS NOT NULL AS valid,coalesce(c."group"='product' AND NOT c.not_held,false) AS usable
 FROM revisions r JOIN certificate c ON c.section_revision_id=r.id AND c.organization_id=r.organization_id
 LEFT JOIN certificate_identity i ON i.id=c.identity_id AND i.organization_id=c.organization_id AND i.profile_id=target_profile
),equipment AS (
 SELECT r.id AS revision_id,e.id,e.organization_id FROM revisions r JOIN equipment_item e
  ON e.section_revision_id=r.id AND e.organization_id=r.organization_id
)
SELECT EXISTS(SELECT 1 FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
 JOIN due_diligence_record d ON d.profile_id=p.id AND d.organization_id=p.organization_id AND d.result IN('green','amber')
 JOIN catalog_visible c ON c.profile_id=p.id AND c.organization_id=p.organization_id
 WHERE p.id=target_profile AND p.organization_id=target_org AND p.status='verified' AND p.verified_at IS NOT NULL
 AND c.card->'verifiedRevisionIds'=(SELECT jsonb_object_agg(kind,id) FROM revisions HAVING count(*)=7 AND count(DISTINCT kind)=7))
AND NOT EXISTS(SELECT 1 FROM sites WHERE NOT valid) AND NOT EXISTS(SELECT 1 FROM products WHERE NOT valid)
AND NOT EXISTS(SELECT 1 FROM certificates WHERE NOT valid)
AND NOT EXISTS(SELECT 1 FROM products p WHERE p.revision_id=(SELECT id FROM revisions WHERE kind='products')
 AND p.production_site_identity_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM sites s
  WHERE s.revision_id=(SELECT id FROM revisions WHERE kind='main_information') AND s.valid AND s.identity_id=p.production_site_identity_id))
AND NOT EXISTS(SELECT 1 FROM products p JOIN product_line_certificate l ON l.product_line_id=p.id AND l.organization_id=p.organization_id
 WHERE p.revision_id=(SELECT id FROM revisions WHERE kind='products') AND NOT EXISTS(SELECT 1 FROM certificates c
  WHERE c.revision_id=(SELECT id FROM revisions WHERE kind='certificates') AND c.valid AND c.usable AND c.identity_id=l.certificate_identity_id))
AND NOT EXISTS(SELECT 1 FROM equipment e JOIN equipment_product_line l ON l.equipment_item_id=e.id AND l.organization_id=e.organization_id
 WHERE e.revision_id=(SELECT id FROM revisions WHERE kind='production') AND NOT EXISTS(SELECT 1 FROM products p
  WHERE p.revision_id=(SELECT id FROM revisions WHERE kind='products') AND p.valid AND p.identity_id=l.product_line_identity_id)) $$;
--> statement-breakpoint
CREATE FUNCTION operator_note_assert_actor(actor uuid,owner uuid,target_profile uuid,target_org uuid) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE actual record;
BEGIN
 SELECT a.role,a.state,a.organization_id,o.type INTO actual FROM user_accounts a JOIN organizations o ON o.id=a.organization_id
 WHERE a.id=actor FOR NO KEY UPDATE OF a FOR SHARE OF o;
 IF NOT FOUND OR actual.role<>'operator' OR actual.state<>'active' OR actual.type<>'operator' OR actual.organization_id IS DISTINCT FROM owner
 THEN RAISE EXCEPTION 'Operator note current actor/owner refused' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM policy_rule WHERE role='operator' AND action='operator_notes.write' AND data_class='d_operator' AND condition='owner' AND effect='allow')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role='operator' AND action='operator_notes.write' AND data_class='d_operator' AND (effect='deny' OR condition<>'owner'))
 OR NOT EXISTS(SELECT 1 FROM policy_rule WHERE role='operator' AND action='catalog.search' AND data_class='a_register' AND condition='visible_profile' AND effect='allow')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role='operator' AND action='catalog.search' AND data_class='a_register' AND (effect='deny' OR condition<>'visible_profile'))
 THEN RAISE EXCEPTION 'Operator note current policy refused' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM manufacturer_profile WHERE id=target_profile AND organization_id=target_org FOR NO KEY UPDATE;
 IF NOT FOUND OR NOT operator_note_visible_profile(target_profile,target_org)
 THEN RAISE EXCEPTION 'Operator note current visible profile refused' USING ERRCODE='23514'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION operator_note_seal() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE entry record;actual_before jsonb;before_state jsonb;after_state jsonb;after_row operator_note%ROWTYPE;changed_at timestamptz;
BEGIN
 PERFORM operator_note_assert_actor(NEW.actor_id,NEW.operator_organization_id,NEW.profile_id,NEW.manufacturer_organization_id);
 SELECT a.*,a.xmin::text AS insert_xid INTO entry FROM audit_entries a WHERE a.id=NEW.audit_entry_id;
 IF NOT FOUND OR entry.user_id IS DISTINCT FROM NEW.actor_id OR entry.organization_id IS DISTINCT FROM NEW.operator_organization_id
 OR entry.object_type IS DISTINCT FROM 'operator_note' OR entry.object_id IS DISTINCT FROM NEW.note_id::text OR entry.outcome IS DISTINCT FROM 'ok'
 OR entry.action IS DISTINCT FROM NEW.action OR entry.diff->>'operationId' IS DISTINCT FROM NEW.id::text
 OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user' OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.actor_id::text
 OR entry.diff->>'requestFingerprint' IS DISTINCT FROM NEW.request_fingerprint
 OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text
 OR entry.insert_xid::numeric IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296)
 THEN RAISE EXCEPTION 'Operator note transaction audit seal mismatch' USING ERRCODE='23514'; END IF;
 SELECT operator_note_native_row(to_jsonb(n)) INTO actual_before FROM operator_note n WHERE n.id=NEW.note_id AND n.profile_id=NEW.profile_id
  AND n.manufacturer_organization_id=NEW.manufacturer_organization_id AND n.operator_organization_id=NEW.operator_organization_id FOR NO KEY UPDATE;
 before_state=entry.diff->'before';after_state=entry.diff->'after';
 IF before_state IS DISTINCT FROM coalesce(actual_before,'null'::jsonb) OR coalesce(NEW.before_record,'null'::jsonb) IS DISTINCT FROM before_state
 OR jsonb_typeof(after_state) IS DISTINCT FROM 'object' OR NEW.after_record IS DISTINCT FROM after_state
 OR operator_note_native_row(after_state) IS DISTINCT FROM after_state
 THEN RAISE EXCEPTION 'Operator note incomplete before/after seal' USING ERRCODE='23514'; END IF;
 after_row=jsonb_populate_record(null::operator_note,after_state);changed_at=coalesce(after_row.deleted_at,after_row.created_at);
 IF after_row.id IS DISTINCT FROM NEW.note_id OR after_row.profile_id IS DISTINCT FROM NEW.profile_id
 OR after_row.manufacturer_organization_id IS DISTINCT FROM NEW.manufacturer_organization_id
 OR after_row.operator_organization_id IS DISTINCT FROM NEW.operator_organization_id OR after_row.author_id IS DISTINCT FROM NEW.actor_id
 OR NOT coalesce(operator_note_valid_body(after_row.body),false) OR after_row.created_at IS NULL
 OR changed_at IS DISTINCT FROM entry.at OR changed_at IS DISTINCT FROM NEW.recorded_at
 OR changed_at<transaction_timestamp() OR changed_at>clock_timestamp()
 THEN RAISE EXCEPTION 'Operator note scope/body/current author/clock mismatch' USING ERRCODE='23514'; END IF;
 IF NEW.action='operator_note.created' THEN
  IF actual_before IS NOT NULL OR after_row.deleted_at IS NOT NULL
  THEN RAISE EXCEPTION 'Invalid new operator note' USING ERRCODE='23514'; END IF;
 ELSIF NEW.action='operator_note.deleted' THEN
  IF actual_before IS NULL OR actual_before->>'deleted_at' IS NOT NULL OR after_row.deleted_at IS NULL
  OR after_row.deleted_at<=after_row.created_at OR after_state-'deleted_at' IS DISTINCT FROM actual_before-'deleted_at'
  THEN RAISE EXCEPTION 'Operator note cannot be edited/redeleted' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'Unknown operator note operation' USING ERRCODE='23514'; END IF;
 IF entry.diff->'beforeView' IS DISTINCT FROM operator_note_view(before_state)
 OR entry.diff->'afterView' IS DISTINCT FROM operator_note_view(after_state) OR NEW.response_receipt IS DISTINCT FROM entry.diff->'afterView'
 THEN RAISE EXCEPTION 'Operator note immutable receipt mismatch' USING ERRCODE='23514'; END IF;
 NEW.before_hash=operator_note_row_hash(before_state);NEW.after_hash=operator_note_row_hash(after_state);
 NEW.response_hash=operator_note_row_hash(NEW.response_receipt);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER operator_note_operation_seal BEFORE INSERT ON operator_note_operation FOR EACH ROW EXECUTE FUNCTION operator_note_seal();
--> statement-breakpoint
CREATE FUNCTION operator_note_row_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE operation operator_note_operation%ROWTYPE;before_state jsonb;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Operator notes use logical deletion' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN before_state=operator_note_native_row(to_jsonb(OLD)); END IF;
 SELECT * INTO operation FROM operator_note_operation WHERE id=nullif(current_setting('imbc.operator_note_operation_id',true),'')::uuid
  AND note_id=NEW.id AND profile_id=NEW.profile_id AND operator_organization_id=NEW.operator_organization_id
  AND manufacturer_organization_id=NEW.manufacturer_organization_id AND transaction_id=pg_current_xact_id()::text;
 IF NOT FOUND OR operator_note_row_hash(before_state) IS DISTINCT FROM operation.before_hash
  OR operator_note_row_hash(operator_note_native_row(to_jsonb(NEW))) IS DISTINCT FROM operation.after_hash
 THEN RAISE EXCEPTION 'Operator note row lacks exact current operation' USING ERRCODE='23514'; END IF;RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER operator_note_row_guard BEFORE INSERT OR UPDATE OR DELETE ON operator_note FOR EACH ROW EXECUTE FUNCTION operator_note_row_guard();
--> statement-breakpoint
CREATE FUNCTION operator_note_operation_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actual jsonb;
BEGIN
 SELECT operator_note_native_row(to_jsonb(n)) INTO actual FROM operator_note n WHERE n.id=NEW.note_id AND n.profile_id=NEW.profile_id
  AND n.manufacturer_organization_id=NEW.manufacturer_organization_id AND n.operator_organization_id=NEW.operator_organization_id;
 IF NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text OR operator_note_row_hash(actual) IS DISTINCT FROM NEW.after_hash
 THEN RAISE EXCEPTION 'Operator note final row differs from sealed operation' USING ERRCODE='23514'; END IF;RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER operator_note_operation_complete AFTER INSERT ON operator_note_operation DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION operator_note_operation_complete();
--> statement-breakpoint
CREATE FUNCTION operator_note_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'Operator note history is immutable' USING ERRCODE='23514'; END $$;
--> statement-breakpoint
CREATE TRIGGER operator_note_operation_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON operator_note_operation FOR EACH STATEMENT EXECUTE FUNCTION operator_note_append_only();
--> statement-breakpoint
CREATE TRIGGER operator_note_no_truncate BEFORE TRUNCATE ON operator_note FOR EACH STATEMENT EXECUTE FUNCTION operator_note_append_only();

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_valid_body(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_row_hash(jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_native_row(jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_view(jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_visible_profile(uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_assert_actor(uuid,uuid,uuid,uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_seal() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_row_guard() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_operation_complete() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_note_append_only() FROM PUBLIC;
