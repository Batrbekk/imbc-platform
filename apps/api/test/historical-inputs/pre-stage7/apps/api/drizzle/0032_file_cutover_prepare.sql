CREATE TABLE "file_cutover_state" (
	"id" text PRIMARY KEY NOT NULL,
	"phase" text NOT NULL,
	"source_commit" text NOT NULL,
	"prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"legacy_drained_at" timestamp with time zone,
	"legacy_queues_retired_at" timestamp with time zone,
	"finalized_at" timestamp with time zone,
	CONSTRAINT "file_cutover_singleton_ck" CHECK ("file_cutover_state"."id"='073fe16'),
	CONSTRAINT "file_cutover_phase_ck" CHECK ("file_cutover_state"."phase" in ('prepared','finalized') and ("file_cutover_state"."phase"='finalized')=("file_cutover_state"."finalized_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "file_scan_migration_archive" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"file_object_id" uuid NOT NULL,
	"original_row" jsonb NOT NULL,
	"original_row_hash" text NOT NULL,
	"file_object_row" jsonb NOT NULL,
	"file_object_row_hash" text NOT NULL,
	"original_scan_state" text NOT NULL,
	"original_scanned_at" timestamp with time zone,
	"original_rejection_reason" text,
	"source_commit" text NOT NULL,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_scan_archive_hash_ck" CHECK ("file_scan_migration_archive"."original_row_hash" ~ '^[0-9a-f]{64}$' and "file_scan_migration_archive"."file_object_row_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "file_scan_archive_state_ck" CHECK ("file_scan_migration_archive"."original_scan_state" in ('pending','passed','rejected'))
);
--> statement-breakpoint
CREATE TABLE "file_scan_queue_archive" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"schema_name" text NOT NULL,
	"queue_name" text NOT NULL,
	"object_kind" text NOT NULL,
	"object_id" text NOT NULL,
	"original_row" jsonb NOT NULL,
	"original_row_hash" text NOT NULL,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_scan_queue_archive_hash_ck" CHECK ("file_scan_queue_archive"."original_row_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "file_scan_queue_archive_kind_ck" CHECK ("file_scan_queue_archive"."object_kind" in ('queue','job','schedule'))
);
--> statement-breakpoint
CREATE TABLE "file_storage_reconciliation" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"version_id" uuid NOT NULL,
	"original_row_hash" text NOT NULL,
	"result" text NOT NULL,
	"source_bucket" text,
	"destination_bucket" text NOT NULL,
	"observed_byte_size" bigint,
	"observed_checksum" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "file_storage_reconciliation_result_ck" CHECK ("file_storage_reconciliation"."result" in ('verified','missing','checksum_mismatch','size_mismatch','type_unavailable','storage_unavailable')),
	CONSTRAINT "file_storage_reconciliation_hash_ck" CHECK ("file_storage_reconciliation"."original_row_hash" ~ '^[0-9a-f]{64}$'
    and ("file_storage_reconciliation"."observed_checksum" is null or "file_storage_reconciliation"."observed_checksum" ~ '^[0-9a-f]{64}$')),
	CONSTRAINT "file_storage_reconciliation_size_ck" CHECK ("file_storage_reconciliation"."observed_byte_size" is null or "file_storage_reconciliation"."observed_byte_size" >= 0),
	CONSTRAINT "file_storage_reconciliation_verified_ck" CHECK ("file_storage_reconciliation"."result"<>'verified' or ("file_storage_reconciliation"."observed_byte_size" is not null and "file_storage_reconciliation"."observed_checksum" is not null))
);
--> statement-breakpoint
ALTER TABLE "file_version" ADD COLUMN "storage_verified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_survey_operation" ADD COLUMN "view_contract_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "file_scan_queue_archive_fact_uq" ON "file_scan_queue_archive" USING btree ("schema_name","object_kind","object_id","original_row_hash");--> statement-breakpoint
CREATE INDEX "file_storage_reconciliation_version_idx" ON "file_storage_reconciliation" USING btree ("version_id","checked_at","id");
--> statement-breakpoint
-- Original source facts are preserved before active scan columns are retired.
INSERT INTO file_cutover_state(id,phase,source_commit)
VALUES('073fe16','prepared','073fe16c097293c17474002438a35b0e6116c1f1');
--> statement-breakpoint
INSERT INTO file_scan_migration_archive(version_id,file_object_id,original_row,original_row_hash,file_object_row,file_object_row_hash,
  original_scan_state,original_scanned_at,original_rejection_reason,source_commit)
