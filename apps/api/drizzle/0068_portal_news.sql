CREATE TABLE "portal_news_catalog_cursor" (
	"profile_id" uuid PRIMARY KEY NOT NULL,
	"products_revision" uuid
);
--> statement-breakpoint
CREATE TABLE "portal_news_command" (
	"actor" uuid NOT NULL,
	"key" uuid NOT NULL,
	"input_sha" text NOT NULL,
	"item_id" uuid NOT NULL,
	"receipt" jsonb NOT NULL,
	CONSTRAINT "portal_news_command_actor_key_pk" PRIMARY KEY("actor","key")
);
--> statement-breakpoint
CREATE TABLE "portal_news_item" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"trigger_type" text DEFAULT 'manual' NOT NULL,
	"event_key" text,
	"category" text NOT NULL,
	"profile_id" uuid,
	"target_section" text,
	"title_i18n" jsonb NOT NULL,
	"body_i18n" jsonb NOT NULL,
	"state" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"published_by" uuid,
	"published_at" timestamp (6) with time zone,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp (6) with time zone,
	CONSTRAINT "portal_news_shape_ck" CHECK (category in ('audits','products','company') and trigger_type in ('manual','profile','products','site','agar','project','forecast','str')
 and ((source='manual' and trigger_type='manual' and event_key is null) or (source='auto' and trigger_type<>'manual' and event_key is not null))
 and (target_section is null or (profile_id is not null and target_section in ('about','products','docs'))) and state in ('published','hidden') and (state<>'published' or published_at is not null) and version>0)
);
--> statement-breakpoint
ALTER TABLE "portal_news_catalog_cursor" ADD CONSTRAINT "portal_news_catalog_cursor_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_news_command" ADD CONSTRAINT "portal_news_command_actor_user_accounts_id_fk" FOREIGN KEY ("actor") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_news_command" ADD CONSTRAINT "portal_news_command_item_id_portal_news_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."portal_news_item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_news_item" ADD CONSTRAINT "portal_news_item_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_news_item" ADD CONSTRAINT "portal_news_item_published_by_user_accounts_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_news_event_key_uq" ON "portal_news_item" USING btree ("event_key");--> statement-breakpoint
CREATE INDEX "portal_news_reader_page_idx" ON "portal_news_item" USING btree ("published_at","id") WHERE state='published' and archived_at is null;
--> statement-breakpoint
-- The feed never reads audit diffs, original files, contact data, private reports or draft product content.
CREATE FUNCTION portal_news_valid_copy(v jsonb,max_len integer) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_typeof(v)='object' AND v ?& ARRAY['kk','ru','en'] AND v-ARRAY['kk','ru','en']='{}'::jsonb
 AND NOT EXISTS(SELECT 1 FROM jsonb_each(v) x WHERE jsonb_typeof(x.value)<>'string' OR length(trim(x.value#>>'{}')) NOT BETWEEN 1 AND max_len)
$$;
--> statement-breakpoint
ALTER TABLE portal_news_item ADD CONSTRAINT portal_news_copy_ck CHECK(portal_news_valid_copy(title_i18n,240) AND portal_news_valid_copy(body_i18n,10000));
--> statement-breakpoint
CREATE FUNCTION portal_news_emit(kind text,authority text,pid uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE heading jsonb; summary jsonb; cat text; target text;
BEGIN
 IF pid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.catalog_visible c WHERE c.profile_id=pid AND public.catalog_projection_current(pid)) THEN RETURN; END IF;
 CASE kind
 WHEN 'profile' THEN cat:='company';target:='about'; heading:='{"kk":"Өндірушінің профилі жарияланды","ru":"Опубликован профиль производителя","en":"Manufacturer profile published"}';
 summary:='{"kk":"Тексерілген профиль каталогта қолжетімді.","ru":"Проверенный профиль доступен в каталоге.","en":"The verified profile is available in the catalogue."}';
 WHEN 'products' THEN cat:='products';target:='products'; heading:='{"kk":"Өнім туралы мәліметтер жаңартылды","ru":"Обновлены сведения о продукции","en":"Product information updated"}';
 summary:='{"kk":"Профильде өнім туралы тексерілген мәліметтер жарияланды.","ru":"В профиле опубликованы проверенные сведения о продукции.","en":"Verified product information is now published on the profile."}';
 WHEN 'site' THEN cat:='audits';target:='docs';heading:='{"kk":"Алаңды тексеру расталды","ru":"Подтверждено обследование площадки","en":"Site survey confirmed"}';
 summary:='{"kk":"Каталогта алаңды тексерудің жария нәтижесі жаңартылды.","ru":"В каталоге обновлён публичный результат обследования площадки.","en":"The public site survey result has been updated in the catalogue."}';
 WHEN 'project' THEN cat:='company';target:='about';heading:='{"kk":"Оқшаулау жобасы жарияланды","ru":"Опубликован проект локализации","en":"Localization project published"}';
 summary:='{"kk":"Оқшаулау тізіліміне жоба қосылды.","ru":"В реестре локализации появился новый проект.","en":"A new project is available in the localization register."}';
 ELSE RAISE EXCEPTION 'No public publication authority'; END CASE;
 INSERT INTO public.portal_news_item(source,trigger_type,event_key,category,profile_id,target_section,title_i18n,body_i18n,state,published_at)
 VALUES('auto',kind,authority,cat,pid,CASE WHEN pid IS NOT NULL THEN target END,heading,summary,'published',clock_timestamp()) ON CONFLICT(event_key) DO NOTHING;
END $$;
--> statement-breakpoint
INSERT INTO portal_news_catalog_cursor(profile_id,products_revision)
SELECT c.profile_id,m.section_revision_id FROM catalog_visible c
 LEFT JOIN catalog_projection_section m ON m.profile_id=c.profile_id AND m.kind='products' WHERE catalog_projection_current(c.profile_id);
--> statement-breakpoint
CREATE FUNCTION portal_news_from_catalog() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE pid uuid:=NEW.profile_id; current_revision uuid; previous_revision uuid; inserted integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.catalog_visible c WHERE c.profile_id=pid AND public.catalog_projection_current(pid)) THEN RETURN NULL; END IF;
 SELECT section_revision_id INTO current_revision FROM public.catalog_projection_section WHERE profile_id=pid AND kind='products';
 INSERT INTO public.portal_news_catalog_cursor(profile_id,products_revision) VALUES(pid,current_revision) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS inserted=ROW_COUNT;
 IF inserted=1 THEN PERFORM public.portal_news_emit('profile','profile:'||pid,pid);
 ELSE
  SELECT products_revision INTO previous_revision FROM public.portal_news_catalog_cursor WHERE profile_id=pid FOR UPDATE;
  IF current_revision IS NOT NULL AND previous_revision IS DISTINCT FROM current_revision THEN
   UPDATE public.portal_news_catalog_cursor SET products_revision=current_revision WHERE profile_id=pid;
   PERFORM public.portal_news_emit('products','products:'||current_revision,pid);
  END IF;
 END IF;
 RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER portal_news_catalog_change AFTER INSERT OR UPDATE ON catalog_visible DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION portal_news_from_catalog();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER portal_news_verified_products AFTER INSERT OR UPDATE ON catalog_projection_section DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN(NEW.kind='products') EXECUTE FUNCTION portal_news_from_catalog();
--> statement-breakpoint
CREATE FUNCTION portal_news_from_site() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT NEW.site_surveyed OR (TG_OP='UPDATE' AND OLD.site_surveyed) THEN RETURN NULL; END IF;
 IF EXISTS(SELECT 1 FROM public.site_survey_publication_state s JOIN public.catalog_visible c ON c.profile_id=s.profile_id AND c.site_surveyed
 WHERE s.profile_id=NEW.profile_id AND s.generation=NEW.generation AND s.site_surveyed) THEN
 PERFORM public.portal_news_emit('site','site:'||NEW.profile_id||':'||NEW.generation,NEW.profile_id); END IF; RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER portal_news_site_publication AFTER INSERT OR UPDATE ON site_survey_publication_state DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN(NEW.site_surveyed) EXECUTE FUNCTION portal_news_from_site();
--> statement-breakpoint
CREATE FUNCTION portal_news_from_lps() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE company uuid;
BEGIN
 SELECT p.manufacturer_profile_id INTO company FROM public.lps_entry p JOIN public.lps_company c ON c.id=p.lps_company_id AND c.deleted_at IS NULL WHERE p.id=NEW.id AND p.deleted_at IS NULL;
 IF FOUND THEN PERFORM public.portal_news_emit('project','project:'||NEW.id,company); END IF; RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER portal_news_lps_publication AFTER INSERT ON lps_entry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION portal_news_from_lps();
--> statement-breakpoint
REVOKE ALL ON FUNCTION portal_news_emit(text,text,uuid),portal_news_from_catalog(),portal_news_from_site(),portal_news_from_lps() FROM PUBLIC;
