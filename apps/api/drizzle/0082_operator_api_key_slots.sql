DROP INDEX "api_access_active_org_uq";--> statement-breakpoint
ALTER TABLE "api_access" ADD COLUMN "slot" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "api_access" ADD COLUMN "slot_released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "api_access" ADD COLUMN "purpose" text;--> statement-breakpoint
CREATE UNIQUE INDEX "api_access_active_slot_uq" ON "api_access" USING btree ("organization_id","slot") WHERE "api_access"."revoked_at" is null and "api_access"."slot_released_at" is null;--> statement-breakpoint
ALTER TABLE "api_access" ADD CONSTRAINT "api_access_slot_ck" CHECK ("api_access"."slot" in (1,2));--> statement-breakpoint
ALTER TABLE "api_access" ADD CONSTRAINT "api_access_released_ck" CHECK ("api_access"."slot_released_at" is null or ("api_access"."expires_at" is not null and "api_access"."slot_released_at" >= "api_access"."expires_at"));--> statement-breakpoint
ALTER TABLE "api_access" ADD CONSTRAINT "api_access_purpose_ck" CHECK ("api_access"."purpose" is null or char_length(btrim("api_access"."purpose")) between 1 and 160);