-- Решение владельца 30.11.2026 (delta v1.4, IMBC-07, EXT-02): синхронизация Adata и e-Ondiris у администратора.
-- Expand-only (NFR-06): новое значение повода попытки для ручного запуска по одной компании и новая таблица
-- квартального прогона по всем компаниям. Прежнее приложение этого значения не пишет и таблицу не читает;
-- значение перечисления в этой же пачке миграций не используется (ALTER TYPE ... ADD VALUE).
ALTER TYPE "public"."external_check_trigger" ADD VALUE IF NOT EXISTS 'admin_sync';--> statement-breakpoint
CREATE TABLE "adata_quarterly_run" (
	"quarter_start" date PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"dispatched" integer DEFAULT 0 NOT NULL,
	"remaining" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "adata_quarterly_run_counts_check" CHECK ("adata_quarterly_run"."dispatched" >= 0 and "adata_quarterly_run"."remaining" >= 0),
	CONSTRAINT "adata_quarterly_run_quarter_check" CHECK (extract(day from "adata_quarterly_run"."quarter_start") = 1 and extract(month from "adata_quarterly_run"."quarter_start") in (1,4,7,10))
);
