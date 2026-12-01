-- MIG-09/10, OPR-01. Решение владельца 01.12.2026: на публичном тестовом стенде профили начального импорта публикуются
-- в каталог для приёмки командой test-publish-imported (apply), перед настоящим запуском откатываются ею же (revert).
-- Каждая такая публикация отмечается строкой test_publication: revert узнаёт по ней свои профили и точную редакцию.
-- Expand only (NFR-06): новая таблица и две функции; прежняя версия приложения их не читает.
CREATE TABLE "test_publication" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"revisions" jsonb NOT NULL,
	"update_status_before" "update_status",
	"news_cursor_seeded" boolean DEFAULT false NOT NULL,
	"reverted_at" timestamp with time zone,
	"revert_run_id" uuid,
	CONSTRAINT "test_publication_profile_fk" FOREIGN KEY ("profile_id","organization_id")
		REFERENCES "public"."manufacturer_profile"("id","organization_id"),
	CONSTRAINT "test_publication_revisions_ck" CHECK (jsonb_typeof("revisions")='object'),
	CONSTRAINT "test_publication_revert_ck" CHECK (("reverted_at" IS NULL)=("revert_run_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "test_publication_active_uq" ON "test_publication" ("profile_id") WHERE "reverted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "test_publication_run_idx" ON "test_publication" ("run_id");
--> statement-breakpoint
-- Новостная лента (0068) пишет «Опубликован профиль производителя» при первой строке каталога, а за новостью —
-- уведомления операторам и наблюдателям (0077). Тестовая публикация новостей не создаёт: курсор ленты ставится на ту же
-- редакцию продукции, как 0068 сделала для уже опубликованных профилей. Только для отметки, созданной в этой же транзакции.
CREATE FUNCTION test_publication_seed_news_cursor(p_marker uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m public.test_publication; inserted integer;
BEGIN
 SELECT * INTO m FROM public.test_publication t WHERE t.id=p_marker AND t.reverted_at IS NULL
  AND t.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296) FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Test publication marker of this transaction required' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.catalog_visible c WHERE c.profile_id=m.profile_id) THEN RETURN false; END IF;
 INSERT INTO public.portal_news_catalog_cursor(profile_id,products_revision)
  VALUES(m.profile_id,(m.revisions->>'products')::uuid) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 IF inserted=1 THEN UPDATE public.test_publication SET news_cursor_seeded=true WHERE id=m.id; END IF;
 RETURN inserted=1;
END $$;
--> statement-breakpoint
-- revert: курсор, поставленный тестовой публикацией, снимается, чтобы настоящая первая публикация дала новость как обычно.
-- Только после отката отметки в этой же транзакции и когда профиля уже нет в каталоге; чужой курсор не трогается.
CREATE FUNCTION test_publication_drop_news_cursor(p_marker uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
 SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m public.test_publication;
BEGIN
 SELECT * INTO m FROM public.test_publication t WHERE t.id=p_marker AND t.reverted_at IS NOT NULL AND t.news_cursor_seeded
  AND t.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296);
 IF NOT FOUND THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.catalog_visible c WHERE c.profile_id=m.profile_id) THEN RETURN false; END IF;
 DELETE FROM public.portal_news_catalog_cursor c WHERE c.profile_id=m.profile_id
  AND c.products_revision IS NOT DISTINCT FROM (m.revisions->>'products')::uuid;
 RETURN FOUND;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION test_publication_seed_news_cursor(uuid),test_publication_drop_news_cursor(uuid) FROM PUBLIC;
