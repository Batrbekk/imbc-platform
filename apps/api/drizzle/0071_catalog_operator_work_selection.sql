-- OP-02 / OPR-14–18: store only selection codes. Rows are always evaluated with the live operator tenant.
CREATE FUNCTION public.portal_export_work_valid(f jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN NOT (f ? 'work') THEN true
       WHEN jsonb_typeof(f->'work') IS DISTINCT FROM 'array' THEN false
       ELSE jsonb_array_length(f->'work') BETWEEN 1 AND 3
         AND f->'work' <@ '["cooperation","visits","notes"]'::jsonb
         AND jsonb_array_length(f->'work') = (SELECT count(DISTINCT v) FROM jsonb_array_elements(f->'work') v) END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_export_work_valid(jsonb) FROM PUBLIC;
--> statement-breakpoint
-- Keep the EN/KK/RU UI, live download, history and generation checks on the same operator scope.
CREATE FUNCTION public.portal_export_work_allowed(f jsonb) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT NOT (coalesce(f,'{}'::jsonb) ? 'work') OR (
   public.export_subscription_allows('operator_notes.read','d_operator','owner')
   AND public.export_subscription_allows('operator_marks.write','d_operator','owner')
   AND public.export_subscription_allows('catalog.search','a_register','visible_profile'))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_export_work_allowed(jsonb) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_export_edit(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p_id uuid,p_key uuid,p_version integer,p_name text,p_filters jsonb,p_format export_format,p_period subscription_period)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; old public.portal_subscription_edit; intent jsonb; receipt jsonb;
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
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) k WHERE k NOT IN ('q','region','group','type','cert','surveyed','tier','tnved','kpved','oked','work','worksWith','headcountMin','headcountMax','certValidUntil','certAnyStatus','unifiedRegister','verifiedFrom','verifiedTo','updateStatus','sort'))
  THEN RAISE EXCEPTION 'Invalid settings' USING ERRCODE='22023'; END IF;
 -- Publication and editing take the same subscription lock. Old leases cannot publish changed selection/format.
 UPDATE public.export_subscription_attempt SET phase='abandoned' WHERE subscription_id=s.id AND phase IN ('allocated','uploaded');
 UPDATE public.export_subscriptions SET name=p_name,filters=p_filters,format=p_format,period=p_period,settings_version=settings_version+1,
 next_due_at=CASE WHEN s.paused THEN NULL WHEN s.period=p_period THEN s.next_due_at ELSE public.export_subscription_next_slot(s.created_at,p_period,clock_timestamp()) END
 WHERE id=s.id RETURNING * INTO s;
 receipt=public.export_subscription_json(s)||jsonb_build_object('version',s.settings_version,'groupAndType',s.group_and_type);
 INSERT INTO public.portal_subscription_edit(owner_id,org_id,subscription_id,operation_id,intent,receipt) VALUES(p_actor,p_org,p_id,p_key,intent,receipt);
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
 VALUES(p_actor,p_org,'subscriptions.manage','export_subscription',p_id::text,'ok',jsonb_build_object('change','edited','version',s.settings_version));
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
      'certAnyStatus','unifiedRegister','verifiedFrom','verifiedTo','updateStatus','sort'))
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_export_allocate(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p_key uuid,p_name text,p_format export_format,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE j public.portal_export_request; fresh boolean;
BEGIN
 PERFORM public.portal_export_authorize(p_actor,p_org,e_actor,e_org);
 IF NOT public.portal_export_work_allowed(p_filters) THEN RAISE EXCEPTION 'Private selection unavailable' USING ERRCODE='42501'; END IF;
 IF p_name IS NULL OR length(p_name) NOT BETWEEN 1 AND 100 OR btrim(p_name)<>p_name OR p_name ~ '[[:cntrl:]]'
  OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' OR octet_length(p_filters::text)>32768
    OR NOT public.portal_export_work_valid(p_filters) THEN RAISE EXCEPTION 'Invalid selection' USING ERRCODE='22023'; END IF;
 INSERT INTO public.portal_export_request(owner_id,org_id,operation_id,name,format,filters,policy_sha)
 VALUES(p_actor,p_org,p_key,p_name,p_format,p_filters,public.export_subscription_policy_sha(p_actor,p_org))
 ON CONFLICT(owner_id,operation_id) DO NOTHING RETURNING * INTO j; fresh=FOUND;
 IF NOT fresh THEN SELECT * INTO STRICT j FROM public.portal_export_request WHERE owner_id=p_actor AND operation_id=p_key;
 IF (j.org_id,j.name,j.format,j.filters) IS DISTINCT FROM (p_org,p_name,p_format,p_filters) THEN RAISE EXCEPTION 'Operation conflict' USING ERRCODE='PES01'; END IF; END IF;
 RETURN jsonb_build_object('claimed',fresh,'id',j.id,'storageKey',j.storage_key,'policySha',j.policy_sha);
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_export_filter_labels(f jsonb,lang text) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 WITH values_for_key AS (
 SELECT selected.key AS field, v.code, CASE selected.key WHEN 'region' THEN 'region' WHEN 'group' THEN 'commodity_group'
 WHEN 'type' THEN 'commodity_type' WHEN 'cert' THEN 'certificate_type' WHEN 'oked' THEN 'oked' END AS dictionary
 FROM jsonb_each(f) selected CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(selected.value)='array' THEN selected.value ELSE jsonb_build_array(selected.value) END) v(code)
 WHERE selected.key IN('region','group','type','cert','oked','updateStatus','agarStatus','work')
 ), fixed(field,code,kk,ru,en) AS (VALUES
 ('work','cooperation','Ынтымақтастық','Сотрудничество','Cooperation'),
 ('work','visits','Сапарлар','Визиты','Visits'),
 ('work','notes','Жазбалар','Заметки','Notes'),
 ('updateStatus','active','Өзекті','Актуален','Up to date'),
 ('updateStatus','outdated','Жаңартуды қажет етеді','Требует обновления','Needs update'),
 ('updateStatus','unresponsive','Жауап бермейді','Не отвечает','Unresponsive'),
 ('agarStatus','under_assessment','Техникалық бағалауда','На технической оценке','Under assessment'),
 ('agarStatus','recommendations_issued','Ұсынымдар берілді','Выданы рекомендации','Recommendations issued'),
 ('agarStatus','in_implementation','Іске асырылуда','В реализации','In implementation'),
 ('agarStatus','ceased','Тоқтатылды','Прекращено','Ceased')
 ), resolved AS (
 SELECT v.field,v.code,coalesce(dict.name,CASE lang WHEN 'en' THEN x.en WHEN 'ru' THEN x.ru ELSE x.kk END) label
 FROM values_for_key v LEFT JOIN fixed x ON x.field=v.field AND x.code=v.code
 LEFT JOIN LATERAL(SELECT n.name FROM public.dictionary d JOIN public.dictionary_entry e ON e.dictionary_id=d.id
 JOIN public.dictionary_entry_translation n ON n.dictionary_entry_id=e.id
 WHERE d.code=v.dictionary AND lower(e.code)=lower(v.code)
 ORDER BY (n.language::text=lang) DESC, CASE n.language WHEN 'kk' THEN 1 WHEN 'ru' THEN 2 ELSE 3 END LIMIT 1) dict ON v.dictionary IS NOT NULL)
 SELECT coalesce(jsonb_object_agg(field,labels),'{}'::jsonb)
 FROM (SELECT field,jsonb_object_agg(code,label) labels FROM resolved WHERE label IS NOT NULL GROUP BY field) g
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.portal_export_history(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE answer jsonb; now_at timestamptz:=clock_timestamp();
BEGIN PERFORM public.portal_export_authorize(p_actor,p_org,e_actor,e_org);
 WITH raw AS (
 SELECT r.id,'scheduled' AS source,r.selection->>'name' AS name,r.selection->>'format' AS format,r.selection->'filters' AS filters,r.ran_at AS created_at,
 CASE WHEN r.result='failure' THEN 'failed' ELSE 'ready' END AS state,r.row_count AS n,f.id AS file_id,f.expires_at,f.requires_focal,f.requires_tier3,f.file_object_id,f.file_version_id
 FROM public.subscription_run r JOIN public.export_subscriptions s ON s.id=r.export_subscription_id AND s.owner_id=p_actor AND s.create_key IS NOT NULL
 LEFT JOIN public.export_files f ON f.id=r.export_file_id AND f.owner_id=p_actor AND f.subscription_id=s.id
 WHERE public.portal_export_work_allowed(r.selection->'filters') AND r.generation_org=p_org AND r.ran_at>now_at-interval '2160 hours' AND r.selection IS NOT NULL
 UNION ALL
 SELECT j.id,'once',j.name,j.format::text,j.filters,coalesce(f.created_at,j.created_at),
 CASE WHEN j.state='processing' AND j.created_at<=now_at-interval '15 minutes' THEN 'failed' ELSE j.state END,f.row_count,f.id,f.expires_at,f.requires_focal,f.requires_tier3,f.file_object_id,f.file_version_id
 FROM public.portal_export_request j LEFT JOIN public.export_files f ON f.on_demand_id=j.id AND f.owner_id=p_actor
 WHERE public.portal_export_work_allowed(j.filters) AND j.owner_id=p_actor AND j.org_id=p_org AND coalesce(f.created_at,j.created_at)>now_at-interval '2160 hours'
 ), scoped AS (SELECT r.*, CASE WHEN state='ready' AND (o.id IS NULL OR expires_at<=now_at OR v.storage_verified_at IS NULL
 OR (requires_focal AND NOT public.export_subscription_allows('focal_point.read','b_manufacturer','visible_profile'))
 OR (requires_tier3 AND NOT public.export_subscription_allows('tier.read_products','a_register','visible_profile'))) THEN 'unavailable' ELSE state END effective_state
 FROM raw r LEFT JOIN public.file_object o ON o.id=r.file_object_id AND o.organization_id=p_org AND o.purpose='export' AND o.data_class='d_operator' AND o.purge_requested_at IS NULL
 LEFT JOIN public.file_version v ON v.id=r.file_version_id AND v.file_object_id=o.id),
 filtered AS (SELECT *,CASE coalesce(p->>'sort','date') WHEN 'date' THEN public.portal_export_stamp(created_at) WHEN 'format' THEN format WHEN 'status' THEN effective_state WHEN 'name' THEN name END sort_key FROM scoped
 WHERE (coalesce(p->>'q','')='' OR strpos(lower(name||' '||filters::text),lower(p->>'q'))>0 OR
 strpos(lower(public.portal_export_filter_labels(filters,coalesce(p->>'lang','kk'))::text),lower(p->>'q'))>0) AND (p->>'id' IS NULL OR id=(p->>'id')::uuid)
 AND (jsonb_array_length(coalesce(p->'format','[]'))=0 OR p->'format' ? format) AND (jsonb_array_length(coalesce(p->'state','[]'))=0 OR p->'state' ? effective_state)
 AND (p->>'from' IS NULL OR (created_at AT TIME ZONE 'Asia/Almaty')::date>=(p->>'from')::date) AND (p->>'to' IS NULL OR (created_at AT TIME ZONE 'Asia/Almaty')::date<=(p->>'to')::date)),
 page AS (SELECT jsonb_build_object('id',id,'source',source,'name',name,'format',format,'filters',filters,'createdAt',public.portal_export_stamp(created_at),'state',effective_state,'rowCount',n,
 'fileId',CASE WHEN effective_state='ready' THEN file_id END,'expiresAt',public.portal_export_stamp(expires_at),'filterLabels',public.portal_export_filter_labels(filters,coalesce(p->>'lang','kk'))) item FROM filtered
 ORDER BY CASE WHEN p->>'order'='asc' THEN sort_key END ASC,CASE WHEN coalesce(p->>'order','desc')='desc' THEN sort_key END DESC,
 CASE WHEN p->>'sort'='count' AND p->>'order'='asc' THEN n END ASC NULLS LAST,CASE WHEN p->>'sort'='count' AND p->>'order'='desc' THEN n END DESC NULLS LAST,id
 LIMIT least(100,greatest(1,coalesce((p->>'limit')::int,10))) OFFSET greatest(0,coalesce((p->>'offset')::int,0)))
 SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'unfilteredTotal',(SELECT count(*) FROM scoped),'asOf',public.portal_export_stamp(now_at),'items',coalesce((SELECT jsonb_agg(item) FROM page),'[]'::jsonb)) INTO answer;
 RETURN answer;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.export_subscription_delivery(p_actor uuid,p_org uuid,p_file uuid)
