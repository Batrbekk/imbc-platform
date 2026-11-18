-- AGAR/CDP additive expansion after file0033. Generated schema DDL reorders prerequisite unique indexes before FKs; native deferred seals and exact tier3 guards follow.
CREATE TYPE "public"."agar_cdp_kind" AS ENUM('agar', 'cdp');
--> statement-breakpoint
CREATE TYPE "public"."agar_cdp_source" AS ENUM('expert', 'migration');
--> statement-breakpoint
CREATE TYPE "public"."agar_cdp_status" AS ENUM('requested', 'shortlisted', 'visit_done', 'technical_assessment_done', 'report_issued', 'recommendations_in_progress', 'recommendation_issued', 'paused', 'discontinued');
--> statement-breakpoint
CREATE TABLE "agar_cdp_operation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"record_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_fingerprint" text NOT NULL,
	"transaction_id" text DEFAULT pg_current_xact_id()::text NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	"before_record" jsonb,
	"after_record" jsonb NOT NULL,
	"response_receipt" jsonb NOT NULL,
	"before_record_hash" text,
	"after_record_hash" text NOT NULL,
	"response_hash" text NOT NULL,
	"before_file_object_id" uuid,
	"before_file_version_id" uuid,
	"after_file_object_id" uuid,
	"after_file_version_id" uuid,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "agar_cdp_operation_action_ck" CHECK ("agar_cdp_operation"."action" in ('agar_cdp.created','agar_cdp.updated')),
	CONSTRAINT "agar_cdp_operation_fingerprint_ck" CHECK ("agar_cdp_operation"."request_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "agar_cdp_operation_before_ck" CHECK (("agar_cdp_operation"."action"='agar_cdp.created')=("agar_cdp_operation"."before_record" is null)
    and ("agar_cdp_operation"."before_record" is null)=("agar_cdp_operation"."before_record_hash" is null))
);
--> statement-breakpoint
CREATE TABLE "agar_cdp_record" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"product_line_identity_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "agar_cdp_kind" NOT NULL,
	"status" "agar_cdp_status" NOT NULL,
	"execution_percent" numeric(5, 2),
	"report_file_id" uuid,
	"report_file_version_id" uuid,
	"comment" text,
	"requested_by_manufacturer" boolean DEFAULT false NOT NULL,
	"recorded_by" uuid,
	"source" "agar_cdp_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agar_cdp_record_percent_ck" CHECK ("agar_cdp_record"."execution_percent" is null or "agar_cdp_record"."execution_percent" between 0 and 100),
	CONSTRAINT "agar_cdp_record_request_ck" CHECK ("agar_cdp_record"."status" <> 'requested' or "agar_cdp_record"."requested_by_manufacturer"),
	CONSTRAINT "agar_cdp_record_report_pin_ck" CHECK (("agar_cdp_record"."report_file_id" is null and "agar_cdp_record"."report_file_version_id" is null)
    or ("agar_cdp_record"."report_file_id" is not null and ("agar_cdp_record"."report_file_version_id" is not null or "agar_cdp_record"."source"='migration'))),
	CONSTRAINT "agar_cdp_record_expert_actor_ck" CHECK ("agar_cdp_record"."source"<>'expert' or "agar_cdp_record"."recorded_by" is not null),
	CONSTRAINT "agar_cdp_record_clock_ck" CHECK ("agar_cdp_record"."updated_at" >= "agar_cdp_record"."created_at"),
	CONSTRAINT "agar_cdp_record_comment_ck" CHECK (length("agar_cdp_record"."comment") <= 10000)
);
--> statement-breakpoint
CREATE TABLE "catalog_tier3_product" (
	"profile_id" uuid NOT NULL,
	"product_line_identity_id" uuid NOT NULL,
	CONSTRAINT "catalog_tier3_product_pk" PRIMARY KEY("profile_id","product_line_identity_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "agar_cdp_operation_actor_key_uq" ON "agar_cdp_operation" USING btree ("actor_id","idempotency_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "agar_cdp_operation_record_transaction_uq" ON "agar_cdp_operation" USING btree ("record_id","transaction_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "agar_cdp_operation_audit_uq" ON "agar_cdp_operation" USING btree ("audit_entry_id");
--> statement-breakpoint
CREATE INDEX "agar_cdp_operation_history_idx" ON "agar_cdp_operation" USING btree ("profile_id","record_id","recorded_at","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "agar_cdp_record_product_uq" ON "agar_cdp_record" USING btree ("product_line_identity_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "agar_cdp_record_id_profile_org_uq" ON "agar_cdp_record" USING btree ("id","profile_id","organization_id");
--> statement-breakpoint
CREATE INDEX "agar_cdp_record_profile_idx" ON "agar_cdp_record" USING btree ("profile_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "product_line_identity_id_profile_org_uq" ON "product_line_identity" USING btree ("id","profile_id","organization_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "product_line_identity_id_profile_uq" ON "product_line_identity" USING btree ("id","profile_id");
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_record_scope_fk" FOREIGN KEY ("record_id","profile_id","organization_id") REFERENCES "public"."agar_cdp_record"("id","profile_id","organization_id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_profile_org_fk" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_before_report_org_fk" FOREIGN KEY ("before_file_object_id","organization_id") REFERENCES "public"."file_object"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_before_version_fk" FOREIGN KEY ("before_file_version_id","before_file_object_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_after_report_org_fk" FOREIGN KEY ("after_file_object_id","organization_id") REFERENCES "public"."file_object"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_operation" ADD CONSTRAINT "agar_cdp_operation_after_version_fk" FOREIGN KEY ("after_file_version_id","after_file_object_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_record" ADD CONSTRAINT "agar_cdp_record_recorded_by_user_accounts_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_record" ADD CONSTRAINT "agar_cdp_record_profile_org_fk" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_record" ADD CONSTRAINT "agar_cdp_record_product_scope_fk" FOREIGN KEY ("product_line_identity_id","profile_id","organization_id") REFERENCES "public"."product_line_identity"("id","profile_id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_record" ADD CONSTRAINT "agar_cdp_record_report_org_fk" FOREIGN KEY ("report_file_id","organization_id") REFERENCES "public"."file_object"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "agar_cdp_record" ADD CONSTRAINT "agar_cdp_record_report_version_fk" FOREIGN KEY ("report_file_version_id","report_file_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_tier3_product" ADD CONSTRAINT "catalog_tier3_product_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_tier3_product" ADD CONSTRAINT "catalog_tier3_product_product_line_identity_id_product_line_identity_id_fk" FOREIGN KEY ("product_line_identity_id") REFERENCES "public"."product_line_identity"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "catalog_tier3_product" ADD CONSTRAINT "catalog_tier3_product_scope_fk" FOREIGN KEY ("product_line_identity_id","profile_id") REFERENCES "public"."product_line_identity"("id","profile_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- IMBC21/23/24, GEN08..13, DATA05..06 and AUD01..03. No source backfill or request fabrication.
CREATE FUNCTION agar_cdp_row_hash(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
 SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN NULL
 ELSE encode(sha256(convert_to(value::text,'UTF8')),'hex') END $$;
--> statement-breakpoint
-- Keep numeric(5,2) as a string in native audit snapshots: Node must never change its literal/hash scale.
CREATE FUNCTION agar_cdp_native_row(value jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE
 SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN 'null'::jsonb
 ELSE to_jsonb(r)||jsonb_build_object('execution_percent',r.execution_percent::text,
 'created_at',to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'updated_at',to_char(r.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END
 FROM jsonb_populate_record(null::agar_cdp_record,coalesce(nullif(value,'null'::jsonb),'{}'::jsonb)) r $$;
--> statement-breakpoint
CREATE FUNCTION agar_cdp_record_view(value jsonb) RETURNS jsonb LANGUAGE sql STABLE
 SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN 'null'::jsonb ELSE
 jsonb_build_object('id',r.id,'profileId',r.profile_id,'organizationId',r.organization_id,'productLineIdentityId',r.product_line_identity_id,
 'kind',r.kind,'status',r.status,'executionPercent',r.execution_percent::text,'comment',r.comment,
 'reportFileId',r.report_file_id,'reportFileVersionId',r.report_file_version_id,'reportFileVersionNumber',v.version_number,
 'requestedByManufacturer',r.requested_by_manufacturer,'source',r.source,'recordedBy',r.recorded_by,'recordedByName',a.full_name,
 'createdAt',to_char(r.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'updatedAt',to_char(r.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'needsReconciliation',r.source='migration' and r.report_file_id is not null and r.report_file_version_id is null,
 'report',case when r.report_file_id is null then null else jsonb_build_object('fileId',r.report_file_id,'versionId',v.id,
 'versionNumber',v.version_number,'originalName',v.original_name,'byteSize',v.byte_size,'mediaType',coalesce(v.detected_media_type,v.declared_media_type),
 'contentAvailable',coalesce(v.storage_verified_at is not null and f.purge_requested_at is null,false),
 'uploadedAt',to_char(v.uploaded_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
 'canDownload',coalesce(v.storage_verified_at is not null and f.purge_requested_at is null,false)) end) END
 FROM jsonb_populate_record(null::agar_cdp_record,coalesce(nullif(value,'null'::jsonb),'{}'::jsonb)) r
 LEFT JOIN file_object f ON f.id=r.report_file_id AND f.organization_id=r.organization_id AND f.purpose='agar_cdp_report' AND f.data_class='c_imbc'
 LEFT JOIN file_version v ON v.id=r.report_file_version_id AND v.file_object_id=f.id
 LEFT JOIN user_accounts a ON a.id=r.recorded_by $$;
--> statement-breakpoint
CREATE FUNCTION agar_cdp_assert_actor(actor uuid) RETURNS void LANGUAGE plpgsql
 SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE actual record;
 BEGIN
 SELECT a.role,a.state,o.type INTO actual FROM user_accounts a JOIN organizations o ON o.id=a.organization_id
 WHERE a.id=actor FOR NO KEY UPDATE OF a FOR SHARE OF o;
 IF NOT FOUND OR actual.role<>'expert' OR actual.state<>'active' OR actual.type<>'imbc' THEN
  RAISE EXCEPTION 'AGAR actor not currently authorized' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM policy_rule WHERE role=actual.role AND action='imbc_records.edit' AND data_class='c_imbc' AND condition='none' AND effect='allow')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role=actual.role AND action='imbc_records.edit' AND data_class='c_imbc' AND (effect='deny' OR condition<>'none')) THEN
  RAISE EXCEPTION 'Current policy refuses AGAR edit' USING ERRCODE='23514'; END IF;
 END $$;
--> statement-breakpoint
CREATE FUNCTION agar_cdp_operation_seal() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public,pg_temp AS $$
 DECLARE entry record; actual_before jsonb; before_state jsonb; after_state jsonb; after_row agar_cdp_record%ROWTYPE; report record; latest uuid;
 BEGIN
 PERFORM agar_cdp_assert_actor(NEW.actor_id);
 PERFORM 1 FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
  WHERE p.id=NEW.profile_id AND p.organization_id=NEW.organization_id FOR NO KEY UPDATE OF p;
 IF NOT FOUND THEN RAISE EXCEPTION 'AGAR manufacturer scope missing' USING ERRCODE='23514'; END IF;
 SELECT a.*,a.xmin::text AS insert_xid INTO entry FROM audit_entries a WHERE a.id=NEW.audit_entry_id;
 IF NOT FOUND OR entry.organization_id IS DISTINCT FROM NEW.organization_id OR entry.user_id IS DISTINCT FROM NEW.actor_id
 OR entry.action IS DISTINCT FROM NEW.action OR entry.object_type IS DISTINCT FROM 'agar_cdp_record'
 OR entry.object_id IS DISTINCT FROM NEW.record_id::text OR entry.outcome IS DISTINCT FROM 'ok'
 OR entry.diff->>'operationId' IS DISTINCT FROM NEW.id::text OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user'
 OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.actor_id::text OR entry.diff->>'requestFingerprint' IS DISTINCT FROM NEW.request_fingerprint
 OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text
 OR entry.insert_xid::numeric IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296) THEN
  RAISE EXCEPTION 'Invalid transaction-bound AGAR audit' USING ERRCODE='23514'; END IF;
 SELECT agar_cdp_native_row(to_jsonb(r)) INTO actual_before FROM agar_cdp_record r WHERE r.id=NEW.record_id
  AND r.profile_id=NEW.profile_id AND r.organization_id=NEW.organization_id FOR NO KEY UPDATE;
 before_state=entry.diff->'before';after_state=entry.diff->'after';
 IF before_state IS DISTINCT FROM coalesce(actual_before,'null'::jsonb) OR jsonb_typeof(after_state) IS DISTINCT FROM 'object'
 OR coalesce(NEW.before_record,'null'::jsonb) IS DISTINCT FROM before_state OR NEW.after_record IS DISTINCT FROM after_state
 OR agar_cdp_native_row(after_state) IS DISTINCT FROM after_state THEN
  RAISE EXCEPTION 'AGAR complete before/after snapshot differs' USING ERRCODE='23514'; END IF;
 after_row=jsonb_populate_record(null::agar_cdp_record,after_state);
 IF after_row.id IS DISTINCT FROM NEW.record_id OR after_row.profile_id IS DISTINCT FROM NEW.profile_id OR after_row.organization_id IS DISTINCT FROM NEW.organization_id
 OR after_row.product_line_identity_id IS NULL OR after_row.kind IS NULL OR after_row.status IS NULL OR after_row.source IS NULL OR after_row.requested_by_manufacturer IS NULL
 OR after_row.created_at IS NULL OR after_row.updated_at IS NULL OR after_row.updated_at<after_row.created_at OR entry.at IS DISTINCT FROM after_row.updated_at
 OR NEW.recorded_at IS DISTINCT FROM after_row.updated_at OR (after_row.status='requested' AND NOT after_row.requested_by_manufacturer)
 OR (after_row.source='expert' AND after_row.recorded_by IS NULL) OR length(after_row.comment)>10000
 OR after_row.execution_percent NOT BETWEEN 0 AND 100 THEN
  RAISE EXCEPTION 'Invalid scoped AGAR business after_row/clock' USING ERRCODE='23514'; END IF;
 IF NEW.action='agar_cdp.updated' THEN
  IF actual_before IS NULL OR (after_state-ARRAY['status','execution_percent','report_file_id','report_file_version_id','comment','updated_at'])
    IS DISTINCT FROM (actual_before-ARRAY['status','execution_percent','report_file_id','report_file_version_id','comment','updated_at'])
   OR after_row.updated_at<=(actual_before->>'updated_at')::timestamptz THEN
   RAISE EXCEPTION 'Ordinary SME update changes original kind/product/provenance or clock' USING ERRCODE='23514'; END IF;
  -- This is an ordinary SME write rule. A future trusted Stage9 request gets its own operation path; no schema-wide immutable boolean.
 ELSIF NEW.action='agar_cdp.created' THEN
  IF actual_before IS NOT NULL OR after_row.kind IS DISTINCT FROM 'agar'::agar_cdp_kind OR after_row.source IS DISTINCT FROM 'expert'::agar_cdp_source
   OR after_row.recorded_by IS DISTINCT FROM NEW.actor_id OR after_row.created_at IS DISTINCT FROM after_row.updated_at
   OR after_row.requested_by_manufacturer IS DISTINCT FROM false OR after_row.status='requested' THEN
   RAISE EXCEPTION 'Invalid new expert AGAR provenance' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM product_line_identity i JOIN product_line l ON l.identity_id=i.id AND l.organization_id=i.organization_id
   JOIN section_revision r ON r.id=l.section_revision_id AND r.organization_id=l.organization_id
   JOIN profile_section s ON s.id=r.profile_section_id AND s.organization_id=r.organization_id AND s.kind='products'
   WHERE i.id=after_row.product_line_identity_id AND i.profile_id=NEW.profile_id AND i.organization_id=NEW.organization_id
    AND s.profile_id=NEW.profile_id FOR SHARE OF i,l,r,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'AGAR requires established canonical product meaning' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'Unknown AGAR operation' USING ERRCODE='23514'; END IF;
 NEW.before_record_hash=agar_cdp_row_hash(before_state);NEW.after_record_hash=agar_cdp_row_hash(after_state);
 NEW.before_file_object_id=(before_state->>'report_file_id')::uuid;NEW.before_file_version_id=(before_state->>'report_file_version_id')::uuid;
 NEW.after_file_object_id=after_row.report_file_id;NEW.after_file_version_id=after_row.report_file_version_id;
 PERFORM 1 FROM file_object WHERE id IN(NEW.before_file_object_id,NEW.after_file_object_id) ORDER BY id FOR SHARE;
 IF EXISTS(SELECT 1 FROM file_object WHERE id IN(NEW.before_file_object_id,NEW.after_file_object_id) AND purge_requested_at IS NOT NULL) THEN
  RAISE EXCEPTION 'AGAR report is claimed for purge' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM file_version WHERE id IN(NEW.before_file_version_id,NEW.after_file_version_id) ORDER BY id FOR SHARE;
 IF after_row.report_file_id IS NULL THEN
  IF after_row.report_file_version_id IS NOT NULL THEN RAISE EXCEPTION 'Orphan AGAR report pin' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT f.organization_id,f.purpose,f.data_class,v.id,v.storage_verified_at,coalesce(v.detected_media_type,v.declared_media_type) AS media_type,v.byte_size INTO report
   FROM file_object f LEFT JOIN file_version v ON v.file_object_id=f.id AND v.id=after_row.report_file_version_id WHERE f.id=after_row.report_file_id;
  IF NOT FOUND OR report.organization_id IS DISTINCT FROM NEW.organization_id OR report.purpose IS DISTINCT FROM 'agar_cdp_report'::file_purpose
   OR report.data_class IS DISTINCT FROM 'c_imbc'::data_class THEN RAISE EXCEPTION 'Foreign/purpose/class AGAR report' USING ERRCODE='23514'; END IF;
  IF after_row.report_file_version_id IS NULL THEN
   IF after_row.source<>'migration' OR actual_before IS NULL OR actual_before->>'report_file_id' IS DISTINCT FROM after_row.report_file_id::text
    OR actual_before->>'report_file_version_id' IS NOT NULL THEN
    RAISE EXCEPTION 'Unreconciled report cannot be newly attached' USING ERRCODE='23514'; END IF;
  ELSE
   IF report.id IS NULL OR report.byte_size NOT BETWEEN 1 AND 26214400
    OR report.media_type IS NULL OR report.media_type NOT IN('application/pdf','image/jpeg','image/png',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') THEN
    RAISE EXCEPTION 'AGAR report is not an exact valid file version' USING ERRCODE='23514'; END IF;
   IF actual_before->>'report_file_id' IS NOT DISTINCT FROM after_row.report_file_id::text THEN
    IF actual_before->>'report_file_version_id' IS DISTINCT FROM after_row.report_file_version_id::text THEN
     RAISE EXCEPTION 'Unchanged report must retain its exact pin' USING ERRCODE='23514'; END IF;
   ELSE
    IF report.storage_verified_at IS NULL THEN RAISE EXCEPTION 'New AGAR report content is unavailable' USING ERRCODE='23514'; END IF;
    SELECT id INTO latest FROM file_version WHERE file_object_id=after_row.report_file_id ORDER BY version_number DESC LIMIT 1 FOR SHARE;
    IF latest IS DISTINCT FROM after_row.report_file_version_id THEN RAISE EXCEPTION 'Changed report requires exact latest registered version' USING ERRCODE='23514'; END IF;
   END IF;
  END IF;
 END IF;
 IF entry.diff->'beforeView' IS DISTINCT FROM agar_cdp_record_view(before_state)
 OR entry.diff->'afterView' IS DISTINCT FROM agar_cdp_record_view(after_state) OR NEW.response_receipt IS DISTINCT FROM entry.diff->'afterView' THEN
  RAISE EXCEPTION 'AGAR receipt differs from exact native after_row/pins' USING ERRCODE='23514'; END IF;
 NEW.response_hash=agar_cdp_row_hash(NEW.response_receipt);RETURN NEW;
 END $$;
--> statement-breakpoint
CREATE TRIGGER a_agar_cdp_operation_seal BEFORE INSERT ON agar_cdp_operation FOR EACH ROW EXECUTE FUNCTION agar_cdp_operation_seal();
--> statement-breakpoint
CREATE FUNCTION agar_cdp_record_guard() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE op agar_cdp_operation%ROWTYPE; before_state jsonb;
 BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'AGAR records/history cannot be deleted' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN before_state=agar_cdp_native_row(to_jsonb(OLD)); END IF;
 SELECT * INTO op FROM agar_cdp_operation WHERE id=nullif(current_setting('imbc.agar_cdp_operation_id',true),'')::uuid
  AND record_id=NEW.id AND profile_id=NEW.profile_id AND organization_id=NEW.organization_id AND transaction_id=pg_current_xact_id()::text;
 IF NOT FOUND OR agar_cdp_row_hash(before_state) IS DISTINCT FROM op.before_record_hash
  OR agar_cdp_row_hash(agar_cdp_native_row(to_jsonb(NEW))) IS DISTINCT FROM op.after_record_hash THEN
  RAISE EXCEPTION 'AGAR mutation requires exact current transaction seal' USING ERRCODE='23514'; END IF;RETURN NEW;
 END $$;
--> statement-breakpoint
CREATE TRIGGER a_agar_cdp_record_guard BEFORE INSERT OR UPDATE OR DELETE ON agar_cdp_record FOR EACH ROW EXECUTE FUNCTION agar_cdp_record_guard();
--> statement-breakpoint
CREATE FUNCTION agar_cdp_operation_complete() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE actual jsonb;
 BEGIN
 SELECT agar_cdp_native_row(to_jsonb(r)) INTO actual FROM agar_cdp_record r WHERE r.id=NEW.record_id AND r.profile_id=NEW.profile_id AND r.organization_id=NEW.organization_id;
 IF NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text OR agar_cdp_row_hash(actual) IS DISTINCT FROM NEW.after_record_hash THEN
  RAISE EXCEPTION 'AGAR commit differs from sealed final after_row' USING ERRCODE='23514'; END IF;RETURN NULL;
 END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER agar_cdp_operation_complete AFTER INSERT ON agar_cdp_operation DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION agar_cdp_operation_complete();
--> statement-breakpoint
CREATE FUNCTION agar_cdp_append_only() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN RAISE EXCEPTION 'AGAR operation/provenance is append-only' USING ERRCODE='23514'; END $$;
--> statement-breakpoint
CREATE TRIGGER agar_cdp_operation_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON agar_cdp_operation FOR EACH STATEMENT EXECUTE FUNCTION agar_cdp_append_only();
--> statement-breakpoint
CREATE TRIGGER agar_cdp_record_no_truncate BEFORE TRUNCATE ON agar_cdp_record FOR EACH STATEMENT EXECUTE FUNCTION agar_cdp_append_only();
--> statement-breakpoint
SELECT install_file_binding_guards();

--> statement-breakpoint
-- Unnumbered Root proposal appended after the canonical AGAR tables/seals.
-- The validated catalog publication marker and exact current verified pointers define public membership.
-- Source records/report metadata are never copied into this two-column Class A projection.
-- This relational predicate mirrors validateProfileRevisionGraph for the current seven verified revisions.
CREATE FUNCTION agar_cdp_verified_graph_valid(target_profile uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
  WITH scoped AS (SELECT id,organization_id FROM manufacturer_profile WHERE id=target_profile),
  revisions AS (
    SELECT revision.id,section.kind,section.organization_id FROM scoped profile
    JOIN profile_section section ON section.profile_id=profile.id AND section.organization_id=profile.organization_id
    JOIN section_revision revision ON revision.id=section.verified_revision_id AND revision.profile_section_id=section.id
      AND revision.organization_id=section.organization_id AND revision.state='verified'
  ),
  sites AS (
    SELECT revision.id AS revision_id,site.identity_id,identity.id IS NOT NULL AS scope_valid
    FROM revisions revision JOIN main_information main ON main.section_revision_id=revision.id AND main.organization_id=revision.organization_id
    JOIN production_site site ON site.main_information_id=main.id AND site.organization_id=main.organization_id
    LEFT JOIN production_site_identity identity ON identity.id=site.identity_id AND identity.organization_id=site.organization_id
      AND identity.profile_id=target_profile
  ),
  products AS (
    SELECT revision.id AS revision_id,line.id,line.organization_id,line.production_site_identity_id,line.identity_id,
      identity.id IS NOT NULL AS scope_valid
    FROM revisions revision JOIN product_line line ON line.section_revision_id=revision.id AND line.organization_id=revision.organization_id
    LEFT JOIN product_line_identity identity ON identity.id=line.identity_id AND identity.organization_id=line.organization_id
      AND identity.profile_id=target_profile
  ),
  certificates AS (
    SELECT revision.id AS revision_id,certificate.identity_id,identity.id IS NOT NULL AS scope_valid,
      coalesce(certificate."group"='product' AND NOT certificate.not_held,false) AS usable
    FROM revisions revision JOIN certificate ON certificate.section_revision_id=revision.id AND certificate.organization_id=revision.organization_id
    LEFT JOIN certificate_identity identity ON identity.id=certificate.identity_id AND identity.organization_id=certificate.organization_id
      AND identity.profile_id=target_profile
  ),
  equipment AS (
    SELECT revision.id AS revision_id,item.id,item.organization_id
    FROM revisions revision JOIN equipment_item item ON item.section_revision_id=revision.id AND item.organization_id=revision.organization_id
  )
  SELECT (SELECT count(*)=7 AND count(DISTINCT kind)=7 FROM revisions)
    AND NOT EXISTS(SELECT 1 FROM sites WHERE NOT scope_valid)
    AND NOT EXISTS(SELECT 1 FROM products WHERE NOT scope_valid)
    AND NOT EXISTS(SELECT 1 FROM certificates WHERE NOT scope_valid)
    AND NOT EXISTS(
      SELECT 1 FROM products line WHERE line.revision_id=(SELECT id FROM revisions WHERE kind='products')
        AND line.production_site_identity_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM sites site WHERE site.revision_id=(SELECT id FROM revisions WHERE kind='main_information')
          AND site.scope_valid AND site.identity_id=line.production_site_identity_id)
    )
    AND NOT EXISTS(
      SELECT 1 FROM products line JOIN product_line_certificate link ON link.product_line_id=line.id AND link.organization_id=line.organization_id
      WHERE line.revision_id=(SELECT id FROM revisions WHERE kind='products')
        AND NOT EXISTS(SELECT 1 FROM certificates certificate WHERE certificate.revision_id=(SELECT id FROM revisions WHERE kind='certificates')
          AND certificate.scope_valid AND certificate.usable AND certificate.identity_id=link.certificate_identity_id)
    )
    AND NOT EXISTS(
      SELECT 1 FROM equipment item JOIN equipment_product_line link ON link.equipment_item_id=item.id AND link.organization_id=item.organization_id
      WHERE item.revision_id=(SELECT id FROM revisions WHERE kind='production')
        AND NOT EXISTS(SELECT 1 FROM products line WHERE line.revision_id=(SELECT id FROM revisions WHERE kind='products')
          AND line.scope_valid AND line.identity_id=link.product_line_identity_id)
    )
$$;
--> statement-breakpoint
CREATE FUNCTION agar_cdp_expected_tier3(target_profile uuid)
RETURNS TABLE(product_line_identity_id uuid) LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT line.identity_id
  FROM manufacturer_profile profile
  JOIN catalog_visible published ON published.profile_id=profile.id AND published.organization_id=profile.organization_id
  JOIN due_diligence_record diligence ON diligence.profile_id=profile.id AND diligence.organization_id=profile.organization_id
  JOIN profile_section products ON products.profile_id=profile.id AND products.organization_id=profile.organization_id AND products.kind='products'
  JOIN section_revision revision ON revision.id=products.verified_revision_id AND revision.profile_section_id=products.id
    AND revision.organization_id=products.organization_id AND revision.state='verified'
  JOIN product_line line ON line.section_revision_id=revision.id AND line.organization_id=profile.organization_id
  JOIN product_line_identity identity ON identity.id=line.identity_id AND identity.profile_id=profile.id
    AND identity.organization_id=profile.organization_id
  JOIN agar_cdp_record assessment ON assessment.product_line_identity_id=identity.id AND assessment.profile_id=profile.id
    AND assessment.organization_id=profile.organization_id
  WHERE profile.id=target_profile AND profile.status='verified' AND profile.verified_at IS NOT NULL
    AND agar_cdp_verified_graph_valid(target_profile)
    AND diligence.result IN ('green','amber')
    AND assessment.status IN ('report_issued','recommendations_in_progress','recommendation_issued')
    AND published.card->'verifiedRevisionIds'=(
      SELECT jsonb_object_agg(section.kind,current_revision.id)
      FROM profile_section section JOIN section_revision current_revision ON current_revision.id=section.verified_revision_id
        AND current_revision.profile_section_id=section.id AND current_revision.organization_id=section.organization_id
        AND current_revision.state='verified'
      WHERE section.profile_id=profile.id AND section.organization_id=profile.organization_id
      HAVING count(*)=7 AND count(DISTINCT section.kind)=7
    )
$$;
--> statement-breakpoint
CREATE FUNCTION agar_cdp_refresh_tier3(target_profile uuid) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  -- Existing and new writers serialize through the same profile lock, including mixed-release DD/Review.
  PERFORM 1 FROM manufacturer_profile WHERE id=target_profile FOR NO KEY UPDATE;
  DELETE FROM catalog_tier3_product WHERE profile_id=target_profile;
  INSERT INTO catalog_tier3_product(profile_id,product_line_identity_id)
    SELECT target_profile,expected.product_line_identity_id FROM agar_cdp_expected_tier3(target_profile) expected;
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_cdp_sync_tier3_trigger() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target_profile uuid;
BEGIN
  IF TG_TABLE_NAME='manufacturer_profile' THEN
    target_profile=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
  ELSE
    target_profile=CASE WHEN TG_OP='DELETE' THEN OLD.profile_id ELSE NEW.profile_id END;
  END IF;
  PERFORM agar_cdp_refresh_tier3(target_profile);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_cdp_tier3_row_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Tier 3 membership is derived';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM agar_cdp_expected_tier3(NEW.profile_id) expected
    WHERE expected.product_line_identity_id=NEW.product_line_identity_id) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Tier 3 membership does not match current verified products';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION agar_cdp_tier3_final_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE target_profile uuid;
BEGIN
  target_profile=CASE WHEN TG_OP='DELETE' THEN OLD.profile_id ELSE NEW.profile_id END;
  IF EXISTS(
    (SELECT expected.product_line_identity_id FROM agar_cdp_expected_tier3(target_profile) expected
     EXCEPT SELECT stored.product_line_identity_id FROM catalog_tier3_product stored WHERE stored.profile_id=target_profile)
    UNION ALL
    (SELECT stored.product_line_identity_id FROM catalog_tier3_product stored WHERE stored.profile_id=target_profile
     EXCEPT SELECT expected.product_line_identity_id FROM agar_cdp_expected_tier3(target_profile) expected)
  ) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='Incomplete current tier 3 projection';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER agar_cdp_record_tier3_sync AFTER INSERT OR UPDATE ON agar_cdp_record
  FOR EACH ROW EXECUTE FUNCTION agar_cdp_sync_tier3_trigger();
--> statement-breakpoint
CREATE TRIGGER agar_cdp_catalog_tier3_sync AFTER INSERT OR UPDATE OR DELETE ON catalog_visible
  FOR EACH ROW EXECUTE FUNCTION agar_cdp_sync_tier3_trigger();
--> statement-breakpoint
CREATE TRIGGER agar_cdp_sections_tier3_sync AFTER INSERT OR UPDATE OF verified_revision_id OR DELETE ON profile_section
  FOR EACH ROW EXECUTE FUNCTION agar_cdp_sync_tier3_trigger();
--> statement-breakpoint
CREATE TRIGGER agar_cdp_profile_tier3_sync AFTER UPDATE OF status,verified_at ON manufacturer_profile
  FOR EACH ROW EXECUTE FUNCTION agar_cdp_sync_tier3_trigger();
--> statement-breakpoint
CREATE TRIGGER agar_cdp_diligence_tier3_sync AFTER INSERT OR UPDATE OF result OR DELETE ON due_diligence_record
  FOR EACH ROW EXECUTE FUNCTION agar_cdp_sync_tier3_trigger();
--> statement-breakpoint
CREATE TRIGGER agar_cdp_tier3_row_guard BEFORE INSERT OR UPDATE ON catalog_tier3_product
  FOR EACH ROW EXECUTE FUNCTION agar_cdp_tier3_row_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER agar_cdp_tier3_final_guard AFTER INSERT OR UPDATE OR DELETE ON catalog_tier3_product
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION agar_cdp_tier3_final_guard();
--> statement-breakpoint
-- Rebuild approved canonical data only; raw legacy rows and unresolved migration sources are untouched.
SELECT agar_cdp_refresh_tier3(scoped.profile_id)
  FROM (SELECT DISTINCT profile_id FROM agar_cdp_record) scoped;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agar_cdp_expected_tier3(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agar_cdp_verified_graph_valid(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agar_cdp_refresh_tier3(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agar_cdp_sync_tier3_trigger() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agar_cdp_tier3_row_guard() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION agar_cdp_tier3_final_guard() FROM PUBLIC;
