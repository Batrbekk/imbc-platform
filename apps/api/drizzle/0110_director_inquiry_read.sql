-- IMBC-18 / NOT-32 (ТЗ v1.4): генеральный директор IMBC видит каждый запрос оператора, ответ производителя и то,
-- открыт ли запрос, — в той же проекции, что SME, и только на чтение.
-- Expand-only (NFR-06): заменяются тела функций с прежними сигнатурами и добавляется одна служебная функция.
-- Прежняя версия приложения директора в эти функции не передаёт (её проверка роли отказывает раньше).
-- Строку policy_rule `director / c_imbc / inquiry.read / none` пишет мигратор после этой миграции (policy-data.ts).
CREATE OR REPLACE FUNCTION portal_inquiry_allowed(r text,act text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce(bool_and(effect='allow' AND condition=CASE WHEN r IN('expert','director') THEN 'none' ELSE 'own_organisation' END),false)
 FROM public.policy_rule WHERE role::text=r AND action=act AND data_class::text=CASE
 WHEN r IN('expert','director') THEN 'c_imbc' WHEN r='manufacturer' THEN 'b_manufacturer' ELSE 'd_operator' END
$$;
--> statement-breakpoint
-- Директор IMBC читает ровно то, что видит SME: дальше функции получают роль 'expert', поэтому маскировка анонимных
-- обращений, видимость и поля строк у него те же. Запись (inquiry.write) директору не разрешается никогда.
CREATE OR REPLACE FUNCTION portal_inquiry_actor(a uuid,o uuid,act text DEFAULT 'inquiry.read') RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text;
BEGIN
 SELECT u.role::text INTO r FROM public.user_accounts u JOIN public.organizations z ON z.id=u.organization_id
 WHERE u.id=a AND u.organization_id=o AND u.state='active' AND
 ((u.role='expert' AND z.type='imbc') OR (u.role='director' AND z.type='imbc') OR (u.role='manufacturer' AND z.type='manufacturer') OR (u.role='operator' AND z.type='operator'))
 FOR SHARE OF u,z;
 IF r IS NULL OR (r='director' AND act<>'inquiry.read') OR NOT public.portal_inquiry_allowed(r,act) THEN RAISE EXCEPTION 'Not permitted' USING ERRCODE='PI403'; END IF;
 IF r='director' THEN RETURN 'expert'; END IF;
 RETURN r;
END $$;
--> statement-breakpoint
-- Истинная роль по учётной записи: функции чтения получают 'expert' и директора иначе не отличают.
CREATE FUNCTION portal_inquiry_read_only(a uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.user_accounts u WHERE u.id=a AND u.role='director')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION portal_inquiry_read_only(uuid) FROM PUBLIC;
--> statement-breakpoint
-- Тело 0101 без изменений, кроме первого условия: директору ответ не предлагается.
CREATE OR REPLACE FUNCTION portal_inquiry_can_reply(a uuid,o uuid,wanted uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o);
BEGIN
 RETURN NOT public.portal_inquiry_read_only(a) AND public.portal_inquiry_allowed(r,'inquiry.write') AND EXISTS(SELECT 1 FROM public.portal_inquiry t WHERE t.id=wanted AND public.portal_inquiry_visible(t,a,o,r)
 AND (t.origin<>'operator' OR t.recipient<>'manufacturer' OR (r='manufacturer' AND NOT t.replied)) AND NOT
 (t.old_imbc IS NOT NULL AND EXISTS(SELECT 1 FROM public.imbc_request z WHERE z.id=t.old_imbc AND z.status='closed' AND z.reply IS NULL)));
END $$;
--> statement-breakpoint
-- Отметка прочтения — тоже запись (личная квитанция и строка аудита): директору 403. Тела 0065 без изменений.
CREATE OR REPLACE FUNCTION portal_inquiry_mark(a uuid,o uuid,wanted uuid,v integer,value boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o); t public.portal_inquiry;
BEGIN
 IF public.portal_inquiry_read_only(a) THEN RAISE EXCEPTION 'Not permitted' USING ERRCODE='PI403'; END IF;
 SELECT * INTO t FROM public.portal_inquiry x WHERE x.id=wanted AND public.portal_inquiry_visible(x,a,o,r) FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Not found' USING ERRCODE='PI404'; END IF;
 IF t.version<>v THEN RAISE EXCEPTION 'Version changed' USING ERRCODE='PI409'; END IF;
 IF value=(SELECT coalesce((SELECT rd.is_read FROM public.portal_inquiry_read rd WHERE rd.inquiry_id=wanted AND rd.user_id=a AND rd.version=t.version),t.last_actor=a)) THEN RETURN; END IF;
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
 VALUES(a,o,'inquiry.read_marked','inquiry',wanted::text,'ok',jsonb_build_object('version',v,'isRead',value));
 INSERT INTO public.portal_inquiry_read VALUES(wanted,a,v,value) ON CONFLICT(inquiry_id,user_id) DO UPDATE SET version=excluded.version,is_read=excluded.is_read;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION portal_inquiry_mark_all(a uuid,o uuid,stamp timestamptz) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r text:=public.portal_inquiry_actor(a,o); snap pg_snapshot; count_rows integer;
BEGIN
 IF public.portal_inquiry_read_only(a) THEN RAISE EXCEPTION 'Not permitted' USING ERRCODE='PI403'; END IF;
 SELECT s.snapshot INTO snap FROM public.portal_inquiry_list_snapshot s WHERE s.actor=a AND s.as_of=stamp AND stamp>=clock_timestamp()-interval '24 hours';
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown listing snapshot' USING ERRCODE='PI409'; END IF;
 WITH visible AS(SELECT t.id,t.version FROM public.portal_inquiry t LEFT JOIN public.portal_inquiry_read rd ON rd.inquiry_id=t.id AND rd.user_id=a
 WHERE public.portal_inquiry_visible(t,a,o,r) AND pg_visible_in_snapshot(t.changed_xid,snap)
 AND NOT(CASE WHEN rd.version=t.version THEN rd.is_read ELSE coalesce(t.last_actor=a,false) END) ORDER BY t.id FOR NO KEY UPDATE OF t)
 INSERT INTO public.portal_inquiry_read SELECT id,a,version,true FROM visible
 ON CONFLICT(inquiry_id,user_id) DO UPDATE SET version=excluded.version,is_read=true;
 GET DIAGNOSTICS count_rows=ROW_COUNT;
 IF count_rows>0 THEN
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
  VALUES(a,o,'inquiry.read_all','inquiry_mailbox',a::text,'ok',jsonb_build_object('changed',count_rows)); END IF;
 RETURN count_rows;
END $$;
