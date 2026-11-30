-- ADM-03, DBML 28.11 (organizations.deleted_at): «Удаление допускается без активных участников, отзывает ключи
-- и сохраняет историю». Expand-only (NFR-06): a new table, so queries of the previous application and of older
-- schemas against `organizations` are unchanged; an organization row is never removed.
CREATE TABLE "admin_organization_deletion" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_by" uuid NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_organization_deletion" ADD CONSTRAINT "admin_organization_deletion_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_organization_deletion" ADD CONSTRAINT "admin_organization_deletion_deleted_by_user_accounts_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
