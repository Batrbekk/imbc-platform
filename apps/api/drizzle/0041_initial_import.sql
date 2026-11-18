-- Stage8 draft. Execute after the actual 0037 base on the focused stand; do not fabricate 0038-0040 metadata.
-- Typed additive DDL generated offline from truthful0–37; scratch technical index38 is not release/join metadata.
CREATE TABLE "import_apply_run" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"batch_id" uuid NOT NULL,
	"source_kind" text NOT NULL,
	"sme_seal_id" uuid NOT NULL,
	"acceptance_id" uuid NOT NULL,
	"manifest_sha256" text NOT NULL,
	"applied_by" uuid NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	"report" jsonb NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "import_apply_run_batch_id_unique" UNIQUE("batch_id"),
	CONSTRAINT "import_apply_run_source_kind_unique" UNIQUE("source_kind"),
	CONSTRAINT "import_apply_run_id_batch_id_unique" UNIQUE("id","batch_id")
);
--> statement-breakpoint
CREATE TABLE "import_attestation" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"batch_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"manifest_sha256" text NOT NULL,
	"manifest" jsonb NOT NULL,
	"detail" jsonb NOT NULL,
	"attested_by" uuid NOT NULL,
	"attested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "import_attestation_batch_id_kind_unique" UNIQUE("batch_id","kind"),
	CONSTRAINT "import_attestation_id_batch_id_unique" UNIQUE("id","batch_id"),
	CONSTRAINT "import_attestation_kind_check" CHECK ("import_attestation"."kind" in ('sme_seal','imbc_acceptance')),
	CONSTRAINT "import_attestation_manifest_sha256_check" CHECK ("import_attestation"."manifest_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "import_batch" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"source_kind" text NOT NULL,
	"source_filename" text NOT NULL,
	"source_sha256" text NOT NULL,
	"source_bytes" integer NOT NULL,
	"sheet_name" text NOT NULL,
	"source_metadata" jsonb NOT NULL,
	"trial" boolean DEFAULT true NOT NULL,
	"row_count" integer NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_by" uuid NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "import_batch_source_kind_source_sha256_unique" UNIQUE("source_kind","source_sha256"),
	CONSTRAINT "import_batch_id_source_kind_unique" UNIQUE("id","source_kind"),
	CONSTRAINT "import_batch_source_kind_check" CHECK ("import_batch"."source_kind" in ('manufacturer','lps')),
	CONSTRAINT "import_batch_source_sha256_check" CHECK ("import_batch"."source_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "import_batch_source_bytes_check" CHECK ("import_batch"."source_bytes">0 and "import_batch"."source_bytes"<=16777216),
	CONSTRAINT "import_batch_trial_check" CHECK ("import_batch"."trial"),
	CONSTRAINT "import_batch_row_count_check" CHECK ("import_batch"."row_count" between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "import_cooperation_fact" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"batch_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"accepted_attestation_id" uuid NOT NULL,
	"confirmed" boolean DEFAULT true NOT NULL,
	"source" text DEFAULT 'migration' NOT NULL,
	CONSTRAINT "import_cooperation_fact_row_id_operator_organization_id_unique" UNIQUE("row_id","operator_organization_id"),
	CONSTRAINT "import_cooperation_fact_confirmed_check" CHECK ("import_cooperation_fact"."confirmed"),
	CONSTRAINT "import_cooperation_fact_source_check" CHECK ("import_cooperation_fact"."source"='migration')
);
--> statement-breakpoint
CREATE TABLE "import_pdf_map_batch" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"batch_id" uuid NOT NULL,
	"accepted_attestation_id" uuid NOT NULL,
	"source_filename" text NOT NULL,
	"source_sha256" text NOT NULL,
	"source_bytes" integer NOT NULL,
	"source_metadata" jsonb NOT NULL,
	"row_count" integer NOT NULL,
	"staged_by" uuid NOT NULL,
	"staged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "import_pdf_map_batch_batch_id_source_sha256_unique" UNIQUE("batch_id","source_sha256"),
	CONSTRAINT "import_pdf_map_batch_id_batch_id_unique" UNIQUE("id","batch_id"),
	CONSTRAINT "import_pdf_map_batch_source_sha256_check" CHECK ("import_pdf_map_batch"."source_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "import_pdf_map_batch_row_count_check" CHECK ("import_pdf_map_batch"."row_count" between 1 and 2000),
	CONSTRAINT "import_pdf_map_batch_source_bytes_check" CHECK ("import_pdf_map_batch"."source_bytes" between 1 and 16777216)
);
--> statement-breakpoint
CREATE TABLE "import_pdf_map_resolution" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"row_id" uuid NOT NULL,
	"map_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"accepted_attestation_id" uuid NOT NULL,
	"survey_record_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"file_object_id" uuid NOT NULL,
	"file_version_id" uuid NOT NULL,
	"detail" jsonb NOT NULL,
	"receipt" jsonb NOT NULL,
	"before_record" jsonb NOT NULL,
	"after_record" jsonb NOT NULL,
	"resolved_by" uuid NOT NULL,
	"resolved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "import_pdf_map_resolution_row_id_unique" UNIQUE("row_id")
);
--> statement-breakpoint
CREATE TABLE "import_pdf_map_row" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"map_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"source_row_number" integer NOT NULL,
	"raw" jsonb NOT NULL,
	"raw_sha256" text NOT NULL,
	CONSTRAINT "import_pdf_map_row_map_id_source_row_number_unique" UNIQUE("map_id","source_row_number"),
	CONSTRAINT "import_pdf_map_row_id_map_id_batch_id_unique" UNIQUE("id","map_id","batch_id"),
	CONSTRAINT "import_pdf_map_row_source_row_number_check" CHECK ("import_pdf_map_row"."source_row_number" between 2 and 2001),
	CONSTRAINT "import_pdf_map_row_raw_sha256_check" CHECK ("import_pdf_map_row"."raw_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "import_resolution" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"batch_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"detail" jsonb NOT NULL,
	"resolved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by" uuid NOT NULL,
	"supersedes_id" uuid,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "import_resolution_id_batch_id_unique" UNIQUE("id","batch_id"),
	CONSTRAINT "import_resolution_supersedes_id_unique" UNIQUE("supersedes_id"),
	CONSTRAINT "import_resolution_kind_check" CHECK ("import_resolution"."kind"='row_plan')
);
--> statement-breakpoint
CREATE TABLE "import_row" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"batch_id" uuid NOT NULL,
	"bin" text,
	"sheet_name" text NOT NULL,
	"excel_row_number" integer NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"raw" jsonb NOT NULL,
	"flags" jsonb NOT NULL,
	"raw_sha256" text NOT NULL,
	CONSTRAINT "import_row_batch_id_sheet_name_excel_row_number_unique" UNIQUE("batch_id","sheet_name","excel_row_number"),
	CONSTRAINT "import_row_id_batch_id_unique" UNIQUE("id","batch_id"),
	CONSTRAINT "import_row_excel_row_number_check" CHECK ("import_row"."excel_row_number">1),
	CONSTRAINT "import_row_outcome_check" CHECK ("import_row"."outcome" in ('imported','flagged','rejected')),
	CONSTRAINT "import_row_raw_sha256_check" CHECK ("import_row"."raw_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "import_source_link" (
	"row_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"target_id" uuid NOT NULL,
	CONSTRAINT "import_source_link_row_id_target_id_pk" PRIMARY KEY("row_id","target_id")
);
--> statement-breakpoint
CREATE TABLE "import_target" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"batch_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"scope_key" text NOT NULL,
	"target_id" uuid NOT NULL,
	"organization_id" uuid,
	"payload_sha256" text NOT NULL,
	CONSTRAINT "import_target_batch_id_target_kind_scope_key_unique" UNIQUE("batch_id","target_kind","scope_key"),
	CONSTRAINT "import_target_id_batch_id_unique" UNIQUE("id","batch_id"),
	CONSTRAINT "import_target_target_kind_check" CHECK ("import_target"."target_kind" in ('manufacturer_profile','product_line_identity','lps_company','lps_entry','site_survey_record','imbc_note','migration_cooperation_fact','agar_cdp_record','certificate_identity')),
	CONSTRAINT "import_target_payload_sha256_check" CHECK ("import_target"."payload_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "import_apply_run" ADD CONSTRAINT "import_apply_run_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_apply_run" ADD CONSTRAINT "import_apply_run_applied_by_user_accounts_id_fk" FOREIGN KEY ("applied_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_apply_run" ADD CONSTRAINT "import_apply_run_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_apply_run" ADD CONSTRAINT "import_apply_run_batch_id_source_kind_import_batch_id_source_kind_fk" FOREIGN KEY ("batch_id","source_kind") REFERENCES "public"."import_batch"("id","source_kind") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_apply_run" ADD CONSTRAINT "import_apply_run_sme_seal_id_batch_id_import_attestation_id_batch_id_fk" FOREIGN KEY ("sme_seal_id","batch_id") REFERENCES "public"."import_attestation"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_apply_run" ADD CONSTRAINT "import_apply_run_acceptance_id_batch_id_import_attestation_id_batch_id_fk" FOREIGN KEY ("acceptance_id","batch_id") REFERENCES "public"."import_attestation"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_attestation" ADD CONSTRAINT "import_attestation_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_attestation" ADD CONSTRAINT "import_attestation_attested_by_user_accounts_id_fk" FOREIGN KEY ("attested_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_attestation" ADD CONSTRAINT "import_attestation_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_started_by_user_accounts_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_batch" ADD CONSTRAINT "import_batch_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_cooperation_fact" ADD CONSTRAINT "import_cooperation_fact_operator_organization_id_canonical_major_operator_organization_id_fk" FOREIGN KEY ("operator_organization_id") REFERENCES "public"."canonical_major_operator"("organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_cooperation_fact" ADD CONSTRAINT "import_cooperation_fact_row_id_batch_id_import_row_id_batch_id_fk" FOREIGN KEY ("row_id","batch_id") REFERENCES "public"."import_row"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_cooperation_fact" ADD CONSTRAINT "import_cooperation_fact_profile_id_organization_id_manufacturer_profile_id_organization_id_fk" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_cooperation_fact" ADD CONSTRAINT "import_cooperation_fact_accepted_attestation_id_batch_id_import_attestation_id_batch_id_fk" FOREIGN KEY ("accepted_attestation_id","batch_id") REFERENCES "public"."import_attestation"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_batch" ADD CONSTRAINT "import_pdf_map_batch_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_batch" ADD CONSTRAINT "import_pdf_map_batch_staged_by_user_accounts_id_fk" FOREIGN KEY ("staged_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_batch" ADD CONSTRAINT "import_pdf_map_batch_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_batch" ADD CONSTRAINT "import_pdf_map_batch_accepted_attestation_id_batch_id_import_attestation_id_batch_id_fk" FOREIGN KEY ("accepted_attestation_id","batch_id") REFERENCES "public"."import_attestation"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_resolution" ADD CONSTRAINT "import_pdf_map_resolution_survey_record_id_site_survey_record_id_fk" FOREIGN KEY ("survey_record_id") REFERENCES "public"."site_survey_record"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_resolution" ADD CONSTRAINT "import_pdf_map_resolution_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_resolution" ADD CONSTRAINT "import_pdf_map_resolution_resolved_by_user_accounts_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_resolution" ADD CONSTRAINT "import_pdf_map_resolution_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_resolution" ADD CONSTRAINT "import_pdf_map_resolution_row_id_map_id_batch_id_import_pdf_map_row_id_map_id_batch_id_fk" FOREIGN KEY ("row_id","map_id","batch_id") REFERENCES "public"."import_pdf_map_row"("id","map_id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_resolution" ADD CONSTRAINT "import_pdf_map_resolution_accepted_attestation_id_batch_id_import_attestation_id_batch_id_fk" FOREIGN KEY ("accepted_attestation_id","batch_id") REFERENCES "public"."import_attestation"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_resolution" ADD CONSTRAINT "import_pdf_map_resolution_file_object_id_organization_id_file_object_id_organization_id_fk" FOREIGN KEY ("file_object_id","organization_id") REFERENCES "public"."file_object"("id","organization_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_resolution" ADD CONSTRAINT "import_pdf_map_resolution_file_version_id_file_object_id_file_version_id_file_object_id_fk" FOREIGN KEY ("file_version_id","file_object_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_pdf_map_row" ADD CONSTRAINT "import_pdf_map_row_map_id_batch_id_import_pdf_map_batch_id_batch_id_fk" FOREIGN KEY ("map_id","batch_id") REFERENCES "public"."import_pdf_map_batch"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_resolution" ADD CONSTRAINT "import_resolution_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_resolution" ADD CONSTRAINT "import_resolution_resolved_by_user_accounts_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_resolution" ADD CONSTRAINT "import_resolution_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_resolution" ADD CONSTRAINT "import_resolution_row_id_batch_id_import_row_id_batch_id_fk" FOREIGN KEY ("row_id","batch_id") REFERENCES "public"."import_row"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_resolution" ADD CONSTRAINT "import_resolution_supersedes_id_import_resolution_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."import_resolution"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_row" ADD CONSTRAINT "import_row_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_source_link" ADD CONSTRAINT "import_source_link_row_id_batch_id_import_row_id_batch_id_fk" FOREIGN KEY ("row_id","batch_id") REFERENCES "public"."import_row"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_source_link" ADD CONSTRAINT "import_source_link_target_id_batch_id_import_target_id_batch_id_fk" FOREIGN KEY ("target_id","batch_id") REFERENCES "public"."import_target"("id","batch_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_target" ADD CONSTRAINT "import_target_batch_id_import_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batch"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "import_target" ADD CONSTRAINT "import_target_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "import_resolution_row_idx" ON "import_resolution" USING btree ("row_id","resolved_at","id");
-- A supplied legacy cooperation fact is not a manufacturer request or an operator decision.
CREATE OR REPLACE FUNCTION works_with_major_count(target uuid) RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT count(DISTINCT facts.operator_organization_id)::integer FROM (
  SELECT operator_organization_id FROM works_with_mark WHERE profile_id=target AND confirmed IS TRUE
  UNION ALL SELECT operator_organization_id FROM import_cooperation_fact WHERE profile_id=target AND confirmed IS TRUE
 )facts JOIN canonical_major_operator c ON c.organization_id=facts.operator_organization_id
 JOIN organizations o ON o.id=c.organization_id AND o.type='operator' AND o.is_major_operator
$$;
CREATE FUNCTION initial_import_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'Initial migration evidence is append-only' USING ERRCODE='23514'; END $$;
CREATE FUNCTION initial_import_audit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor uuid; entry record; actual_role text; actual_type text; kind text; action_name text; accepting boolean=false; batch uuid; permission text; class text;
BEGIN
 IF TG_TABLE_NAME='import_batch' THEN actor=NEW.started_by;kind=NEW.source_kind;action_name='migration.staged';batch=NEW.id;
 ELSIF TG_TABLE_NAME='import_resolution' THEN actor=NEW.resolved_by;action_name='migration.resolved';
 ELSIF TG_TABLE_NAME='import_attestation' THEN actor=NEW.attested_by;action_name='migration.'||NEW.kind;accepting=NEW.kind='imbc_acceptance';
 ELSE actor=NEW.applied_by;action_name='migration.applied'; END IF;
 IF TG_TABLE_NAME<>'import_batch' THEN batch=NEW.batch_id;SELECT source_kind INTO kind FROM import_batch WHERE id=batch; END IF;
 SELECT a.role::text,o.type::text INTO actual_role,actual_type FROM user_accounts a JOIN organizations o ON o.id=a.organization_id WHERE a.id=actor AND a.state='active' FOR SHARE OF a,o;
 IF actual_type IS DISTINCT FROM 'imbc' OR (accepting AND actual_role NOT IN ('expert','director'))
 OR (NOT accepting AND actual_role IS DISTINCT FROM 'expert') THEN
 RAISE EXCEPTION 'Initial migration actor denied' USING ERRCODE='42501'; END IF;
 class=CASE WHEN kind='manufacturer' THEN 'c_imbc' ELSE 'g_lps' END;
 permission=CASE WHEN kind='manufacturer' THEN CASE WHEN accepting THEN 'imbc_records.read' ELSE 'imbc_records.edit' END ELSE CASE WHEN accepting THEN 'lps.read' ELSE 'lps.edit' END END;
 IF NOT EXISTS(SELECT 1 FROM policy_rule WHERE role::text=actual_role AND data_class::text=class AND action=permission AND condition='none' AND effect='allow')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role::text=actual_role AND data_class::text=class AND action=permission AND (effect='deny' OR condition<>'none')) THEN
 RAISE EXCEPTION 'Initial migration current policy denied' USING ERRCODE='42501'; END IF;
 SELECT a.*,a.xmin::text::numeric AS insert_xid INTO entry FROM audit_entries a WHERE id=NEW.audit_entry_id;
 IF entry.user_id IS DISTINCT FROM actor OR entry.action IS DISTINCT FROM action_name OR entry.outcome IS DISTINCT FROM 'ok'
 OR entry.object_type IS DISTINCT FROM 'initial_migration' OR entry.object_id IS DISTINCT FROM batch::text
 OR entry.insert_xid::numeric IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296) THEN
 RAISE EXCEPTION 'Initial migration requires same-transaction audit' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='import_resolution' THEN
 IF EXISTS(SELECT 1 FROM import_attestation WHERE batch_id=NEW.batch_id) THEN RAISE EXCEPTION 'Sealed initial migration cannot be revised' USING ERRCODE='23514'; END IF;
 IF NEW.supersedes_id IS DISTINCT FROM(SELECT id FROM import_resolution WHERE row_id=NEW.row_id AND batch_id=NEW.batch_id ORDER BY resolved_at DESC,id DESC LIMIT 1)THEN RAISE EXCEPTION 'Initial resolution must supersede exact current source row decision' USING ERRCODE='23514';END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION initial_import_row_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b import_batch%ROWTYPE;
BEGIN
 SELECT * INTO b FROM import_batch WHERE id=NEW.batch_id FOR SHARE;
 IF EXISTS(SELECT 1 FROM import_attestation WHERE batch_id=b.id) OR NEW.sheet_name IS DISTINCT FROM b.sheet_name
 OR (b.source_kind='lps' AND NEW.bin IS NOT NULL) OR encode(sha256(convert_to(NEW.raw::text,'UTF8')),'hex') IS DISTINCT FROM NEW.raw_sha256
 OR NOT EXISTS(SELECT 1 FROM audit_entries WHERE id=b.audit_entry_id AND xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296)) THEN
 RAISE EXCEPTION 'Invalid immutable initial row evidence' USING ERRCODE='23514'; END IF; RETURN NEW;
END $$;
CREATE FUNCTION initial_import_seal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE seal import_attestation%ROWTYPE; count_rows integer; actual_manifest jsonb;
BEGIN
 SELECT count(*) INTO count_rows FROM import_row WHERE batch_id=NEW.batch_id;
 IF TG_TABLE_NAME='import_attestation' THEN
 SELECT coalesce(jsonb_agg(jsonb_build_object('rowId',r.id,'rowNumber',r.excel_row_number,'rawSha256',r.raw_sha256,
 'resolutionId',s.id,'planSha256',encode(sha256(convert_to(s.detail::text,'UTF8')),'hex')) ORDER BY r.excel_row_number),'[]'::jsonb)
 INTO actual_manifest FROM import_row r JOIN LATERAL(SELECT id,detail FROM import_resolution WHERE row_id=r.id AND batch_id=r.batch_id ORDER BY resolved_at DESC,id DESC LIMIT 1)s ON true WHERE r.batch_id=NEW.batch_id;
 IF encode(sha256(convert_to(NEW.manifest::text,'UTF8')),'hex') IS DISTINCT FROM NEW.manifest_sha256
 OR count_rows<>(SELECT row_count FROM import_batch WHERE id=NEW.batch_id)
 OR jsonb_array_length(NEW.manifest)<>count_rows OR NEW.manifest IS DISTINCT FROM actual_manifest THEN RAISE EXCEPTION 'Initial manifest incomplete' USING ERRCODE='23514'; END IF;
 IF NEW.kind='imbc_acceptance' THEN SELECT * INTO seal FROM import_attestation WHERE batch_id=NEW.batch_id AND kind='sme_seal';
 IF seal.id IS NULL OR seal.manifest IS DISTINCT FROM NEW.manifest OR seal.manifest_sha256 IS DISTINCT FROM NEW.manifest_sha256 THEN
 RAISE EXCEPTION 'IMBC acceptance must pin SME seal' USING ERRCODE='23514'; END IF; END IF;
 ELSE
 SELECT * INTO seal FROM import_attestation WHERE id=NEW.sme_seal_id AND batch_id=NEW.batch_id AND kind='sme_seal';
 IF seal.id IS NULL OR seal.manifest_sha256 IS DISTINCT FROM NEW.manifest_sha256 OR NOT EXISTS(
 SELECT 1 FROM import_attestation WHERE id=NEW.acceptance_id AND batch_id=NEW.batch_id AND kind='imbc_acceptance'
 AND manifest_sha256=NEW.manifest_sha256 AND manifest=seal.manifest) THEN RAISE EXCEPTION 'Apply requires accepted immutable seal' USING ERRCODE='23514'; END IF;
 END IF; RETURN NEW;
END $$;
CREATE FUNCTION initial_import_cooperation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE raw_value text; source_code text;
BEGIN
 SELECT c.code INTO source_code FROM canonical_major_operator c JOIN organizations o ON o.id=c.organization_id AND o.type='operator' AND o.is_major_operator WHERE c.organization_id=NEW.operator_organization_id;
 SELECT cell->>'value' INTO raw_value FROM import_row r CROSS JOIN LATERAL jsonb_array_elements(r.raw->'cells')cell WHERE r.id=NEW.row_id AND r.batch_id=NEW.batch_id AND cell->>'address'='Q'||r.excel_row_number;
 IF source_code IS NULL OR raw_value IS NULL OR NOT(raw_value ~* ('(^|[^A-Z0-9])'||source_code||'([^A-Z0-9]|$)'))
 OR NOT EXISTS(SELECT 1 FROM import_attestation WHERE id=NEW.accepted_attestation_id AND batch_id=NEW.batch_id AND kind='imbc_acceptance')
 OR NOT EXISTS(SELECT 1 FROM import_attestation a CROSS JOIN LATERAL jsonb_array_elements(a.manifest)m JOIN import_resolution s ON s.id=(m->>'resolutionId')::uuid AND s.row_id=NEW.row_id AND s.batch_id=NEW.batch_id
 JOIN manufacturer_profile p ON p.id=NEW.profile_id AND p.organization_id=NEW.organization_id AND p.status='draft'AND p.source='migration'AND p.migrated AND p.migration_flags->>'sourceBatchId'=NEW.batch_id::text
 JOIN organizations o ON o.id=p.organization_id AND o.bin=s.detail#>>'{manufacturer,company,bin}'
 WHERE a.id=NEW.accepted_attestation_id AND a.batch_id=NEW.batch_id AND a.kind='imbc_acceptance'AND m->>'rowId'=NEW.row_id::text AND s.detail#>'{manufacturer,cooperationOperatorIds}' ? NEW.operator_organization_id::text) THEN
 RAISE EXCEPTION 'Cooperation migration needs exact supplied major identity and accepted source scope' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION initial_import_cooperation_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM import_apply_run r JOIN audit_entries a ON a.id=r.audit_entry_id
  WHERE r.batch_id=NEW.batch_id AND r.acceptance_id=NEW.accepted_attestation_id AND a.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296)) THEN
 RAISE EXCEPTION 'Cooperation migration must commit with its accepted apply run' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['import_batch','import_row','import_resolution','import_attestation','import_apply_run','import_target','import_source_link','import_cooperation_fact'] LOOP
 EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION initial_import_immutable()',t||'_immutable',t);
 EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION initial_import_immutable()',t||'_no_truncate',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['import_batch','import_resolution','import_attestation','import_apply_run'] LOOP
 EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION initial_import_audit_guard()',t||'_audit_guard',t);
 END LOOP;
END $$;
CREATE TRIGGER import_row_evidence_guard BEFORE INSERT ON import_row FOR EACH ROW EXECUTE FUNCTION initial_import_row_guard();
CREATE TRIGGER import_attestation_manifest_guard BEFORE INSERT ON import_attestation FOR EACH ROW EXECUTE FUNCTION initial_import_seal_guard();
CREATE TRIGGER import_apply_run_seal_guard BEFORE INSERT ON import_apply_run FOR EACH ROW EXECUTE FUNCTION initial_import_seal_guard();
CREATE TRIGGER import_cooperation_source_guard BEFORE INSERT ON import_cooperation_fact FOR EACH ROW EXECUTE FUNCTION initial_import_cooperation_guard();
CREATE CONSTRAINT TRIGGER import_cooperation_complete AFTER INSERT ON import_cooperation_fact DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION initial_import_cooperation_complete();

-- Preserve the actual prior CHECK expressions and the existing runtime/request seal function.
-- Only the new migration action is routed to an independently scoped migration seal.
DO $$ DECLARE name text; original text; BEGIN
 FOREACH name IN ARRAY ARRAY['agar_cdp_operation_action_ck','agar_cdp_operation_before_ck'] LOOP
 SELECT pg_get_constraintdef(c.oid) INTO original FROM pg_constraint c WHERE c.conrelid='agar_cdp_operation'::regclass AND c.conname=name;
 IF original IS NULL OR original NOT LIKE 'CHECK (%)' THEN RAISE EXCEPTION 'Existing AGAR operation constraint unavailable'; END IF;
 EXECUTE format('ALTER TABLE agar_cdp_operation DROP CONSTRAINT %I',name);
 EXECUTE format('ALTER TABLE agar_cdp_operation ADD CONSTRAINT %I CHECK (%s OR (action=''agar_cdp.migrated'' AND before_record IS NULL AND before_record_hash IS NULL))',name,substring(original from 7));
 END LOOP;
END $$;
CREATE FUNCTION initial_import_agar_seal() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE entry record; after_row agar_cdp_record%ROWTYPE; approved record;
BEGIN
 PERFORM agar_cdp_assert_actor(NEW.actor_id);
 SELECT a.*,a.xmin::text::numeric AS insert_xid INTO entry FROM audit_entries a WHERE a.id=NEW.audit_entry_id;
 IF NOT FOUND OR NEW.action<>'agar_cdp.migrated' OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text
 OR entry.insert_xid IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296) OR entry.user_id IS DISTINCT FROM NEW.actor_id
 OR entry.organization_id IS DISTINCT FROM NEW.organization_id OR entry.action IS DISTINCT FROM NEW.action OR entry.object_type<>'agar_cdp_record'
 OR entry.object_id IS DISTINCT FROM NEW.record_id::text OR entry.outcome<>'ok' OR entry.diff->>'operationId' IS DISTINCT FROM NEW.id::text
 OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user' OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.actor_id::text
 OR entry.diff->>'requestFingerprint' IS DISTINCT FROM NEW.request_fingerprint OR entry.diff->'before' IS DISTINCT FROM 'null'::jsonb
 OR NEW.before_record IS NOT NULL OR NEW.after_record IS DISTINCT FROM entry.diff->'after' OR agar_cdp_native_row(NEW.after_record) IS DISTINCT FROM NEW.after_record
 OR EXISTS(SELECT 1 FROM agar_cdp_record WHERE id=NEW.record_id) THEN RAISE EXCEPTION 'Invalid transaction-bound initial AGAR operation' USING ERRCODE='23514'; END IF;
 after_row=jsonb_populate_record(null::agar_cdp_record,NEW.after_record);
 IF after_row.id IS DISTINCT FROM NEW.record_id OR after_row.profile_id IS DISTINCT FROM NEW.profile_id OR after_row.organization_id IS DISTINCT FROM NEW.organization_id
 OR after_row.source IS DISTINCT FROM 'migration' OR after_row.recorded_by IS NOT NULL OR after_row.requested_by_manufacturer IS DISTINCT FROM false
 OR after_row.status='requested' OR after_row.report_file_id IS NOT NULL OR after_row.report_file_version_id IS NOT NULL
 OR after_row.created_at IS DISTINCT FROM after_row.updated_at OR after_row.updated_at IS DISTINCT FROM entry.at OR NEW.recorded_at IS DISTINCT FROM entry.at
 OR after_row.updated_at<transaction_timestamp() OR after_row.updated_at>clock_timestamp() OR after_row.execution_percent NOT BETWEEN 0 AND 100 THEN
 RAISE EXCEPTION 'Initial AGAR does not invent historical requests, actors, reports or dates' USING ERRCODE='23514'; END IF;
 SELECT t.batch_id,a.id acceptance_id INTO approved FROM import_target t JOIN product_line l ON l.identity_id=t.target_id AND l.organization_id=t.organization_id
 JOIN import_source_link link ON link.target_id=t.id AND link.batch_id=t.batch_id JOIN import_row r ON r.id=link.row_id AND r.batch_id=t.batch_id
 JOIN import_batch b ON b.id=t.batch_id AND b.source_kind='manufacturer'
 JOIN manufacturer_profile profile ON profile.id=NEW.profile_id AND profile.organization_id=NEW.organization_id AND profile.status='draft' AND profile.migrated
 JOIN import_attestation a ON a.batch_id=b.id AND a.kind='imbc_acceptance'
 JOIN LATERAL(SELECT detail FROM import_resolution WHERE row_id=r.id AND batch_id=b.id ORDER BY resolved_at DESC,id DESC LIMIT 1)s ON true
 CROSS JOIN LATERAL jsonb_array_elements(s.detail#>'{manufacturer,products}')product
 WHERE t.target_kind='product_line_identity' AND t.organization_id=NEW.organization_id AND l.identity_id=after_row.product_line_identity_id
 AND t.scope_key=(s.detail#>>'{manufacturer,company,bin}')||':'||(product->>'scopeKey')
 AND product#>>'{agar,kind}'=after_row.kind::text AND product#>>'{agar,status}'=after_row.status::text
 AND (product#>>'{agar,executionPercent}')::numeric IS NOT DISTINCT FROM after_row.execution_percent
 AND length(product#>>'{agar,productScopeDecision}')>0
 AND (after_row.execution_percent IS NULL OR length(product#>>'{agar,executionScaleDecision}')>0)
 AND NOT EXISTS(SELECT 1 FROM import_apply_run WHERE batch_id=b.id) LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'Initial AGAR needs accepted exact product source resolution' USING ERRCODE='23514'; END IF;
 IF entry.diff->'beforeView' IS DISTINCT FROM 'null'::jsonb OR entry.diff->'afterView' IS DISTINCT FROM agar_cdp_record_view(NEW.after_record)
 OR NEW.response_receipt IS DISTINCT FROM entry.diff->'afterView' THEN RAISE EXCEPTION 'Initial AGAR receipt differs' USING ERRCODE='23514'; END IF;
 NEW.before_record_hash=NULL;NEW.after_record_hash=agar_cdp_row_hash(NEW.after_record);NEW.response_hash=agar_cdp_row_hash(NEW.response_receipt);
 RETURN NEW;
END $$;
DROP TRIGGER a_agar_cdp_operation_seal ON agar_cdp_operation;
CREATE TRIGGER a_agar_cdp_operation_seal BEFORE INSERT ON agar_cdp_operation FOR EACH ROW WHEN (NEW.action<>'agar_cdp.migrated') EXECUTE FUNCTION agar_cdp_operation_seal();
CREATE TRIGGER a_initial_import_agar_seal BEFORE INSERT ON agar_cdp_operation FOR EACH ROW WHEN (NEW.action='agar_cdp.migrated') EXECUTE FUNCTION initial_import_agar_seal();
CREATE FUNCTION initial_import_agar_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM import_target t JOIN import_apply_run r ON r.batch_id=t.batch_id JOIN audit_entries a ON a.id=r.audit_entry_id
  WHERE t.target_kind='agar_cdp_record' AND t.target_id=NEW.record_id AND t.organization_id=NEW.organization_id
  AND a.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296)) THEN RAISE EXCEPTION 'Initial AGAR must commit with accepted apply' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER initial_import_agar_complete AFTER INSERT ON agar_cdp_operation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.action='agar_cdp.migrated') EXECUTE FUNCTION initial_import_agar_complete();

-- Explicit PDF mapping is a separate immutable source, never OCR or a guessed filename/BIN link.
CREATE FUNCTION initial_import_pdf_assert(actor uuid,batch uuid,acceptance uuid,audit uuid,action_name text) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a record; entry record;
BEGIN
 SELECT u.role::text role,u.organization_id,o.type::text type INTO a FROM user_accounts u JOIN organizations o ON o.id=u.organization_id WHERE u.id=actor AND u.state='active' FOR SHARE OF u,o;
 IF a.role IS DISTINCT FROM 'expert' OR a.type IS DISTINCT FROM 'imbc' THEN RAISE EXCEPTION 'PDF mapping actor denied' USING ERRCODE='42501';END IF;
 IF NOT EXISTS(SELECT 1 FROM policy_rule WHERE role='expert' AND action='imbc_records.edit' AND data_class='c_imbc' AND effect='allow' AND condition='none')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role='expert' AND action='imbc_records.edit' AND data_class='c_imbc' AND(effect='deny' OR condition<>'none')) THEN RAISE EXCEPTION 'PDF mapping current policy denied' USING ERRCODE='42501';END IF;
 IF NOT EXISTS(SELECT 1 FROM import_apply_run r JOIN import_attestation t ON t.id=r.acceptance_id AND t.batch_id=r.batch_id AND t.kind='imbc_acceptance' AND t.manifest_sha256=r.manifest_sha256
 JOIN import_attestation s ON s.id=r.sme_seal_id AND s.batch_id=r.batch_id AND s.kind='sme_seal' AND s.manifest_sha256=r.manifest_sha256
 WHERE r.batch_id=batch AND r.source_kind='manufacturer' AND r.acceptance_id=acceptance)THEN RAISE EXCEPTION 'PDF mapping requires accepted applied manufacturer source' USING ERRCODE='23514';END IF;
 SELECT e.*,e.xmin::text::numeric insert_xid INTO entry FROM audit_entries e WHERE e.id=audit;
 IF entry.user_id IS DISTINCT FROM actor OR entry.organization_id IS DISTINCT FROM a.organization_id OR entry.action IS DISTINCT FROM action_name OR entry.object_type IS DISTINCT FROM 'initial_migration'
 OR entry.object_id IS DISTINCT FROM batch::text OR entry.outcome IS DISTINCT FROM 'ok' OR entry.insert_xid IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296)THEN RAISE EXCEPTION 'PDF mapping requires exact current audit' USING ERRCODE='23514';END IF;
END$$;
CREATE FUNCTION initial_import_pdf_map_guard()RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE b record;entry record;
BEGIN
 IF TG_TABLE_NAME='import_pdf_map_batch' THEN
 PERFORM initial_import_pdf_assert(NEW.staged_by,NEW.batch_id,NEW.accepted_attestation_id,NEW.audit_entry_id,'migration.pdf_map_staged');
 SELECT diff INTO entry FROM audit_entries WHERE id=NEW.audit_entry_id;
 IF entry.diff->>'mapId' IS DISTINCT FROM NEW.id::text OR entry.diff->>'sourceSha256' IS DISTINCT FROM NEW.source_sha256 OR(entry.diff->>'rows')::integer IS DISTINCT FROM NEW.row_count THEN RAISE EXCEPTION 'PDF map source audit differs' USING ERRCODE='23514';END IF;
 ELSE
 SELECT m.*,m.xmin::text::numeric insert_xid INTO b FROM import_pdf_map_batch m WHERE id=NEW.map_id AND batch_id=NEW.batch_id;
 IF NOT FOUND OR b.insert_xid IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296) OR NEW.raw_sha256 IS DISTINCT FROM encode(sha256(convert_to(NEW.raw::text,'UTF8')),'hex')
 OR jsonb_typeof(NEW.raw->'cells') IS DISTINCT FROM 'array' OR jsonb_typeof(NEW.raw->'flags') IS DISTINCT FROM 'array' OR(NEW.raw->>'row')::integer IS DISTINCT FROM NEW.source_row_number THEN RAISE EXCEPTION 'PDF map original row differs' USING ERRCODE='23514';END IF;
 END IF;RETURN NEW;
END$$;
CREATE FUNCTION initial_import_pdf_map_complete()RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF(SELECT count(*) FROM import_pdf_map_row WHERE map_id=NEW.id AND batch_id=NEW.batch_id)IS DISTINCT FROM NEW.row_count::bigint THEN RAISE EXCEPTION 'PDF map must retain every source row atomically' USING ERRCODE='23514';END IF;RETURN NULL;END$$;
CREATE TRIGGER import_pdf_map_batch_guard BEFORE INSERT ON import_pdf_map_batch FOR EACH ROW EXECUTE FUNCTION initial_import_pdf_map_guard();
CREATE TRIGGER import_pdf_map_row_guard BEFORE INSERT ON import_pdf_map_row FOR EACH ROW EXECUTE FUNCTION initial_import_pdf_map_guard();
CREATE CONSTRAINT TRIGGER import_pdf_map_complete AFTER INSERT ON import_pdf_map_batch DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION initial_import_pdf_map_complete();
CREATE FUNCTION initial_import_pdf_resolution_guard()RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r record;m record;entry record;actual jsonb;file record;
BEGIN
 PERFORM initial_import_pdf_assert(NEW.resolved_by,NEW.batch_id,NEW.accepted_attestation_id,NEW.audit_entry_id,'migration.pdf_attached');
 PERFORM site_survey_assert_actor(NEW.resolved_by,NEW.organization_id,false);
 SELECT * INTO r FROM import_pdf_map_row WHERE id=NEW.row_id AND map_id=NEW.map_id AND batch_id=NEW.batch_id;
 SELECT * INTO m FROM import_pdf_map_batch WHERE id=NEW.map_id AND batch_id=NEW.batch_id;
 SELECT diff INTO entry FROM audit_entries WHERE id=NEW.audit_entry_id;
 IF NOT FOUND OR m.accepted_attestation_id IS DISTINCT FROM NEW.accepted_attestation_id OR m.source_sha256 IS DISTINCT FROM NEW.detail->>'sourceSha256'
 OR r.raw->>'bin' IS DISTINCT FROM NEW.detail->>'bin' OR coalesce(r.raw->>'reference',r.raw->>'filename') IS DISTINCT FROM NEW.detail->>'reference'
 OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(r.raw->'flags')f WHERE f<>'bin_numeric_source')
 OR NEW.detail->'signed' IS DISTINCT FROM 'true'::jsonb OR coalesce(length(trim(NEW.detail->>'decision')),0)=0
 OR NEW.detail->>'surveyRecordId' IS DISTINCT FROM NEW.survey_record_id::text OR NEW.detail->>'fileObjectId' IS DISTINCT FROM NEW.file_object_id::text OR NEW.detail->>'fileVersionId' IS DISTINCT FROM NEW.file_version_id::text
 OR entry.diff->>'resolutionId' IS DISTINCT FROM NEW.id::text OR entry.diff->>'mapId' IS DISTINCT FROM NEW.map_id::text OR entry.diff->>'rowId' IS DISTINCT FROM NEW.row_id::text
 OR entry.diff->>'rawSha256' IS DISTINCT FROM r.raw_sha256 OR entry.diff->>'acceptedId' IS DISTINCT FROM NEW.accepted_attestation_id::text THEN RAISE EXCEPTION 'PDF resolution differs from exact source decision' USING ERRCODE='23514';END IF;
 SELECT to_jsonb(s)INTO actual FROM site_survey_record s WHERE id=NEW.survey_record_id AND organization_id=NEW.organization_id FOR NO KEY UPDATE;
 IF actual IS DISTINCT FROM NEW.after_record OR NEW.before_record->>'source' IS DISTINCT FROM 'migration' OR NEW.before_record->'file_object_id' IS DISTINCT FROM 'null'::jsonb
 OR NEW.before_record->>'updated_at' IS DISTINCT FROM NEW.detail->>'expectedUpdatedAt'
 OR(NEW.after_record-ARRAY['file_object_id','file_version_id','updated_at'])IS DISTINCT FROM(NEW.before_record-ARRAY['file_object_id','file_version_id','updated_at'])
 OR NEW.after_record->>'file_object_id' IS DISTINCT FROM NEW.file_object_id::text OR NEW.after_record->>'file_version_id' IS DISTINCT FROM NEW.file_version_id::text THEN RAISE EXCEPTION 'PDF resolution may only attach exact pins and preserve source business facts' USING ERRCODE='23514';END IF;
 IF NOT EXISTS(SELECT 1 FROM import_target t JOIN organizations o ON o.id=t.organization_id AND o.bin=NEW.detail->>'bin' WHERE t.batch_id=NEW.batch_id AND t.target_kind='manufacturer_profile'
 AND t.target_id=(actual->>'profile_id')::uuid AND t.organization_id=NEW.organization_id AND t.scope_key=NEW.detail->>'bin')
 OR NOT EXISTS(SELECT 1 FROM import_target t JOIN import_source_link l ON l.target_id=t.id AND l.batch_id=t.batch_id WHERE t.batch_id=NEW.batch_id AND t.target_kind='site_survey_record' AND t.target_id=NEW.survey_record_id AND t.organization_id=NEW.organization_id)THEN RAISE EXCEPTION 'PDF map target must originate from exact accepted source' USING ERRCODE='23514';END IF;
 SELECT v.original_name,v.detected_media_type,v.declared_media_type,v.storage_verified_at,f.purge_requested_at,f.purpose,f.data_class INTO file FROM file_object f JOIN file_version v ON v.file_object_id=f.id WHERE f.id=NEW.file_object_id AND f.organization_id=NEW.organization_id AND v.id=NEW.file_version_id FOR SHARE OF f,v;
 IF NOT FOUND OR file.storage_verified_at IS NULL OR file.purge_requested_at IS NOT NULL OR file.purpose<>'site_survey_report' OR file.data_class<>'c_imbc' OR file.detected_media_type<>'application/pdf' OR file.declared_media_type<>'application/pdf'
 OR(r.raw->>'filename' IS NOT NULL AND r.raw->>'filename' IS DISTINCT FROM file.original_name)THEN RAISE EXCEPTION 'PDF attachment is not exact registered signed evidence' USING ERRCODE='23514';END IF;
 IF NOT EXISTS(SELECT 1 FROM site_survey_operation o JOIN audit_entries a ON a.id=o.audit_entry_id WHERE o.survey_record_id=NEW.survey_record_id AND o.organization_id=NEW.organization_id AND o.actor_id=NEW.resolved_by
 AND o.action='site_survey.updated' AND o.transaction_id=pg_current_xact_id()::text AND o.before_record_hash=site_survey_row_hash(NEW.before_record) AND o.after_record_hash=site_survey_row_hash(NEW.after_record)
 AND a.diff->'afterView'=NEW.receipt)THEN RAISE EXCEPTION 'PDF resolution requires actual atomic canonical survey operation' USING ERRCODE='23514';END IF;
 RETURN NEW;END$$;
