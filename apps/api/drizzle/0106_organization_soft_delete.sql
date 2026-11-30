-- ADM-03, DBML 28.11 (organizations.deleted_at): «Удаление допускается без активных участников, отзывает ключи
-- и сохраняет историю». Expand-only (NFR-06): a nullable column the previous application never writes, a check
-- that holds for every existing row, and the operator/observer name key narrowed to organizations not deleted.
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_deleted_type_ck" CHECK ("organizations"."deleted_at" is null or "organizations"."type" in ('operator', 'observer'));--> statement-breakpoint
CREATE UNIQUE INDEX "organizations_name_live_uq" ON "organizations" USING btree ("type",lower("name")) WHERE "organizations"."type" <> 'manufacturer' and "organizations"."deleted_at" is null;--> statement-breakpoint
DROP INDEX "organizations_name_uq";--> statement-breakpoint
ALTER INDEX "organizations_name_live_uq" RENAME TO "organizations_name_uq";
