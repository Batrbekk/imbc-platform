-- Замечание IMBC 03.12.2026, п. 4 (решение владельца 05.12.2026 «ты поправь»): «Каталог IMBC» → «Реестр компаний IMBC» и в текстах,
-- которые хранит база. Expand only (NFR-06): та же сигнатура генератора авто-новостей (0068), меняются только тексты сводок
-- «Опубликован профиль» и «Подтверждено обследование площадки». Уже опубликованные авто-новости и справочная статья «Обзор»
-- исправляются, только если их текст остался исходным (правки Администратора не трогаем).
CREATE OR REPLACE FUNCTION portal_news_emit(kind text,authority text,pid uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE heading jsonb; summary jsonb; cat text; target text;
BEGIN
 IF pid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.catalog_visible c WHERE c.profile_id=pid AND public.catalog_projection_current(pid)) THEN RETURN; END IF;
 CASE kind
 WHEN 'profile' THEN cat:='company';target:='about'; heading:='{"kk":"Өндірушінің профилі жарияланды","ru":"Опубликован профиль производителя","en":"Manufacturer profile published"}';
 summary:='{"kk":"Тексерілген профиль IMBC компаниялар тізілімінде қолжетімді.","ru":"Проверенный профиль доступен в реестре компаний IMBC.","en":"The verified profile is available in the IMBC company registry."}';
 WHEN 'products' THEN cat:='products';target:='products'; heading:='{"kk":"Өнім туралы мәліметтер жаңартылды","ru":"Обновлены сведения о продукции","en":"Product information updated"}';
 summary:='{"kk":"Профильде өнім туралы тексерілген мәліметтер жарияланды.","ru":"В профиле опубликованы проверенные сведения о продукции.","en":"Verified product information is now published on the profile."}';
 WHEN 'site' THEN cat:='audits';target:='docs';heading:='{"kk":"Алаңды тексеру расталды","ru":"Подтверждено обследование площадки","en":"Site survey confirmed"}';
 summary:='{"kk":"IMBC компаниялар тізілімінде алаңды тексерудің жария нәтижесі жаңартылды.","ru":"В реестре компаний IMBC обновлён публичный результат обследования площадки.","en":"The public site survey result has been updated in the IMBC company registry."}';
 WHEN 'project' THEN cat:='company';target:='about';heading:='{"kk":"Оқшаулау жобасы жарияланды","ru":"Опубликован проект локализации","en":"Localization project published"}';
 summary:='{"kk":"Оқшаулау тізіліміне жоба қосылды.","ru":"В реестре локализации появился новый проект.","en":"A new project is available in the localization register."}';
 ELSE RAISE EXCEPTION 'No public publication authority'; END CASE;
 INSERT INTO public.portal_news_item(source,trigger_type,event_key,category,profile_id,target_section,title_i18n,body_i18n,state,published_at)
 VALUES('auto',kind,authority,cat,pid,CASE WHEN pid IS NOT NULL THEN target END,heading,summary,'published',clock_timestamp()) ON CONFLICT(event_key) DO NOTHING;
END $$;
--> statement-breakpoint
UPDATE portal_news_item SET body_i18n='{"kk":"Тексерілген профиль IMBC компаниялар тізілімінде қолжетімді.","ru":"Проверенный профиль доступен в реестре компаний IMBC.","en":"The verified profile is available in the IMBC company registry."}'::jsonb
 WHERE source='auto' AND trigger_type='profile' AND body_i18n='{"kk":"Тексерілген профиль каталогта қолжетімді.","ru":"Проверенный профиль доступен в каталоге.","en":"The verified profile is available in the catalogue."}'::jsonb;
--> statement-breakpoint
UPDATE portal_news_item SET body_i18n='{"kk":"IMBC компаниялар тізілімінде алаңды тексерудің жария нәтижесі жаңартылды.","ru":"В реестре компаний IMBC обновлён публичный результат обследования площадки.","en":"The public site survey result has been updated in the IMBC company registry."}'::jsonb
 WHERE source='auto' AND trigger_type='site' AND body_i18n='{"kk":"Каталогта алаңды тексерудің жария нәтижесі жаңартылды.","ru":"В каталоге обновлён публичный результат обследования площадки.","en":"The public site survey result has been updated in the catalogue."}'::jsonb;
--> statement-breakpoint
UPDATE help_articles SET content_i18n=jsonb_build_object(
   'ru', replace(content_i18n->>'ru', 'Перейдите в каталог, чтобы увидеть', 'Перейдите в реестр компаний, чтобы увидеть'),
   'kk', replace(content_i18n->>'kk', 'көру үшін каталогқа өтіңіз', 'көру үшін компаниялар тізіліміне өтіңіз'),
   'en', replace(content_i18n->>'en', 'Open the catalogue to see', 'Open the company registry to see'))
 WHERE id='f9bac389-f489-55b0-978c-b9f5e1efa64f' AND source='reference'
   AND content_i18n ?& array['ru','kk','en'] AND (SELECT count(*) FROM jsonb_object_keys(content_i18n))=3
   AND (content_i18n->>'ru' LIKE '%Перейдите в каталог, чтобы увидеть%' OR content_i18n->>'kk' LIKE '%көру үшін каталогқа өтіңіз%' OR content_i18n->>'en' LIKE '%Open the catalogue to see%');