CREATE TRIGGER import_pdf_resolution_guard BEFORE INSERT ON import_pdf_map_resolution FOR EACH ROW EXECUTE FUNCTION initial_import_pdf_resolution_guard();
CREATE FUNCTION initial_import_pdf_resolution_commit()RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN IF NOT EXISTS(SELECT 1 FROM site_survey_record r WHERE r.id=NEW.survey_record_id AND r.organization_id=NEW.organization_id AND to_jsonb(r)=NEW.after_record)THEN RAISE EXCEPTION 'PDF attachment final state differs from accepted resolution' USING ERRCODE='23514';END IF;RETURN NULL;END$$;
CREATE CONSTRAINT TRIGGER import_pdf_resolution_commit AFTER INSERT ON import_pdf_map_resolution DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION initial_import_pdf_resolution_commit();
DO $$DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['import_pdf_map_batch','import_pdf_map_row','import_pdf_map_resolution']LOOP
 EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION initial_import_immutable()',t||'_immutable',t);
 EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION initial_import_immutable()',t||'_no_truncate',t);END LOOP;END$$;

-- Original target provenance is part of the same accepted one-time apply, never an open post-import editor.
CREATE FUNCTION initial_import_target_guard()RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM import_attestation WHERE batch_id=NEW.batch_id AND kind='imbc_acceptance')OR EXISTS(SELECT 1 FROM import_apply_run WHERE batch_id=NEW.batch_id)THEN RAISE EXCEPTION 'Initial target requires a fresh accepted apply' USING ERRCODE='23514';END IF;
 IF NEW.target_kind='manufacturer_profile'AND NOT EXISTS(SELECT 1 FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id WHERE p.id=NEW.target_id AND p.organization_id=NEW.organization_id AND p.status='draft' AND p.source='migration'AND p.migrated AND p.migration_flags->>'sourceBatchId'=NEW.batch_id::text AND o.bin=NEW.scope_key
 AND p.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296)AND o.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296))THEN RAISE EXCEPTION 'Manufacturer migration target must be freshly created with exact company scope' USING ERRCODE='23514';END IF;
 IF NEW.target_kind IN('lps_company','lps_entry')AND NEW.organization_id IS NOT NULL THEN RAISE EXCEPTION 'LPS migration never binds account organization' USING ERRCODE='23514';END IF;RETURN NEW;END$$;
