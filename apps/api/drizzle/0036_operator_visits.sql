CREATE TABLE "operator_visit_mark" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"manufacturer_organization_id" uuid NOT NULL,
	"visited_on" date NOT NULL,
	"file_object_id" uuid,
	"file_version_id" uuid,
	"file_version_number" integer,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decision" "mark_state" DEFAULT 'waiting' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "operator_visit_file_pin_ck" CHECK (("operator_visit_mark"."file_object_id" is null and "operator_visit_mark"."file_version_id" is null and "operator_visit_mark"."file_version_number" is null) or ("operator_visit_mark"."file_object_id" is not null and "operator_visit_mark"."file_version_id" is not null and "operator_visit_mark"."file_version_number" is not null and "operator_visit_mark"."file_version_number">0)),
	CONSTRAINT "operator_visit_decision_ck" CHECK (("operator_visit_mark"."decision"='waiting' and "operator_visit_mark"."decided_by" is null and "operator_visit_mark"."decided_at" is null) or ("operator_visit_mark"."decision" in ('validated','rejected') and "operator_visit_mark"."decided_by" is not null and "operator_visit_mark"."decided_at" is not null and "operator_visit_mark"."decided_at">"operator_visit_mark"."recorded_at"))
);
--> statement-breakpoint
CREATE TABLE "operator_visit_operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"visit_id" uuid NOT NULL,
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
	CONSTRAINT "operator_visit_operation_action_ck" CHECK ("operator_visit_operation"."action" in ('operator_visit.created','operator_visit.decided')),
	CONSTRAINT "operator_visit_operation_fingerprint_ck" CHECK ("operator_visit_operation"."request_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "operator_visit_operation_before_ck" CHECK (("operator_visit_operation"."action"='operator_visit.created')=("operator_visit_operation"."before_record" is null) and ("operator_visit_operation"."before_record" is null)=("operator_visit_operation"."before_hash" is null))
);
--> statement-breakpoint
ALTER TABLE "operator_visit_mark" ADD CONSTRAINT "operator_visit_mark_operator_organization_id_organizations_id_fk" FOREIGN KEY ("operator_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_visit_mark" ADD CONSTRAINT "operator_visit_mark_recorded_by_user_accounts_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_visit_mark" ADD CONSTRAINT "operator_visit_mark_decided_by_user_accounts_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_visit_mark" ADD CONSTRAINT "operator_visit_manufacturer_scope_fk" FOREIGN KEY ("profile_id","manufacturer_organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_visit_mark" ADD CONSTRAINT "operator_visit_file_owner_fk" FOREIGN KEY ("file_object_id","operator_organization_id") REFERENCES "public"."file_object"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_visit_mark" ADD CONSTRAINT "operator_visit_file_version_fk" FOREIGN KEY ("file_version_id","file_object_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_visit_operation" ADD CONSTRAINT "operator_visit_operation_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_visit_operation" ADD CONSTRAINT "operator_visit_operation_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operator_visit_mark_scope_uq" ON "operator_visit_mark" USING btree ("id","profile_id","manufacturer_organization_id","operator_organization_id");--> statement-breakpoint
ALTER TABLE "operator_visit_operation" ADD CONSTRAINT "operator_visit_operation_scope_fk" FOREIGN KEY ("visit_id","profile_id","manufacturer_organization_id","operator_organization_id") REFERENCES "public"."operator_visit_mark"("id","profile_id","manufacturer_organization_id","operator_organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operator_visit_mark_list_idx" ON "operator_visit_mark" USING btree ("profile_id","operator_organization_id","recorded_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "operator_visit_operation_actor_key_uq" ON "operator_visit_operation" USING btree ("actor_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "operator_visit_operation_visit_transaction_uq" ON "operator_visit_operation" USING btree ("visit_id","transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operator_visit_operation_audit_uq" ON "operator_visit_operation" USING btree ("audit_entry_id");--> statement-breakpoint
CREATE INDEX "operator_visit_operation_history_idx" ON "operator_visit_operation" USING btree ("profile_id","visit_id","recorded_at","id");
--> statement-breakpoint
ALTER TABLE operator_visit_operation ALTER CONSTRAINT operator_visit_operation_scope_fk DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION operator_visit_row_hash(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN NULL
ELSE encode(sha256(convert_to(value::text,'UTF8')),'hex') END $$;
--> statement-breakpoint
CREATE FUNCTION operator_visit_native_row(value jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN 'null'::jsonb ELSE to_jsonb(r) END
FROM jsonb_populate_record(null::operator_visit_mark,coalesce(nullif(value,'null'::jsonb),'{}'::jsonb))r $$;
--> statement-breakpoint
CREATE FUNCTION operator_visit_view(value jsonb,staff boolean) RETURNS jsonb LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN 'null'::jsonb ELSE
jsonb_build_object('id',r.id,'profileId',r.profile_id,'operatorOrganizationId',r.operator_organization_id,
'visitedOn',to_char(r.visited_on,'YYYY-MM-DD'),'recordedBy',r.recorded_by,'recordedByName',a.full_name,
'recordedAt',to_char(r.recorded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
'file',case when r.file_object_id is null then null else jsonb_build_object('fileId',r.file_object_id,'versionId',r.file_version_id,
'versionNumber',r.file_version_number,'originalName',v.original_name,'byteSize',v.byte_size,'mediaType',coalesce(v.detected_media_type,v.declared_media_type),
'uploadedAt',case when v.uploaded_at is null then null else to_char(v.uploaded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end,
'contentAvailable',coalesce(v.storage_verified_at is not null and f.purge_requested_at is null,false),
'canDownload',coalesce(v.storage_verified_at is not null and f.purge_requested_at is null,false)) end)
||case when staff then jsonb_build_object('operatorOrganizationName',o.name,'decision',r.decision,'decidedBy',r.decided_by,'decidedByName',d.full_name,
'decidedAt',case when r.decided_at is null then null else to_char(r.decided_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end) else '{}'::jsonb end END
FROM jsonb_populate_record(null::operator_visit_mark,coalesce(nullif(value,'null'::jsonb),'{}'::jsonb))r
LEFT JOIN organizations o ON o.id=r.operator_organization_id LEFT JOIN user_accounts a ON a.id=r.recorded_by LEFT JOIN user_accounts d ON d.id=r.decided_by
LEFT JOIN file_object f ON f.id=r.file_object_id AND f.organization_id=r.operator_organization_id AND f.purpose='operator_visit_file' AND f.data_class='d_operator'
LEFT JOIN file_version v ON v.id=r.file_version_id AND v.file_object_id=f.id AND v.version_number=r.file_version_number $$;
--> statement-breakpoint
CREATE FUNCTION operator_visit_assert_actor(actor uuid,owner uuid,target_profile uuid,target_org uuid,operation text) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE actual record;action_name text;class_name text;condition_name text;
BEGIN
 SELECT a.role,a.state,a.organization_id,o.type INTO actual FROM user_accounts a JOIN organizations o ON o.id=a.organization_id
 WHERE a.id=actor FOR NO KEY UPDATE OF a FOR SHARE OF o;
 IF NOT FOUND OR actual.state<>'active' THEN RAISE EXCEPTION 'Visit current actor refused' USING ERRCODE='23514'; END IF;
 IF operation='operator_visit.created' THEN
  IF actual.role<>'operator' OR actual.type<>'operator' OR actual.organization_id IS DISTINCT FROM owner
  THEN RAISE EXCEPTION 'Visit current owner refused' USING ERRCODE='23514'; END IF;
  action_name='operator_marks.write';class_name='d_operator';condition_name='owner';
 ELSIF operation='operator_visit.decided' THEN
  IF actual.role<>'expert' OR actual.type<>'imbc' THEN RAISE EXCEPTION 'Visit current expert refused' USING ERRCODE='23514'; END IF;
  action_name='imbc_records.edit';class_name='c_imbc';condition_name='none';
 ELSE RAISE EXCEPTION 'Unknown visit operation' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM policy_rule WHERE role=actual.role AND action=action_name AND data_class::text=class_name AND condition=condition_name AND effect='allow')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role=actual.role AND action=action_name AND data_class::text=class_name AND (effect='deny' OR condition<>condition_name))
 THEN RAISE EXCEPTION 'Visit current policy refused' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
 WHERE p.id=target_profile AND p.organization_id=target_org FOR NO KEY UPDATE OF p;
 IF NOT FOUND THEN RAISE EXCEPTION 'Visit manufacturer scope refused' USING ERRCODE='23514'; END IF;
 IF operation='operator_visit.created' AND (
 NOT EXISTS(SELECT 1 FROM policy_rule WHERE role='operator' AND action='catalog.search' AND data_class='a_register' AND condition='visible_profile' AND effect='allow')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role='operator' AND action='catalog.search' AND data_class='a_register' AND (effect='deny' OR condition<>'visible_profile'))
 OR NOT operator_note_visible_profile(target_profile,target_org))
 THEN RAISE EXCEPTION 'Visit current visible company refused' USING ERRCODE='23514'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION operator_visit_seal() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE entry record;actual_before jsonb;before_state jsonb;after_state jsonb;after_row operator_visit_mark%ROWTYPE;changed_at timestamptz;expected_receipt jsonb;
BEGIN
 PERFORM operator_visit_assert_actor(NEW.actor_id,NEW.operator_organization_id,NEW.profile_id,NEW.manufacturer_organization_id,NEW.action);
 SELECT a.*,a.xmin::text AS insert_xid INTO entry FROM audit_entries a WHERE a.id=NEW.audit_entry_id;
 IF NOT FOUND OR entry.user_id IS DISTINCT FROM NEW.actor_id OR entry.organization_id IS DISTINCT FROM NEW.operator_organization_id
 OR entry.object_type IS DISTINCT FROM 'operator_visit' OR entry.object_id IS DISTINCT FROM NEW.visit_id::text OR entry.outcome IS DISTINCT FROM 'ok'
 OR entry.action IS DISTINCT FROM NEW.action OR entry.diff->>'operationId' IS DISTINCT FROM NEW.id::text
 OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user' OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.actor_id::text
 OR entry.diff->>'requestFingerprint' IS DISTINCT FROM NEW.request_fingerprint
 OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text
 OR entry.insert_xid::numeric IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296)
 THEN RAISE EXCEPTION 'Visit transaction audit mismatch' USING ERRCODE='23514'; END IF;
 SELECT operator_visit_native_row(to_jsonb(n)) INTO actual_before FROM operator_visit_mark n WHERE n.id=NEW.visit_id AND n.profile_id=NEW.profile_id
 AND n.manufacturer_organization_id=NEW.manufacturer_organization_id AND n.operator_organization_id=NEW.operator_organization_id FOR NO KEY UPDATE;
 before_state=entry.diff->'before';after_state=entry.diff->'after';
 IF before_state IS DISTINCT FROM coalesce(actual_before,'null'::jsonb) OR coalesce(NEW.before_record,'null'::jsonb) IS DISTINCT FROM before_state
 OR jsonb_typeof(after_state) IS DISTINCT FROM 'object' OR NEW.after_record IS DISTINCT FROM after_state OR operator_visit_native_row(after_state) IS DISTINCT FROM after_state
 THEN RAISE EXCEPTION 'Visit complete native facts mismatch' USING ERRCODE='23514'; END IF;
 after_row=jsonb_populate_record(null::operator_visit_mark,after_state);
 changed_at=case when NEW.action='operator_visit.created' then after_row.recorded_at else after_row.decided_at end;
 IF after_row.id IS DISTINCT FROM NEW.visit_id OR after_row.profile_id IS DISTINCT FROM NEW.profile_id
 OR after_row.manufacturer_organization_id IS DISTINCT FROM NEW.manufacturer_organization_id OR after_row.operator_organization_id IS DISTINCT FROM NEW.operator_organization_id
 OR after_row.visited_on IS NULL OR after_row.recorded_at IS NULL OR changed_at IS NULL OR changed_at IS DISTINCT FROM entry.at
 OR changed_at IS DISTINCT FROM NEW.recorded_at OR changed_at<transaction_timestamp() OR changed_at>clock_timestamp()
 THEN RAISE EXCEPTION 'Visit scope/date/clock mismatch' USING ERRCODE='23514'; END IF;
 IF NEW.action='operator_visit.created' THEN
  IF actual_before IS NOT NULL OR after_row.recorded_by IS DISTINCT FROM NEW.actor_id OR after_row.decision IS DISTINCT FROM 'waiting'
  OR after_row.decided_by IS NOT NULL OR after_row.decided_at IS NOT NULL
  THEN RAISE EXCEPTION 'Invalid new visit author/decision' USING ERRCODE='23514'; END IF;
  IF after_row.file_object_id IS NOT NULL THEN
   PERFORM 1 FROM file_object f JOIN file_version v ON v.file_object_id=f.id WHERE f.id=after_row.file_object_id
    AND f.organization_id=NEW.operator_organization_id AND f.purpose='operator_visit_file' AND f.data_class='d_operator' AND f.purge_requested_at IS NULL
    AND v.id=after_row.file_version_id AND v.version_number=after_row.file_version_number AND v.storage_verified_at IS NOT NULL
    AND v.uploaded_by=NEW.actor_id FOR SHARE OF f,v;
   IF NOT FOUND THEN RAISE EXCEPTION 'Visit exact available candidate owner refused' USING ERRCODE='23514'; END IF;
  ELSIF after_row.file_version_id IS NOT NULL OR after_row.file_version_number IS NOT NULL THEN
   RAISE EXCEPTION 'Visit nullable pin mismatch' USING ERRCODE='23514';
  END IF;
 ELSIF NEW.action='operator_visit.decided' THEN
  IF actual_before IS NULL OR after_row.decision NOT IN('validated','rejected') OR after_row.decided_by IS DISTINCT FROM NEW.actor_id
  OR after_row.decided_at<=greatest(after_row.recorded_at,(actual_before->>'decided_at')::timestamptz)
  OR after_state-'decision'-'decided_by'-'decided_at' IS DISTINCT FROM actual_before-'decision'-'decided_by'-'decided_at'
  THEN RAISE EXCEPTION 'Visit immutable author/date/file or expert decision mismatch' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'Unknown visit operation' USING ERRCODE='23514'; END IF;
 expected_receipt=operator_visit_view(after_state,NEW.action='operator_visit.decided');
 IF entry.diff->'beforeView' IS DISTINCT FROM operator_visit_view(before_state,true)
 OR entry.diff->'afterView' IS DISTINCT FROM operator_visit_view(after_state,true) OR NEW.response_receipt IS DISTINCT FROM expected_receipt
 THEN RAISE EXCEPTION 'Visit immutable receipt mismatch' USING ERRCODE='23514'; END IF;
 NEW.before_hash=operator_visit_row_hash(before_state);NEW.after_hash=operator_visit_row_hash(after_state);
 NEW.response_hash=operator_visit_row_hash(NEW.response_receipt);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER operator_visit_operation_seal BEFORE INSERT ON operator_visit_operation FOR EACH ROW EXECUTE FUNCTION operator_visit_seal();
--> statement-breakpoint
CREATE FUNCTION operator_visit_row_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE operation operator_visit_operation%ROWTYPE;before_state jsonb;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Visits are immutable evidence' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN before_state=operator_visit_native_row(to_jsonb(OLD)); END IF;
 SELECT * INTO operation FROM operator_visit_operation WHERE id=nullif(current_setting('imbc.operator_visit_operation_id',true),'')::uuid
 AND visit_id=NEW.id AND profile_id=NEW.profile_id AND manufacturer_organization_id=NEW.manufacturer_organization_id
 AND operator_organization_id=NEW.operator_organization_id AND transaction_id=pg_current_xact_id()::text;
 IF NOT FOUND OR operator_visit_row_hash(before_state) IS DISTINCT FROM operation.before_hash
 OR operator_visit_row_hash(operator_visit_native_row(to_jsonb(NEW))) IS DISTINCT FROM operation.after_hash
 THEN RAISE EXCEPTION 'Visit row lacks exact sealed operation' USING ERRCODE='23514'; END IF;RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER operator_visit_row_guard BEFORE INSERT OR UPDATE OR DELETE ON operator_visit_mark FOR EACH ROW EXECUTE FUNCTION operator_visit_row_guard();
--> statement-breakpoint
CREATE FUNCTION operator_visit_operation_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE actual jsonb;
BEGIN
 SELECT operator_visit_native_row(to_jsonb(n)) INTO actual FROM operator_visit_mark n WHERE n.id=NEW.visit_id AND n.profile_id=NEW.profile_id
 AND n.manufacturer_organization_id=NEW.manufacturer_organization_id AND n.operator_organization_id=NEW.operator_organization_id;
 IF NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text OR operator_visit_row_hash(actual) IS DISTINCT FROM NEW.after_hash
 THEN RAISE EXCEPTION 'Visit final row differs from sealed operation' USING ERRCODE='23514'; END IF;RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER operator_visit_operation_complete AFTER INSERT ON operator_visit_operation DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION operator_visit_operation_complete();
--> statement-breakpoint
CREATE FUNCTION operator_visit_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'Visit history is immutable' USING ERRCODE='23514'; END $$;
--> statement-breakpoint
CREATE TRIGGER operator_visit_operation_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON operator_visit_operation FOR EACH STATEMENT EXECUTE FUNCTION operator_visit_append_only();
--> statement-breakpoint
CREATE TRIGGER operator_visit_no_truncate BEFORE TRUNCATE ON operator_visit_mark FOR EACH STATEMENT EXECUTE FUNCTION operator_visit_append_only();

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_visit_row_hash(jsonb) FROM PUBLIC;

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_visit_native_row(jsonb) FROM PUBLIC;

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_visit_view(jsonb,boolean) FROM PUBLIC;

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_visit_assert_actor(uuid,uuid,uuid,uuid,text) FROM PUBLIC;

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_visit_seal() FROM PUBLIC;

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_visit_row_guard() FROM PUBLIC;

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_visit_operation_complete() FROM PUBLIC;

--> statement-breakpoint
REVOKE ALL ON FUNCTION operator_visit_append_only() FROM PUBLIC;