SELECT v.id,v.file_object_id,to_jsonb(v)-'storage_verified_at',
  encode(sha256(convert_to((to_jsonb(v)-'storage_verified_at')::text,'UTF8')),'hex'),
  to_jsonb(f),encode(sha256(convert_to(to_jsonb(f)::text,'UTF8')),'hex'),
  v.scan_state::text,v.scanned_at,v.rejection_reason::text,'073fe16c097293c17474002438a35b0e6116c1f1'
FROM file_version v JOIN file_object f ON f.id=v.file_object_id;
--> statement-breakpoint
CREATE FUNCTION file_cutover_evidence_immutable() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'Immutable private file cutover evidence' USING ERRCODE='23514'; END $$;
--> statement-breakpoint
CREATE TRIGGER file_scan_archive_immutable BEFORE UPDATE OR DELETE ON file_scan_migration_archive
FOR EACH ROW EXECUTE FUNCTION file_cutover_evidence_immutable();
CREATE TRIGGER file_storage_reconciliation_immutable BEFORE UPDATE OR DELETE ON file_storage_reconciliation
FOR EACH ROW EXECUTE FUNCTION file_cutover_evidence_immutable();
CREATE TRIGGER file_scan_queue_archive_immutable BEFORE UPDATE OR DELETE ON file_scan_queue_archive
FOR EACH ROW EXECUTE FUNCTION file_cutover_evidence_immutable();
--> statement-breakpoint
CREATE FUNCTION file_storage_reconciliation_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE captured file_scan_migration_archive%ROWTYPE;
BEGIN
  SELECT * INTO captured FROM file_scan_migration_archive WHERE version_id=NEW.version_id;
  IF NOT FOUND OR captured.original_row_hash IS DISTINCT FROM NEW.original_row_hash
    OR captured.original_row_hash IS DISTINCT FROM encode(sha256(convert_to(captured.original_row::text,'UTF8')),'hex') THEN
    RAISE EXCEPTION 'Reconciliation requires exact archived version provenance' USING ERRCODE='23514';
  END IF;
  IF NEW.result='verified' AND (NEW.observed_checksum IS DISTINCT FROM captured.original_row->>'checksum'
    OR NEW.observed_byte_size IS DISTINCT FROM (captured.original_row->>'byte_size')::bigint) THEN
    RAISE EXCEPTION 'Verified storage observation differs from exact original checksum or size' USING ERRCODE='23514';
  END IF;
  IF NEW.checked_at<captured.archived_at OR NEW.checked_at>clock_timestamp() THEN
    RAISE EXCEPTION 'Reconciliation observation time is invalid' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER file_storage_reconciliation_guard BEFORE INSERT ON file_storage_reconciliation
FOR EACH ROW EXECUTE FUNCTION file_storage_reconciliation_guard();
--> statement-breakpoint
CREATE FUNCTION file_version_registered_guard() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE trusted_owner boolean;
BEGIN
  -- A controlled migrator/reconciliation owner can register captured legacy facts. Ordinary app accounts cannot.
  SELECT pg_has_role(current_user,c.relowner,'USAGE') INTO trusted_owner
    FROM pg_class c WHERE c.oid='public.file_version'::regclass;
  IF TG_OP='INSERT' THEN
    IF NOT trusted_owner AND NEW.storage_verified_at IS NULL THEN
      RAISE EXCEPTION 'File version requires completed private registration' USING ERRCODE='23514';
    END IF;
    IF NEW.storage_verified_at IS NOT NULL AND (NEW.storage_verified_at<NEW.uploaded_at OR NEW.storage_verified_at>clock_timestamp()) THEN
      RAISE EXCEPTION 'File private registration time is invalid' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  ELSIF TG_OP='UPDATE' THEN
    IF NOT trusted_owner AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'Registered file version metadata is immutable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  ELSE
    IF NOT trusted_owner AND (NOT EXISTS(SELECT 1 FROM file_object WHERE id=OLD.file_object_id AND purge_requested_at IS NOT NULL)
      OR file_has_references(OLD.file_object_id)) THEN
      RAISE EXCEPTION 'File version deletion requires an unreferenced purge claim' USING ERRCODE='23514';
    END IF;
    RETURN OLD;
  END IF;
END $$;
--> statement-breakpoint
CREATE TRIGGER file_version_registered_guard BEFORE INSERT OR UPDATE OR DELETE ON file_version
FOR EACH ROW EXECUTE FUNCTION file_version_registered_guard();
--> statement-breakpoint
CREATE FUNCTION file_content_available(target_version uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM file_version v JOIN file_object f ON f.id=v.file_object_id
   WHERE v.id=target_version AND v.storage_verified_at IS NOT NULL AND f.purge_requested_at IS NULL)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION file_cutover_evidence_immutable(),file_storage_reconciliation_guard(),file_version_registered_guard(),
  file_content_available(uuid) FROM PUBLIC;
