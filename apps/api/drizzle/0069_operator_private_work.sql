CREATE TABLE "operator_company_relations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "operator_relation_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"relation_id" uuid NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"author_user_id" uuid NOT NULL,
	"event_date" date NOT NULL,
	"cooperation_value" boolean,
	"body" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "private_work_entry_kind_ck" CHECK ("operator_relation_entries"."kind" in ('cooperation','visit','note') and ("operator_relation_entries"."kind"='cooperation')=("operator_relation_entries"."cooperation_value" is not null)),
	CONSTRAINT "private_work_entry_text_ck" CHECK (case when "operator_relation_entries"."kind"='note' then length(trim("operator_relation_entries"."body"))>0 and length("operator_relation_entries"."body")<=2000 else length("operator_relation_entries"."body")<=1000 end),
	CONSTRAINT "private_work_version_ck" CHECK ("operator_relation_entries"."version">0)
);
--> statement-breakpoint
CREATE TABLE "operator_relation_files" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"relation_id" uuid NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"uploader" uuid NOT NULL,
	"entry_id" uuid,
	"name" text NOT NULL,
	"media_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"digest" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "private_work_file_integrity_ck" CHECK ("operator_relation_files"."size_bytes" between 1 and 26214400 and "operator_relation_files"."digest" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "operator_relation_operations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"actor" uuid NOT NULL,
	"operation_key" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"receipt" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "private_work_operation_digest_ck" CHECK ("operator_relation_operations"."fingerprint" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "private_work_company_owner_uq" ON "operator_company_relations" USING btree ("operator_organization_id","profile_id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_work_relation_scope_uq" ON "operator_company_relations" USING btree ("id","operator_organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_work_entry_scope_uq" ON "operator_relation_entries" USING btree ("id","relation_id","author_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "private_work_actor_key_uq" ON "operator_relation_operations" USING btree ("actor","operation_key");--> statement-breakpoint
ALTER TABLE "operator_company_relations" ADD CONSTRAINT "operator_company_relations_operator_organization_id_organizations_id_fk" FOREIGN KEY ("operator_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_company_relations" ADD CONSTRAINT "operator_company_relations_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_relation_entries" ADD CONSTRAINT "private_work_entry_owner_fk" FOREIGN KEY ("relation_id","operator_organization_id") REFERENCES "public"."operator_company_relations"("id","operator_organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_relation_entries" ADD CONSTRAINT "private_work_entry_author_fk" FOREIGN KEY ("author_user_id","operator_organization_id") REFERENCES "public"."user_accounts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_relation_files" ADD CONSTRAINT "private_work_file_relation_fk" FOREIGN KEY ("relation_id","operator_organization_id") REFERENCES "public"."operator_company_relations"("id","operator_organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_relation_files" ADD CONSTRAINT "private_work_file_uploader_fk" FOREIGN KEY ("uploader","operator_organization_id") REFERENCES "public"."user_accounts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_relation_files" ADD CONSTRAINT "private_work_file_entry_fk" FOREIGN KEY ("entry_id","relation_id","uploader") REFERENCES "public"."operator_relation_entries"("id","relation_id","author_user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_relation_operations" ADD CONSTRAINT "operator_relation_operations_actor_user_accounts_id_fk" FOREIGN KEY ("actor") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "private_work_history_idx" ON "operator_relation_entries" USING btree ("relation_id","kind","event_date","created_at","id") WHERE "operator_relation_entries"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "private_work_file_entry_idx" ON "operator_relation_files" USING btree ("entry_id");
