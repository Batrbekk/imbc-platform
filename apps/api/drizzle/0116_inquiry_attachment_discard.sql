-- P1-03 (аудит 02.12.2026), OPR-23/24: вложение, загруженное в форму запроса и не отправленное, удаляет его автор
-- (× у файла, «Отмена» формы). Удаляется только собственная строка, ещё не привязанная к сообщению; привязку
-- (portal_inquiry_bind) и удаление сериализует блокировка строки, поэтому отправленное вложение не удаляется.
-- Возвращается ключ объекта: байты удаляет приложение после фиксации. Expand only (NFR-06): новая функция,
-- прежняя версия приложения её не вызывает.
CREATE FUNCTION portal_inquiry_discard_file(a uuid,o uuid,f uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE k text;
BEGIN
 PERFORM public.portal_inquiry_actor(a,o,'inquiry.write');
 DELETE FROM public.portal_inquiry_attachment WHERE id=f AND owner_id=a AND owner_org=o AND message_id IS NULL
  RETURNING storage_key INTO k;
 IF k IS NULL THEN RAISE EXCEPTION 'Not found' USING ERRCODE='PI404'; END IF;
 RETURN k;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION portal_inquiry_discard_file(uuid,uuid,uuid) FROM PUBLIC;
