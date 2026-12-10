-- QA-15: show each committed streamed export once using its audit event. Bytes remain transient; only the owner sees the receipt.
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
 UNION ALL
 SELECT a.id,'once',
   CASE coalesce(p->>'lang','kk') WHEN 'ru' THEN 'Выгрузка каталога' WHEN 'en' THEN 'Catalogue export' ELSE 'Каталогтан жүктеу' END,
   a.diff->>'format',(a.diff->'filters')-ARRAY['page','pageSize','dir']::text[],a.at,
   'delivered',(a.diff->>'rowCount')::integer,NULL::uuid,NULL::timestamptz,false,false,NULL::uuid,NULL::uuid
 FROM public.audit_entries a
 WHERE a.user_id=p_actor AND a.organization_id=p_org AND a.action='catalog.export' AND a.object_type='catalog' AND a.outcome='ok'
   AND a.at>now_at-interval '2160 hours' AND a.diff->>'selectionBasis'='visible_verified_products'
   AND a.diff->>'format' IN ('csv','xlsx') AND jsonb_typeof(a.diff->'filters')='object'
   AND (a.diff->>'rowCount') ~ '^[0-9]{1,9}$' AND public.portal_export_work_allowed(a.diff->'filters')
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
