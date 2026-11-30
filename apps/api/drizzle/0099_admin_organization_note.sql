CREATE TABLE "admin_organization_note" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "admin_organization_note_length_ck" CHECK (char_length("admin_organization_note"."note") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "admin_organization_note" ADD CONSTRAINT "admin_organization_note_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;