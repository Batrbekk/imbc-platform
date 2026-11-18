ALTER TABLE "dictionary_entry" ADD CONSTRAINT "dictionary_entry_id_parent_uq" UNIQUE("id","parent_entry_id");
--> statement-breakpoint
CREATE TABLE "forecast_classification" (
	"subcommodity_id" uuid NOT NULL,
	"commodity_type_id" uuid NOT NULL,
	"approved_by" uuid NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forecast_classification_subcommodity_id_commodity_type_id_pk" PRIMARY KEY("subcommodity_id","commodity_type_id")
);
--> statement-breakpoint
CREATE TABLE "forecast_import_issue" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"forecast_version_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"field" text,
	"problem" text NOT NULL,
	"source_values" jsonb,
	"resolution" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "forecast_import_issue_row_ck" CHECK ("forecast_import_issue"."row_number" between 2 and 1048576),
	CONSTRAINT "forecast_import_issue_field_ck" CHECK ("forecast_import_issue"."field" in ('source_id','kpved_code','kpved_name','tn_ved_code','commodity','subcommodity','description','unit','total_quantity')),
	CONSTRAINT "forecast_import_issue_problem_ck" CHECK (btrim("forecast_import_issue"."problem") <> ''),
	CONSTRAINT "forecast_import_issue_permitted_source_ck" CHECK ("forecast_import_issue"."source_values" is null or (jsonb_typeof("forecast_import_issue"."source_values") = 'object' and ("forecast_import_issue"."source_values" - ARRAY['source_id','kpved_code','kpved_name','tn_ved_code','commodity','subcommodity','description','unit','total_quantity']) = '{}'::jsonb)),
	CONSTRAINT "forecast_import_issue_resolution_ck" CHECK (("forecast_import_issue"."resolution" is null and "forecast_import_issue"."resolved_by" is null and "forecast_import_issue"."resolved_at" is null) or ("forecast_import_issue"."resolution" is not null and btrim("forecast_import_issue"."resolution") <> '' and "forecast_import_issue"."resolved_by" is not null and "forecast_import_issue"."resolved_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "forecast_line" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"forecast_version_id" uuid NOT NULL,
	"row_number" integer NOT NULL,
	"source_id" text,
	"kpved_code" text,
	"kpved_name" text,
	"kpved_entry_id" uuid,
	"tn_ved_code" text NOT NULL,
	"commodity_id" uuid NOT NULL,
	"subcommodity_id" uuid NOT NULL,
	"description" text NOT NULL,
	"unit_id" uuid NOT NULL,
	"total_quantity" numeric NOT NULL,
	CONSTRAINT "forecast_line_row_ck" CHECK ("forecast_line"."row_number" between 2 and 1048576),
	CONSTRAINT "forecast_line_tn_ved_ck" CHECK ("forecast_line"."tn_ved_code" ~ '^[0-9]{1,10}$'),
	CONSTRAINT "forecast_line_description_ck" CHECK (btrim("forecast_line"."description") <> ''),
	CONSTRAINT "forecast_line_staging_quantity_ck" CHECK ("forecast_line"."total_quantity" >= 0 and "forecast_line"."total_quantity" < 'Infinity'::numeric)
);
--> statement-breakpoint
CREATE TABLE "forecast_version" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"horizon_end_year" integer NOT NULL,
	"imported_at" timestamp with time zone DEFAULT now() NOT NULL,
	"imported_by" uuid NOT NULL,
	"published_at" timestamp with time zone,
	"published_by" uuid,
	"is_current" boolean DEFAULT false NOT NULL,
	CONSTRAINT "forecast_version_horizon_ck" CHECK ("forecast_version"."horizon_end_year" between 1000 and 9999),
	CONSTRAINT "forecast_version_publish_ck" CHECK (("forecast_version"."published_at" is null) = ("forecast_version"."published_by" is null) and (not "forecast_version"."is_current" or "forecast_version"."published_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "forecast_classification" ADD CONSTRAINT "forecast_classification_subcommodity_id_dictionary_entry_id_fk" FOREIGN KEY ("subcommodity_id") REFERENCES "public"."dictionary_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_classification" ADD CONSTRAINT "forecast_classification_commodity_type_id_dictionary_entry_id_fk" FOREIGN KEY ("commodity_type_id") REFERENCES "public"."dictionary_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_classification" ADD CONSTRAINT "forecast_classification_approved_by_user_accounts_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_import_issue" ADD CONSTRAINT "forecast_import_issue_forecast_version_id_forecast_version_id_fk" FOREIGN KEY ("forecast_version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_import_issue" ADD CONSTRAINT "forecast_import_issue_resolved_by_user_accounts_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_line" ADD CONSTRAINT "forecast_line_forecast_version_id_forecast_version_id_fk" FOREIGN KEY ("forecast_version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_line" ADD CONSTRAINT "forecast_line_kpved_entry_id_dictionary_entry_id_fk" FOREIGN KEY ("kpved_entry_id") REFERENCES "public"."dictionary_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_line" ADD CONSTRAINT "forecast_line_commodity_id_dictionary_entry_id_fk" FOREIGN KEY ("commodity_id") REFERENCES "public"."dictionary_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_line" ADD CONSTRAINT "forecast_line_subcommodity_id_dictionary_entry_id_fk" FOREIGN KEY ("subcommodity_id") REFERENCES "public"."dictionary_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_line" ADD CONSTRAINT "forecast_line_unit_id_dictionary_entry_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."dictionary_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_line" ADD CONSTRAINT "forecast_line_subcommodity_parent_fk" FOREIGN KEY ("subcommodity_id","commodity_id") REFERENCES "public"."dictionary_entry"("id","parent_entry_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_version" ADD CONSTRAINT "forecast_version_imported_by_user_accounts_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "forecast_version" ADD CONSTRAINT "forecast_version_published_by_user_accounts_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "forecast_import_issue_version_row_idx" ON "forecast_import_issue" USING btree ("forecast_version_id","row_number");--> statement-breakpoint
CREATE UNIQUE INDEX "forecast_line_version_row_uq" ON "forecast_line" USING btree ("forecast_version_id","row_number");--> statement-breakpoint
CREATE INDEX "forecast_line_version_tn_ved_idx" ON "forecast_line" USING btree ("forecast_version_id","tn_ved_code" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "forecast_line_subcommodity_parent_idx" ON "forecast_line" USING btree ("subcommodity_id","commodity_id");--> statement-breakpoint
CREATE INDEX "forecast_line_version_hierarchy_idx" ON "forecast_line" USING btree ("forecast_version_id","commodity_id","subcommodity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "forecast_version_current_uq" ON "forecast_version" USING btree ("is_current") WHERE "forecast_version"."is_current";
--> statement-breakpoint
-- Dictionary identities only. No real rows, unit aliases, or A–E crosswalks are shipped.
INSERT INTO dictionary(code,name) VALUES
 ('forecast_commodity','Forecast commodity'),('forecast_subcommodity','Forecast subcommodity'),
 ('kpved','KPVED'),('unit','Unit of measure') ON CONFLICT(code) DO NOTHING;
--> statement-breakpoint
CREATE FUNCTION forecast_validate_line_dictionary() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM dictionary_entry c JOIN dictionary cd ON cd.id=c.dictionary_id AND cd.code='forecast_commodity'
   JOIN dictionary_entry s ON s.id=NEW.subcommodity_id AND s.parent_entry_id=c.id
   JOIN dictionary sd ON sd.id=s.dictionary_id AND sd.code='forecast_subcommodity'
   WHERE c.id=NEW.commodity_id AND c.retired_at IS NULL AND s.retired_at IS NULL
 ) OR NOT EXISTS (
   SELECT 1 FROM dictionary_entry u JOIN dictionary ud ON ud.id=u.dictionary_id AND ud.code='unit'
   WHERE u.id=NEW.unit_id AND u.retired_at IS NULL
 ) OR (NEW.kpved_entry_id IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM dictionary_entry k JOIN dictionary kd ON kd.id=k.dictionary_id AND kd.code='kpved'
   WHERE k.id=NEW.kpved_entry_id AND k.retired_at IS NULL
 )) THEN
   RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='forecast_line_dictionary', MESSAGE='Forecast line requires the current forecast hierarchy and dictionary kinds';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER forecast_line_dictionary BEFORE INSERT OR UPDATE OF commodity_id,subcommodity_id,unit_id,kpved_entry_id
 ON forecast_line FOR EACH ROW EXECUTE FUNCTION forecast_validate_line_dictionary();
--> statement-breakpoint
CREATE FUNCTION forecast_validate_classification() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,public AS $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM dictionary_entry s JOIN dictionary sd ON sd.id=s.dictionary_id AND sd.code='forecast_subcommodity'
   JOIN dictionary_entry c ON c.id=s.parent_entry_id
   JOIN dictionary cd ON cd.id=c.dictionary_id AND cd.code='forecast_commodity'
   CROSS JOIN dictionary_entry t
   JOIN dictionary td ON td.id=t.dictionary_id AND td.code='commodity_type'
   JOIN dictionary_entry g ON g.id=t.parent_entry_id
   JOIN dictionary gd ON gd.id=g.dictionary_id AND gd.code='commodity_group'
   WHERE s.id=NEW.subcommodity_id AND t.id=NEW.commodity_type_id AND s.retired_at IS NULL
     AND c.retired_at IS NULL AND t.retired_at IS NULL AND g.retired_at IS NULL
 ) THEN
   RAISE EXCEPTION USING ERRCODE='23514', CONSTRAINT='forecast_classification_dictionary', MESSAGE='Forecast crosswalk requires separate current forecast and manufacturer hierarchies';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER forecast_classification_dictionary BEFORE INSERT OR UPDATE OF subcommodity_id,commodity_type_id
 ON forecast_classification FOR EACH ROW EXECUTE FUNCTION forecast_validate_classification();
--> statement-breakpoint
REVOKE ALL ON TABLE forecast_version,forecast_import_issue,forecast_line,forecast_classification FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION forecast_validate_line_dictionary(),forecast_validate_classification() FROM PUBLIC;
