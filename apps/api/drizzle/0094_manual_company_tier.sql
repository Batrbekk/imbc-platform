ALTER TYPE "public"."profile_tier" ADD VALUE 'tier_3';--> statement-breakpoint
CREATE TABLE "profile_tier_selection" (
	"profile_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"tier" "profile_tier" NOT NULL,
	"source" text NOT NULL,
	"chosen_by" uuid NOT NULL,
	"chosen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_tier_selection_source_ck" CHECK ("profile_tier_selection"."source" in ('initial_review','manual'))
);
--> statement-breakpoint
ALTER TABLE "profile_tier_selection" ADD CONSTRAINT "profile_tier_selection_chosen_by_user_accounts_id_fk" FOREIGN KEY ("chosen_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_tier_selection" ADD CONSTRAINT "profile_tier_selection_profile_org_fk" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE cascade ON UPDATE no action;