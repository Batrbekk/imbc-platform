ALTER TABLE "production_photo" ADD COLUMN "category" text DEFAULT 'inside' NOT NULL;--> statement-breakpoint
ALTER TABLE "production_photo" ADD COLUMN "caption" text;--> statement-breakpoint
ALTER TABLE "production_photo" ADD CONSTRAINT "production_photo_category_ck" CHECK ("production_photo"."category" IN ('outside','plan','inside'));--> statement-breakpoint
ALTER TABLE "production_photo" ADD CONSTRAINT "production_photo_caption_ck" CHECK (length("production_photo"."caption") <= 200);