RETURNS TABLE(storage_key text,checksum text,byte_size bigint,media_type text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.export_subscription_assert_operator(p_actor,p_org);
 IF EXISTS(SELECT 1 FROM public.export_files f WHERE f.id=p_file AND f.owner_id=p_actor AND NOT public.portal_export_work_allowed(f.filters))
 THEN RAISE EXCEPTION 'Unavailable export' USING ERRCODE='PES02'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.export_files f WHERE f.id=p_file AND f.on_demand_id IS NOT NULL) THEN
 RETURN QUERY SELECT * FROM public.export_subscription_scheduled_delivery(p_actor,p_org,p_file); RETURN; END IF;
 RETURN QUERY SELECT v.storage_key,v.checksum,v.byte_size,v.detected_media_type FROM public.export_files f
 JOIN public.portal_export_request j ON j.id=f.on_demand_id AND j.org_id=p_org AND j.owner_id=p_actor AND j.state='ready'
 JOIN public.file_object o ON o.id=f.file_object_id AND o.organization_id=p_org AND o.purpose='export' AND o.data_class='d_operator' AND o.purge_requested_at IS NULL
 JOIN public.file_version v ON v.id=f.file_version_id AND v.file_object_id=o.id AND v.storage_key=j.storage_key::text
 WHERE f.id=p_file AND f.owner_id=p_actor AND f.expires_at>clock_timestamp() AND v.storage_verified_at IS NOT NULL
 AND f.format=j.format AND v.detected_media_type=CASE j.format WHEN 'csv' THEN 'text/csv' ELSE 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' END
 AND (NOT f.requires_focal OR public.export_subscription_allows('focal_point.read','b_manufacturer','visible_profile')) AND (NOT f.requires_tier3 OR public.export_subscription_allows('tier.read_products','a_register','visible_profile'))
 FOR SHARE OF j,f,v,o;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable export' USING ERRCODE='PES02'; END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.export_subscription_runs(p_actor uuid,p_org uuid,p_id uuid,p_after uuid,p_size int,
  p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE page jsonb; after_time timestamptz; operation_time timestamptz;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  PERFORM public.export_subscription_check_expected(p_actor,p_org,p_expected_actor,p_expected_org);
  IF NOT coalesce(p_size BETWEEN 1 AND 100,false) THEN RAISE EXCEPTION 'Invalid subscription page' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.export_subscriptions WHERE id=p_id AND owner_id=p_actor AND create_key IS NOT NULL)
    THEN RAISE EXCEPTION 'Subscription is not available' USING ERRCODE='PES02'; END IF;
  operation_time=clock_timestamp();
  IF p_after IS NOT NULL THEN
    SELECT ran_at INTO after_time FROM public.subscription_run WHERE export_subscription_id=p_id AND id=p_after;
    IF NOT FOUND THEN RAISE EXCEPTION 'Subscription is not available' USING ERRCODE='PES02'; END IF;
  END IF;
  WITH items AS (
    SELECT r.id,r.ran_at,jsonb_build_object('id',r.id,'outcome',r.result,'rowCount',r.row_count,'error',r.error,
      'ranAt',to_char(r.ran_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'scheduledFor',to_char(r.scheduled_for AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'file',CASE WHEN f.id IS NOT NULL THEN jsonb_build_object('id',f.id,
        'expiresAt',to_char(f.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) END) AS item
    FROM public.subscription_run r
    LEFT JOIN LATERAL (
      SELECT f.id,f.expires_at FROM public.export_files f
      JOIN public.file_version v ON v.id=f.file_version_id AND v.file_object_id=f.file_object_id
      JOIN public.file_object o ON o.id=v.file_object_id AND o.organization_id=p_org
        AND o.purpose='export' AND o.data_class='d_operator' AND o.purge_requested_at IS NULL
      WHERE r.result='success' AND f.id=r.export_file_id AND f.subscription_id=p_id AND f.owner_id=p_actor
        AND f.row_count=r.row_count AND f.expires_at>operation_time
        AND v.storage_verified_at IS NOT NULL AND v.checksum ~ '^[a-f0-9]{64}$'
        AND (NOT f.requires_focal OR public.export_subscription_allows('focal_point.read','b_manufacturer','visible_profile'))
        AND (NOT f.requires_tier3 OR public.export_subscription_allows('tier.read_products','a_register','visible_profile'))
        AND v.detected_media_type=CASE f.format WHEN 'csv' THEN 'text/csv'
          ELSE 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' END
    ) f ON true
    WHERE public.portal_export_work_allowed(r.selection->'filters') AND (NOT (coalesce(r.selection->'filters','{}') ? 'work') OR r.generation_org=p_org) AND r.export_subscription_id=p_id AND r.ran_at>operation_time-interval '2160 hours'
      AND (p_after IS NULL OR (r.ran_at,r.id)<(after_time,p_after))
    ORDER BY r.ran_at DESC,r.id DESC LIMIT p_size+1
  ), ordered AS (SELECT *,row_number() OVER(ORDER BY ran_at DESC,id DESC) AS n FROM items)
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(item ORDER BY ran_at DESC,id DESC) FILTER(WHERE n<=p_size),'[]'::jsonb),
    'next',CASE WHEN count(*)>p_size THEN (array_agg(id ORDER BY ran_at DESC,id DESC))[p_size] ELSE NULL END)
    INTO page FROM ordered;
  RETURN page;
END
$$;
