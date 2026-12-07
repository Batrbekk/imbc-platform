-- OPR-03, OPR-15 (сверка с прототипом 07.12.2026): форма подписки предлагает «e-Ondiris» («Есть данные» / «Нет данных»),
-- как `subKeys` прототипа; условие — общий фильтр каталога `eondiris` (отметка реестра e-Ondiris в проекции видимых
-- профилей). К допустимым ключам сохранённой выборки добавлен `eondiris`. Функции 0119 (правка, с адресом запроса) и
-- 0117 (создание) повторены без изменений, кроме списка ключей. Expand only (NFR-06): прежние подписки остаются
-- допустимыми, прежняя версия приложения нового ключа не отправляет; её сигнатура правки (0071) вызывает эту же функцию.
CREATE OR REPLACE FUNCTION public.portal_export_edit(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p_id uuid,p_key uuid,p_version integer,p_name text,p_filters jsonb,p_format export_format,p_period subscription_period,p_ip inet)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; was public.export_subscriptions; old public.portal_subscription_edit; intent jsonb; receipt jsonb;
BEGIN
 PERFORM public.portal_export_authorize(p_actor,p_org,e_actor,e_org);
 IF NOT public.portal_export_work_allowed(p_filters) THEN RAISE EXCEPTION 'Private selection unavailable' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM public.export_subscriptions WHERE id=p_id AND owner_id=p_actor AND portal_owner_org=p_org AND deleted_at IS NULL FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable subscription' USING ERRCODE='PES02'; END IF;
 intent=jsonb_build_array(p_id,p_version,p_name,p_filters,p_format,p_period);
 SELECT * INTO old FROM public.portal_subscription_edit WHERE owner_id=p_actor AND operation_id=p_key;
 IF FOUND THEN IF old.intent IS DISTINCT FROM intent OR old.org_id<>p_org THEN RAISE EXCEPTION 'Operation conflict' USING ERRCODE='PES01'; END IF; RETURN old.receipt; END IF;
 IF s.settings_version<>p_version THEN RAISE EXCEPTION 'Subscription changed' USING ERRCODE='PES01'; END IF;
 IF p_name IS NULL OR length(p_name) NOT BETWEEN 1 AND 100 OR btrim(p_name)<>p_name OR p_name ~ '[[:cntrl:]]'
  OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' OR octet_length(p_filters::text)>32768
    OR NOT public.portal_export_work_valid(p_filters)
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) k WHERE k NOT IN ('q','region','group','type','cert','surveyed','tier','tnved','kpved','oked','work','worksWith','headcountMin','headcountMax','certValidUntil','certAnyStatus','unifiedRegister','verifiedFrom','verifiedTo','updateStatus','productTier3','agarYear','agarStatus','adata','eondiris','sort'))
  THEN RAISE EXCEPTION 'Invalid settings' USING ERRCODE='22023'; END IF;
 was=s;
 -- Publication and editing take the same subscription lock. Old leases cannot publish changed selection/format.
 UPDATE public.export_subscription_attempt SET phase='abandoned' WHERE subscription_id=s.id AND phase IN ('allocated','uploaded');
 UPDATE public.export_subscriptions SET name=p_name,filters=p_filters,format=p_format,period=p_period,settings_version=settings_version+1,
 next_due_at=CASE WHEN s.paused THEN NULL WHEN s.period=p_period THEN s.next_due_at ELSE public.export_subscription_next_slot(s.created_at,p_period,clock_timestamp()) END
 WHERE id=s.id RETURNING * INTO s;
 receipt=public.export_subscription_json(s)||jsonb_build_object('version',s.settings_version,'groupAndType',s.group_and_type);
 INSERT INTO public.portal_subscription_edit(owner_id,org_id,subscription_id,operation_id,intent,receipt) VALUES(p_actor,p_org,p_id,p_key,intent,receipt);
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,ip,diff)
 VALUES(p_actor,p_org,'subscriptions.manage','export_subscription',p_id::text,'ok',p_ip,jsonb_build_object('change','edited','version',s.settings_version,
   'before',jsonb_build_object('format',was.format,'period',was.period),'after',jsonb_build_object('format',s.format,'period',s.period),
   'nameChanged',was.name IS DISTINCT FROM s.name,'filtersChanged',was.filters IS DISTINCT FROM s.filters));
 RETURN receipt;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.export_subscription_create(p_actor uuid,p_org uuid,p_key uuid,p_name text,p_filters jsonb,
  p_format export_format,p_period subscription_period,p_expected_actor uuid,p_expected_org uuid,p_group_and_type text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; operation_time timestamptz; changed boolean;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  PERFORM public.export_subscription_check_expected(p_actor,p_org,p_expected_actor,p_expected_org);
  IF NOT public.portal_export_work_allowed(p_filters) THEN RAISE EXCEPTION 'Private selection unavailable' USING ERRCODE='42501'; END IF;
  IF p_group_and_type IS NULL OR p_group_and_type NOT IN ('independent','same-product')
    OR p_key IS NULL OR p_format IS NULL OR p_period IS NULL OR NOT coalesce(
    length(p_name) BETWEEN 1 AND 120 AND btrim(p_name)=p_name AND p_name !~ '[[:cntrl:]]',false)
    OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' OR octet_length(p_filters::text)>32768
    OR NOT public.portal_export_work_valid(p_filters)
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) k WHERE k NOT IN ('q','region','group','type','cert',
      'surveyed','tier','tnved','kpved','oked','work','worksWith','headcountMin','headcountMax','certValidUntil',
      'certAnyStatus','unifiedRegister','verifiedFrom','verifiedTo','updateStatus','productTier3','agarYear','agarStatus','adata','eondiris','sort'))
    THEN RAISE EXCEPTION 'Invalid subscription settings' USING ERRCODE='22023'; END IF;
  operation_time=clock_timestamp();
  INSERT INTO public.export_subscriptions(owner_id,create_key,name,filters,group_and_type,format,period,created_at,next_due_at)
    VALUES(p_actor,p_key,p_name,p_filters,p_group_and_type,p_format,p_period,operation_time,
      public.export_subscription_next_slot(operation_time,p_period,operation_time))
    ON CONFLICT(owner_id,create_key) DO NOTHING RETURNING * INTO s;
  changed=FOUND;
  IF NOT changed THEN
    SELECT * INTO STRICT s FROM public.export_subscriptions WHERE owner_id=p_actor AND create_key=p_key;
    IF s.portal_owner_org IS DISTINCT FROM p_org OR s.original_settings IS DISTINCT FROM jsonb_build_array(p_name,p_filters,p_format,p_period,p_group_and_type) THEN
      RAISE EXCEPTION 'Subscription creation key already used' USING ERRCODE='PES01';
    END IF;
  END IF;
  RETURN jsonb_build_object('item',CASE WHEN s.deleted_at IS NULL THEN public.export_subscription_json(s) ELSE NULL END,
    'changed',changed);
END
$$;