CREATE TRIGGER initial_import_target_guard BEFORE INSERT ON import_target FOR EACH ROW EXECUTE FUNCTION initial_import_target_guard();
CREATE FUNCTION initial_import_target_complete()RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE batch uuid;target uuid;
BEGIN
 batch=NEW.batch_id;IF TG_TABLE_NAME='import_target'THEN target=NEW.id;ELSE target=NEW.target_id;END IF;
 IF NOT EXISTS(SELECT 1 FROM import_apply_run r JOIN audit_entries a ON a.id=r.audit_entry_id JOIN import_attestation t ON t.id=r.acceptance_id AND t.batch_id=r.batch_id AND t.kind='imbc_acceptance'AND t.manifest_sha256=r.manifest_sha256
 WHERE r.batch_id=batch AND a.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296))THEN RAISE EXCEPTION 'Original target/source link must commit only in its exact accepted apply' USING ERRCODE='23514';END IF;
 IF TG_TABLE_NAME='import_target'AND NOT EXISTS(SELECT 1 FROM import_source_link WHERE target_id=target AND batch_id=batch)THEN RAISE EXCEPTION 'Every migration target requires original source trace' USING ERRCODE='23514';END IF;
 IF TG_TABLE_NAME='import_source_link'THEN IF NOT EXISTS(SELECT 1 FROM import_attestation a CROSS JOIN LATERAL jsonb_array_elements(a.manifest)m JOIN import_resolution s ON s.id=(m->>'resolutionId')::uuid AND s.row_id=NEW.row_id AND s.batch_id=NEW.batch_id
 WHERE a.batch_id=batch AND a.kind='imbc_acceptance'AND m->>'rowId'=NEW.row_id::text AND s.detail->>'outcome'<>'rejected')THEN RAISE EXCEPTION 'Original target link must point to exact accepted non-rejected source resolution' USING ERRCODE='23514';END IF;END IF;RETURN NULL;END$$;
