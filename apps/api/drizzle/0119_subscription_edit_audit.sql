-- P1-08 (AUD-01, AUD-03, OPR-14): правка подписки Оператора пишет в журнал IP запроса и применимые значения до и после
-- (формат, период; изменились ли название и отбор — без самих значений), как создание, пауза, возобновление и удаление.
-- Допустимые ключи отбора — как в 0117 (P1-07: Tier 3, AGAR, Adata).
-- Expand only (NFR-06): новая перегрузка с p_ip; прежняя сигнатура остаётся для предыдущей версии приложения и вызывает её.
CREATE FUNCTION public.portal_export_edit(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p_id uuid,p_key uuid,p_version integer,p_name text,p_filters jsonb,p_format export_format,p_period subscription_period,p_ip inet)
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
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) k WHERE k NOT IN ('q','region','group','type','cert','surveyed','tier','tnved','kpved','oked','work','worksWith','headcountMin','headcountMax','certValidUntil','certAnyStatus','unifiedRegister','verifiedFrom','verifiedTo','updateStatus','productTier3','agarYear','agarStatus','adata','sort'))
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
-- The previous application version keeps calling the 0071 signature: the same operation, without a request address.
CREATE OR REPLACE FUNCTION public.portal_export_edit(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p_id uuid,p_key uuid,p_version integer,p_name text,p_filters jsonb,p_format export_format,p_period subscription_period)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT public.portal_export_edit(p_actor,p_org,e_actor,e_org,p_id,p_key,p_version,p_name,p_filters,p_format,p_period,NULL::inet)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_export_edit(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,export_format,subscription_period,inet) FROM PUBLIC;
