ALTER TYPE "public"."file_purpose" ADD VALUE 'company_logo';--> statement-breakpoint
ALTER TABLE "main_information" ADD COLUMN "company_description" text;--> statement-breakpoint
ALTER TABLE "main_information" ADD COLUMN "logo_file_id" uuid;--> statement-breakpoint
ALTER TABLE "main_information" ADD CONSTRAINT "main_information_logo_org_fk" FOREIGN KEY ("logo_file_id","organization_id") REFERENCES "public"."file_object"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "main_information_logo_org_idx" ON "main_information" USING btree ("logo_file_id","organization_id") WHERE "main_information"."logo_file_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "main_information" ADD CONSTRAINT "main_information_description_ck" CHECK (char_length("main_information"."company_description") <= 2000);
--> statement-breakpoint
-- Register the new tenant FK with the standard purge/attachment race guard.
SELECT install_file_binding_guards();