CREATE CONSTRAINT TRIGGER initial_import_target_complete AFTER INSERT ON import_target DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION initial_import_target_complete();
CREATE CONSTRAINT TRIGGER initial_import_source_link_complete AFTER INSERT ON import_source_link DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION initial_import_target_complete();
--> statement-breakpoint
-- LPS-03/MIG-16: expose only exact, accepted source relationships. Keep the original graph authoritative.
CREATE INDEX import_target_lps_entry_lookup_idx ON import_target(target_id) WHERE target_kind='lps_entry';
--> statement-breakpoint
CREATE INDEX import_source_link_target_row_idx ON import_source_link(target_id,row_id);
--> statement-breakpoint
CREATE VIEW lps_entry_source WITH (security_barrier=true) AS
SELECT e.id AS lps_entry_id, link.row_id AS import_row_id, link.batch_id, link.target_id, resolution.id AS accepted_plan_id
FROM lps_entry e
JOIN import_target t ON t.target_id=e.id AND t.target_kind='lps_entry' AND t.organization_id IS NULL
 AND e.migration_key=t.batch_id::text||':'||t.scope_key
JOIN import_source_link link ON link.target_id=t.id AND link.batch_id=t.batch_id
JOIN import_row original ON original.id=link.row_id AND original.batch_id=link.batch_id AND original.bin IS NULL
JOIN import_batch b ON b.id=t.batch_id AND b.source_kind='lps'
JOIN import_apply_run applied ON applied.batch_id=b.id AND applied.source_kind=b.source_kind
JOIN import_attestation accepted ON accepted.id=applied.acceptance_id AND accepted.batch_id=b.id
 AND accepted.kind='imbc_acceptance' AND accepted.manifest_sha256=applied.manifest_sha256
