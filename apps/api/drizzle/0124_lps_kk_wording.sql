-- P2-02 (wave 2 дизайнера, решение владельца 05.12.2026 п. 2 — тексты из словарей прототипа): казахский термин
-- «локализация» в авто-новости о проекте LPS — «Жергіліктендіру», не «Оқшаулау». Номер 0124 может смениться при слиянии
-- (параллельные ветки). Expand only (NFR-06): та же сигнатура генератора (0068, 0123), меняются только kk-тексты варианта
-- 'project'. Уже опубликованные авто-новости правятся, только если заголовок или сводка остались исходными (правки
-- Администратора не трогаем). Прежняя версия приложения читает новые тексты как обычные (без подстановки «компания — объект»).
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
 WHEN 'project' THEN cat:='company';target:='about';heading:='{"kk":"Жергіліктендіру жобасы жарияланды","ru":"Опубликован проект локализации","en":"Localization project published"}';
 summary:='{"kk":"Жергіліктендіру тізіліміне жоба қосылды.","ru":"В реестре локализации появился новый проект.","en":"A new project is available in the localization register."}';
 ELSE RAISE EXCEPTION 'No public publication authority'; END CASE;
 INSERT INTO public.portal_news_item(source,trigger_type,event_key,category,profile_id,target_section,title_i18n,body_i18n,state,published_at)
 VALUES('auto',kind,authority,cat,pid,CASE WHEN pid IS NOT NULL THEN target END,heading,summary,'published',clock_timestamp()) ON CONFLICT(event_key) DO NOTHING;
END $$;
--> statement-breakpoint
UPDATE portal_news_item SET title_i18n='{"kk":"Жергіліктендіру жобасы жарияланды","ru":"Опубликован проект локализации","en":"Localization project published"}'::jsonb
 WHERE source='auto' AND trigger_type='project' AND title_i18n='{"kk":"Оқшаулау жобасы жарияланды","ru":"Опубликован проект локализации","en":"Localization project published"}'::jsonb;
--> statement-breakpoint
UPDATE portal_news_item SET body_i18n='{"kk":"Жергіліктендіру тізіліміне жоба қосылды.","ru":"В реестре локализации появился новый проект.","en":"A new project is available in the localization register."}'::jsonb
 WHERE source='auto' AND trigger_type='project' AND body_i18n='{"kk":"Оқшаулау тізіліміне жоба қосылды.","ru":"В реестре локализации появился новый проект.","en":"A new project is available in the localization register."}'::jsonb;
