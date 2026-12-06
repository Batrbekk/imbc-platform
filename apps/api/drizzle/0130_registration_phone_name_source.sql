-- MAN-01 (owner's ruling 06.12.2026): the self-registration form no longer asks for the legal name and asks for a
-- phone instead. Expand-only (NFR-06): one new table; organizations and user_accounts are not altered, so the
-- previous application version (and every reader of those rows) is unaffected. The previous version writes no row
-- here; a registration it accepts behaves as before (its typed name stays, no phone).
--
-- One row per self-registered manufacturer organisation:
-- phone — the phone from the application, E.164 '+7XXXXXXXXXX'. IMBC calls it to check the applicant (section
--   "Out of scope": "IMBC checks it by calling the contacts"); it prefills an empty company phone in the profile when
--   neither e-Ondiris nor Adata returned one (MAN-06, MAN-11). NULL — an old form build sent none.
-- name_source — where organizations.name came from (MAN-06, MAN-09). 'registration' marks the temporary name (the
--   login email, or the name an old form build still sends; never the BIN, which the administrator does not see,
--   ADM-06). The first legal name from a source replaces it: e-Ondiris, and Adata only when e-Ondiris returned none;
--   an Adata name gives way to a later e-Ondiris name. No row — a name from before this table (migration, import):
--   never replaced automatically.
CREATE TABLE "manufacturer_registration" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"phone" text,
	"name_source" text DEFAULT 'registration' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manufacturer_registration_phone_ck" CHECK ("manufacturer_registration"."phone" is null or "manufacturer_registration"."phone" ~ '^\+7[0-9]{10}$'),
	CONSTRAINT "manufacturer_registration_name_source_ck" CHECK ("manufacturer_registration"."name_source" in ('registration','adata','e_ondiris'))
);
--> statement-breakpoint
ALTER TABLE "manufacturer_registration" ADD CONSTRAINT "manufacturer_registration_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