JOIN import_attestation seal ON seal.id=applied.sme_seal_id AND seal.batch_id=b.id
 AND seal.kind='sme_seal' AND seal.manifest_sha256=applied.manifest_sha256 AND seal.manifest=accepted.manifest
CROSS JOIN LATERAL jsonb_array_elements(accepted.manifest) pinned(value)
JOIN import_resolution resolution ON resolution.id=(pinned.value->>'resolutionId')::uuid
 AND resolution.row_id=link.row_id AND resolution.batch_id=link.batch_id AND resolution.kind='row_plan'
WHERE pinned.value->>'rowId'=original.id::text AND pinned.value->>'rawSha256'=original.raw_sha256
 AND resolution.detail->>'outcome' IN ('imported','flagged')
 AND EXISTS (
   SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(resolution.detail->'lps')='array'
     THEN resolution.detail->'lps' ELSE '[]'::jsonb END) AS item(value)
   WHERE (item.value->>'companyKey')||':'||(item.value->>'scopeKey')=t.scope_key
 );
--> statement-breakpoint
CREATE TABLE lps_source_resolution (
  id uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
  lps_entry_id uuid NOT NULL REFERENCES lps_entry(id),
  row_id uuid NOT NULL,
  target_id uuid NOT NULL,
  revision integer NOT NULL,
  supersedes_id uuid REFERENCES lps_source_resolution(id),
  recorded_by uuid NOT NULL REFERENCES user_accounts(id),
  recorded_at timestamp with time zone NOT NULL,
  operation_key uuid NOT NULL,
  decision text NOT NULL,
  audit_entry_id uuid NOT NULL REFERENCES audit_entries(id),
  CONSTRAINT lps_source_resolution_source_fk FOREIGN KEY (row_id,target_id) REFERENCES import_source_link(row_id,target_id),
  CONSTRAINT lps_source_resolution_revision_uq UNIQUE(lps_entry_id,row_id,revision),
  CONSTRAINT lps_source_resolution_operation_uq UNIQUE(lps_entry_id,row_id,recorded_by,operation_key),
  CONSTRAINT lps_source_resolution_audit_uq UNIQUE(audit_entry_id),
  CONSTRAINT lps_source_resolution_supersedes_uq UNIQUE(supersedes_id),
  CONSTRAINT lps_source_resolution_revision_ck CHECK (revision>0 AND (revision=1)=(supersedes_id IS NULL)),
  CONSTRAINT lps_source_resolution_decision_ck CHECK (char_length(decision) BETWEEN 1 AND 10000 AND decision=btrim(decision))
);
--> statement-breakpoint
CREATE FUNCTION lps_source_resolution_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE actor_role text; actor_type text; actor_org uuid; head lps_source_resolution%ROWTYPE; audit record;
BEGIN
  SELECT a.role::text,o.type::text,o.id INTO actor_role,actor_type,actor_org
  FROM user_accounts a JOIN organizations o ON o.id=a.organization_id
  WHERE a.id=NEW.recorded_by AND a.state='active' FOR SHARE OF a,o;
  IF actor_type IS DISTINCT FROM 'imbc' OR actor_role NOT IN ('expert','administrator','director')
  OR NOT EXISTS (SELECT 1 FROM policy_rule WHERE role::text=actor_role AND data_class::text='g_lps'
    AND action='lps.edit' AND condition='none' AND effect='allow')
  OR EXISTS (SELECT 1 FROM policy_rule WHERE role::text=actor_role AND data_class::text='g_lps'
    AND action='lps.edit' AND (effect='deny' OR condition<>'none'))
  THEN RAISE EXCEPTION 'LPS source resolution actor denied' USING ERRCODE='42501'; END IF;

  -- Same order as normal LPS writes: actor, organisation, dictionary, registry.
  PERFORM pg_advisory_xact_lock_shared(2146711107,3);
  PERFORM pg_advisory_xact_lock(2146711110,0);
  IF NOT EXISTS (
    SELECT 1 FROM lps_entry_source s JOIN lps_entry e ON e.id=s.lps_entry_id
    JOIN lps_company c ON c.id=e.lps_company_id
    WHERE s.lps_entry_id=NEW.lps_entry_id AND s.import_row_id=NEW.row_id AND s.target_id=NEW.target_id
      AND e.deleted_at IS NULL AND c.deleted_at IS NULL
  ) THEN RAISE EXCEPTION 'LPS source resolution requires an active entry and its exact accepted LPS source'
    USING ERRCODE='23514'; END IF;
  SELECT * INTO head FROM lps_source_resolution WHERE lps_entry_id=NEW.lps_entry_id AND row_id=NEW.row_id
  ORDER BY revision DESC LIMIT 1;
  IF NEW.revision IS DISTINCT FROM coalesce(head.revision,0)+1 OR NEW.supersedes_id IS DISTINCT FROM head.id THEN
    RAISE EXCEPTION 'LPS source resolution must supersede the current decision' USING ERRCODE='23514';
  END IF;

  SELECT a.*,a.xmin::text::numeric AS insert_xid INTO audit FROM audit_entries a WHERE a.id=NEW.audit_entry_id;
  IF audit.user_id IS DISTINCT FROM NEW.recorded_by OR audit.organization_id IS DISTINCT FROM actor_org
  OR audit.action IS DISTINCT FROM 'lps.edit' OR audit.outcome IS DISTINCT FROM 'ok'
  OR audit.object_type IS DISTINCT FROM 'lps_entry' OR audit.object_id IS DISTINCT FROM NEW.lps_entry_id::text
  OR audit.at IS DISTINCT FROM NEW.recorded_at
  OR audit.diff->>'operation' IS DISTINCT FROM 'source_resolution'
  OR audit.diff->>'rowId' IS DISTINCT FROM NEW.row_id::text
  OR audit.diff#>>'{before,id}' IS DISTINCT FROM head.id::text
  OR audit.diff#>>'{before,decision}' IS DISTINCT FROM head.decision
  OR audit.diff#>>'{after,id}' IS DISTINCT FROM NEW.id::text
  OR audit.diff#>>'{after,revision}' IS DISTINCT FROM NEW.revision::text
  OR audit.diff#>>'{after,decision}' IS DISTINCT FROM NEW.decision
  OR audit.diff#>>'{after,recordedBy}' IS DISTINCT FROM NEW.recorded_by::text
  OR audit.diff#>>'{after,supersedesId}' IS DISTINCT FROM NEW.supersedes_id::text
  OR audit.insert_xid IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296)
  THEN RAISE EXCEPTION 'LPS source resolution requires same-transaction audit' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER lps_source_resolution_guard BEFORE INSERT ON lps_source_resolution
  FOR EACH ROW EXECUTE FUNCTION lps_source_resolution_guard();
--> statement-breakpoint
CREATE TRIGGER lps_source_resolution_immutable BEFORE UPDATE OR DELETE ON lps_source_resolution
  FOR EACH ROW EXECUTE FUNCTION initial_import_immutable();
--> statement-breakpoint
CREATE TRIGGER lps_source_resolution_no_truncate BEFORE TRUNCATE ON lps_source_resolution
  FOR EACH STATEMENT EXECUTE FUNCTION initial_import_immutable();
