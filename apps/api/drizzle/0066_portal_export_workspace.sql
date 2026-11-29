CREATE TABLE "portal_export_request" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"name" text NOT NULL,
	"format" "export_format" NOT NULL,
	"filters" jsonb NOT NULL,
	"storage_key" uuid DEFAULT gen_random_uuid() NOT NULL,
	"state" text DEFAULT 'processing' NOT NULL,
	"policy_sha" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purged_at" timestamp with time zone,
	"purge_retry_at" timestamp with time zone,
	CONSTRAINT "portal_export_state_ck" CHECK ("portal_export_request"."state" in ('processing','ready','failed'))
);
--> statement-breakpoint
CREATE TABLE "portal_subscription_edit" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"owner_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"operation_id" uuid NOT NULL,
	"intent" jsonb NOT NULL,
	"receipt" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "export_files" DROP CONSTRAINT "export_files_bound_receipt_ck";--> statement-breakpoint
ALTER TABLE "export_files" ADD COLUMN "on_demand_id" uuid;--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD COLUMN "portal_owner_org" uuid;--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD COLUMN "settings_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD COLUMN "original_settings" jsonb;--> statement-breakpoint
ALTER TABLE "subscription_run" ADD COLUMN "selection" jsonb;--> statement-breakpoint
ALTER TABLE "subscription_run" ADD COLUMN "generation_org" uuid;--> statement-breakpoint
ALTER TABLE "portal_export_request" ADD CONSTRAINT "portal_export_request_owner_id_user_accounts_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_export_request" ADD CONSTRAINT "portal_export_request_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_subscription_edit" ADD CONSTRAINT "portal_subscription_edit_owner_id_user_accounts_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_subscription_edit" ADD CONSTRAINT "portal_subscription_edit_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_subscription_edit" ADD CONSTRAINT "portal_subscription_edit_subscription_id_export_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."export_subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_export_operation_uq" ON "portal_export_request" USING btree ("owner_id","operation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_export_key_uq" ON "portal_export_request" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "portal_export_owner_time_idx" ON "portal_export_request" USING btree ("owner_id","org_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_subscription_edit_owner_key_uq" ON "portal_subscription_edit" USING btree ("owner_id","operation_id");--> statement-breakpoint
ALTER TABLE "export_files" ADD CONSTRAINT "export_files_on_demand_id_portal_export_request_id_fk" FOREIGN KEY ("on_demand_id") REFERENCES "public"."portal_export_request"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD CONSTRAINT "export_subscriptions_portal_owner_org_organizations_id_fk" FOREIGN KEY ("portal_owner_org") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_run" ADD CONSTRAINT "subscription_run_generation_org_organizations_id_fk" FOREIGN KEY ("generation_org") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "export_file_on_demand_uq" ON "export_files" USING btree ("on_demand_id");--> statement-breakpoint
ALTER TABLE "export_files" ADD CONSTRAINT "export_files_bound_receipt_ck" CHECK (("export_files"."file_object_id" is null and "export_files"."file_version_id" is null)
      or ("export_files"."file_object_id" is not null and "export_files"."file_version_id" is not null
        and (("export_files"."subscription_id" is not null) <> ("export_files"."on_demand_id" is not null)) and "export_files"."result" = 'success'
        and "export_files"."row_count" is not null and "export_files"."row_count" >= 0 and "export_files"."error" is null
        and "export_files"."bucket" is null and "export_files"."object_key" is null
        and "export_files"."expires_at" = "export_files"."created_at" + interval '2160 hours'));
--> statement-breakpoint
-- OP-06, OPR-15–18: settings and download authority belong to a person in their original organization.
CREATE FUNCTION public.portal_export_stamp(t timestamptz) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT to_char(t AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_export_creation(s public.export_subscriptions) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_array(s.name,s.filters,s.format,s.period,s.group_and_type) $$;
--> statement-breakpoint
UPDATE public.export_subscriptions s SET original_settings=public.portal_export_creation(s),
 portal_owner_org=(SELECT a.organization_id FROM public.audit_entries a WHERE a.object_id=s.id::text AND a.user_id=s.owner_id
   AND a.object_type='export_subscription' AND a.action='subscriptions.manage' AND a.outcome='ok' AND a.diff->>'change'='created'
   ORDER BY a.at,a.id LIMIT 1) WHERE s.create_key IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION public.portal_export_origin() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.create_key IS NOT NULL THEN
  SELECT organization_id INTO NEW.portal_owner_org FROM public.user_accounts WHERE id=NEW.owner_id;
  NEW.original_settings=public.portal_export_creation(NEW);
 END IF; RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_export_origin BEFORE INSERT ON public.export_subscriptions FOR EACH ROW EXECUTE FUNCTION public.portal_export_origin();
--> statement-breakpoint
-- The original subscription was immutable before this migration. Capture history before permitting its first edit.
UPDATE public.subscription_run r SET selection=jsonb_build_object('name',s.name,'filters',coalesce(f.filters,s.filters),'format',coalesce(f.format,s.format),'groupAndType',s.group_and_type),
 generation_org=coalesce(o.organization_id,s.portal_owner_org)
 FROM public.export_subscriptions s LEFT JOIN public.export_files f ON f.subscription_id=s.id
 LEFT JOIN public.file_object o ON o.id=f.file_object_id
 WHERE r.export_subscription_id=s.id AND r.export_file_id=f.id;
--> statement-breakpoint
UPDATE public.subscription_run r SET selection=jsonb_build_object('name',s.name,'filters',s.filters,'format',s.format,'groupAndType',s.group_and_type),generation_org=s.portal_owner_org
 FROM public.export_subscriptions s WHERE r.export_subscription_id=s.id AND r.selection IS NULL;
--> statement-breakpoint
CREATE FUNCTION public.portal_export_capture_run() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 SELECT jsonb_build_object('name',s.name,'filters',s.filters,'format',s.format,'groupAndType',s.group_and_type),
 coalesce((SELECT o.organization_id FROM public.export_files f JOIN public.file_object o ON o.id=f.file_object_id WHERE f.id=NEW.export_file_id),s.portal_owner_org)
 INTO NEW.selection,NEW.generation_org FROM public.export_subscriptions s WHERE s.id=NEW.export_subscription_id;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_export_capture_run BEFORE INSERT ON public.subscription_run FOR EACH ROW EXECUTE FUNCTION public.portal_export_capture_run();
--> statement-breakpoint
CREATE FUNCTION public.portal_export_authorize(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN PERFORM public.export_subscription_assert_operator(p_actor,p_org); PERFORM public.export_subscription_check_expected(p_actor,p_org,e_actor,e_org); END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_export_edit(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p_id uuid,p_key uuid,p_version integer,p_name text,p_filters jsonb,p_format export_format,p_period subscription_period)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; old public.portal_subscription_edit; intent jsonb; receipt jsonb;
BEGIN
 PERFORM public.portal_export_authorize(p_actor,p_org,e_actor,e_org);
 SELECT * INTO s FROM public.export_subscriptions WHERE id=p_id AND owner_id=p_actor AND portal_owner_org=p_org AND deleted_at IS NULL FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unavailable subscription' USING ERRCODE='PES02'; END IF;
 intent=jsonb_build_array(p_id,p_version,p_name,p_filters,p_format,p_period);
 SELECT * INTO old FROM public.portal_subscription_edit WHERE owner_id=p_actor AND operation_id=p_key;
 IF FOUND THEN IF old.intent IS DISTINCT FROM intent OR old.org_id<>p_org THEN RAISE EXCEPTION 'Operation conflict' USING ERRCODE='PES01'; END IF; RETURN old.receipt; END IF;
 IF s.settings_version<>p_version THEN RAISE EXCEPTION 'Subscription changed' USING ERRCODE='PES01'; END IF;
 IF p_name IS NULL OR length(p_name) NOT BETWEEN 1 AND 100 OR btrim(p_name)<>p_name OR p_name ~ '[[:cntrl:]]'
  OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' OR octet_length(p_filters::text)>32768
  OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) k WHERE k NOT IN ('q','region','group','type','cert','surveyed','tier','tnved','kpved','oked','worksWith','headcountMin','headcountMax','certValidUntil','certAnyStatus','unifiedRegister','verifiedFrom','verifiedTo','updateStatus','sort'))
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
CREATE FUNCTION public.portal_export_allocate(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p_key uuid,p_name text,p_format export_format,p_filters jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE j public.portal_export_request; fresh boolean;
BEGIN
 PERFORM public.portal_export_authorize(p_actor,p_org,e_actor,e_org);
 IF p_name IS NULL OR length(p_name) NOT BETWEEN 1 AND 100 OR btrim(p_name)<>p_name OR p_name ~ '[[:cntrl:]]'
  OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' OR octet_length(p_filters::text)>32768 THEN RAISE EXCEPTION 'Invalid selection' USING ERRCODE='22023'; END IF;
 INSERT INTO public.portal_export_request(owner_id,org_id,operation_id,name,format,filters,policy_sha)
 VALUES(p_actor,p_org,p_key,p_name,p_format,p_filters,public.export_subscription_policy_sha(p_actor,p_org))
 ON CONFLICT(owner_id,operation_id) DO NOTHING RETURNING * INTO j; fresh=FOUND;
 IF NOT fresh THEN SELECT * INTO STRICT j FROM public.portal_export_request WHERE owner_id=p_actor AND operation_id=p_key;
 IF (j.org_id,j.name,j.format,j.filters) IS DISTINCT FROM (p_org,p_name,p_format,p_filters) THEN RAISE EXCEPTION 'Operation conflict' USING ERRCODE='PES01'; END IF; END IF;
 RETURN jsonb_build_object('claimed',fresh,'id',j.id,'storageKey',j.storage_key,'policySha',j.policy_sha);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_export_fail(p_actor uuid,p_org uuid,p_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN PERFORM public.export_subscription_assert_operator(p_actor,p_org);
 UPDATE public.portal_export_request SET state='failed' WHERE id=p_id AND owner_id=p_actor AND org_id=p_org AND state='processing'; END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_export_publish(p_actor uuid,p_org uuid,p_id uuid,p_bytes bigint,p_checksum text,p_rows integer,p_snapshot timestamptz,p_focal boolean,p_tier boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE j public.portal_export_request; f_id uuid; v_id uuid; receipt uuid; at timestamptz; media text;
BEGIN
 PERFORM public.export_subscription_assert_operator(p_actor,p_org);
 SELECT * INTO j FROM public.portal_export_request WHERE id=p_id AND owner_id=p_actor AND org_id=p_org FOR UPDATE;
 IF NOT FOUND OR j.state<>'processing' OR j.created_at<=clock_timestamp()-interval '15 minutes' OR j.policy_sha<>public.export_subscription_policy_sha(p_actor,p_org)
 OR p_focal IS DISTINCT FROM public.export_subscription_allows('focal_point.read','b_manufacturer','visible_profile') OR p_tier IS DISTINCT FROM public.export_subscription_allows('tier.read_products','a_register','visible_profile')
 THEN RAISE EXCEPTION 'Export context changed' USING ERRCODE='PES03'; END IF;
 IF p_bytes NOT BETWEEN 1 AND 26214400 OR p_checksum !~ '^[0-9a-f]{64}$' OR p_rows NOT BETWEEN 0 AND 5000 OR p_snapshot IS NULL THEN RAISE EXCEPTION 'Invalid proof'; END IF;
 at=clock_timestamp();media=CASE j.format WHEN 'csv' THEN 'text/csv' ELSE 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' END;
 INSERT INTO public.file_object(organization_id,purpose,data_class,created_at) VALUES(p_org,'export','d_operator',at) RETURNING id INTO f_id;
 INSERT INTO public.file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,detected_media_type,checksum,storage_verified_at,uploaded_at,storage_key)
 VALUES(f_id,1,'manufacturers-'||to_char(p_snapshot AT TIME ZONE 'Asia/Almaty','YYYY-MM-DD')||'.'||j.format::text,p_bytes,media,media,p_checksum,at,at,j.storage_key::text) RETURNING id INTO v_id;
 INSERT INTO public.export_files(owner_id,on_demand_id,format,filters,result,row_count,created_at,expires_at,file_object_id,file_version_id,contract_version,requires_focal,requires_tier3)
 VALUES(p_actor,j.id,j.format,j.filters,'success',p_rows,at,at+interval '2160 hours',f_id,v_id,'2',p_focal,p_tier) RETURNING id INTO receipt;
 UPDATE public.portal_export_request SET state='ready' WHERE id=j.id;
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff) VALUES(p_actor,p_org,'catalog.export','export_file',receipt::text,'ok',jsonb_build_object('rowCount',p_rows,'snapshotTime',p_snapshot,'source','once'));
 RETURN receipt;
END $$;
--> statement-breakpoint
-- Display-only labels for saved filter codes. Resolve after checking the owner, including retired dictionary entries.
CREATE FUNCTION public.portal_export_filter_labels(f jsonb,lang text) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 WITH values_for_key AS (
 SELECT selected.key AS field, v.code, CASE selected.key WHEN 'region' THEN 'region' WHEN 'group' THEN 'commodity_group'
 WHEN 'type' THEN 'commodity_type' WHEN 'cert' THEN 'certificate_type' WHEN 'oked' THEN 'oked' END AS dictionary
 FROM jsonb_each(f) selected CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(selected.value)='array' THEN selected.value ELSE jsonb_build_array(selected.value) END) v(code)
 WHERE selected.key IN('region','group','type','cert','oked','updateStatus','agarStatus')
 ), fixed(field,code,kk,ru,en) AS (VALUES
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
REVOKE ALL ON FUNCTION public.portal_export_filter_labels(jsonb,text) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.portal_export_workspace(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE answer jsonb;
BEGIN PERFORM public.portal_export_authorize(p_actor,p_org,e_actor,e_org);
 WITH owned AS (SELECT public.export_subscription_json(s)||jsonb_build_object('version',s.settings_version,'groupAndType',s.group_and_type) item
 FROM public.export_subscriptions s WHERE owner_id=p_actor AND portal_owner_org=p_org AND create_key IS NOT NULL AND deleted_at IS NULL),
 filtered AS (SELECT item,CASE p->>'sort' WHEN 'createdOn' THEN item->>'createdAt' WHEN 'period' THEN CASE item->>'period' WHEN 'daily' THEN '1' WHEN 'weekly' THEN '2' ELSE '3' END ELSE item->>(p->>'sort') END sort_key FROM owned
 WHERE (p->>'id' IS NULL OR item->>'id'=p->>'id') AND (coalesce(p->>'q','')='' OR strpos(lower((item->>'name')||' '||(item->'filters')::text),lower(p->>'q'))>0
 OR strpos(lower(public.portal_export_filter_labels(item->'filters',coalesce(p->>'lang','kk'))::text),lower(p->>'q'))>0)
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['format','state','period']) k WHERE jsonb_array_length(coalesce(p->k,'[]'))>0 AND NOT (p->k ? (item->>k)))),
 page AS (SELECT item FROM filtered ORDER BY CASE WHEN p->>'order'='asc' THEN sort_key END ASC,CASE WHEN p->>'order'<>'asc' THEN sort_key END DESC,item->>'id'
 LIMIT least(100,greatest(1,coalesce((p->>'limit')::int,10))) OFFSET greatest(0,coalesce((p->>'offset')::int,0)))
 SELECT jsonb_build_object('total',(SELECT count(*) FROM filtered),'unfilteredTotal',(SELECT count(*) FROM owned),'asOf',public.portal_export_stamp(clock_timestamp()),'items',coalesce((SELECT jsonb_agg(item||jsonb_build_object('filterLabels',public.portal_export_filter_labels(item->'filters',coalesce(p->>'lang','kk')))) FROM page),'[]'::jsonb)) INTO answer;
 RETURN answer;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_export_history(p_actor uuid,p_org uuid,e_actor uuid,e_org uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE answer jsonb; now_at timestamptz:=clock_timestamp();
BEGIN PERFORM public.portal_export_authorize(p_actor,p_org,e_actor,e_org);
 WITH raw AS (
 SELECT r.id,'scheduled' AS source,r.selection->>'name' AS name,r.selection->>'format' AS format,r.selection->'filters' AS filters,r.ran_at AS created_at,
 CASE WHEN r.result='failure' THEN 'failed' ELSE 'ready' END AS state,r.row_count AS n,f.id AS file_id,f.expires_at,f.requires_focal,f.requires_tier3,f.file_object_id,f.file_version_id
 FROM public.subscription_run r JOIN public.export_subscriptions s ON s.id=r.export_subscription_id AND s.owner_id=p_actor AND s.create_key IS NOT NULL
 LEFT JOIN public.export_files f ON f.id=r.export_file_id AND f.owner_id=p_actor AND f.subscription_id=s.id
 WHERE r.generation_org=p_org AND r.ran_at>now_at-interval '2160 hours' AND r.selection IS NOT NULL
 UNION ALL
 SELECT j.id,'once',j.name,j.format::text,j.filters,coalesce(f.created_at,j.created_at),
 CASE WHEN j.state='processing' AND j.created_at<=now_at-interval '15 minutes' THEN 'failed' ELSE j.state END,f.row_count,f.id,f.expires_at,f.requires_focal,f.requires_tier3,f.file_object_id,f.file_version_id
 FROM public.portal_export_request j LEFT JOIN public.export_files f ON f.on_demand_id=j.id AND f.owner_id=p_actor
 WHERE j.owner_id=p_actor AND j.org_id=p_org AND coalesce(f.created_at,j.created_at)>now_at-interval '2160 hours'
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
CREATE OR REPLACE FUNCTION public.export_subscription_create(p_actor uuid,p_org uuid,p_key uuid,p_name text,p_filters jsonb,
  p_format export_format,p_period subscription_period,p_expected_actor uuid,p_expected_org uuid,p_group_and_type text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; operation_time timestamptz; changed boolean;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  PERFORM public.export_subscription_check_expected(p_actor,p_org,p_expected_actor,p_expected_org);
  IF p_group_and_type IS NULL OR p_group_and_type NOT IN ('independent','same-product')
    OR p_key IS NULL OR p_format IS NULL OR p_period IS NULL OR NOT coalesce(
    length(p_name) BETWEEN 1 AND 120 AND btrim(p_name)=p_name AND p_name !~ '[[:cntrl:]]',false)
    OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' OR octet_length(p_filters::text)>32768
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) k WHERE k NOT IN ('q','region','group','type','cert',
      'surveyed','tier','tnved','kpved','oked','worksWith','headcountMin','headcountMax','certValidUntil',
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
ALTER FUNCTION public.export_subscription_delivery(uuid,uuid,uuid) RENAME TO export_subscription_scheduled_delivery;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_delivery(p_actor uuid,p_org uuid,p_file uuid)
RETURNS TABLE(storage_key text,checksum text,byte_size bigint,media_type text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.export_subscription_assert_operator(p_actor,p_org);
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
ALTER FUNCTION public.export_subscription_expired_candidates(integer) RENAME TO export_subscription_scheduled_expired_candidates;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_expired_candidates(p_size integer) RETURNS SETOF uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT id FROM (SELECT id FROM public.export_files f WHERE f.on_demand_id IS NOT NULL AND f.file_version_id IS NOT NULL AND f.expires_at<=clock_timestamp() AND (f.purge_retry_at IS NULL OR f.purge_retry_at<=clock_timestamp())
 UNION ALL SELECT * FROM public.export_subscription_scheduled_expired_candidates(p_size)) ids ORDER BY id LIMIT least(100,greatest(1,p_size)) $$;
--> statement-breakpoint
ALTER FUNCTION public.export_subscription_expired_remove_claim(uuid) RENAME TO export_subscription_scheduled_expired_remove;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_expired_remove_claim(p_file uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE f public.export_files; sk text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.export_files WHERE id=p_file AND on_demand_id IS NOT NULL) THEN RETURN public.export_subscription_scheduled_expired_remove(p_file); END IF;
 SELECT * INTO f FROM public.export_files WHERE id=p_file AND expires_at<=clock_timestamp() AND file_version_id IS NOT NULL AND (purge_retry_at IS NULL OR purge_retry_at<=clock_timestamp()) FOR UPDATE SKIP LOCKED;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT v.storage_key INTO STRICT sk FROM public.portal_export_request j JOIN public.file_object o ON o.id=f.file_object_id AND o.organization_id=j.org_id AND o.purpose='export' AND o.data_class='d_operator'
 JOIN public.file_version v ON v.file_object_id=o.id AND v.id=f.file_version_id AND v.storage_key=j.storage_key::text WHERE j.id=f.on_demand_id AND j.owner_id=f.owner_id AND j.state='ready' FOR UPDATE OF o,v,j;
 UPDATE public.export_files SET file_object_id=NULL,file_version_id=NULL,purge_retry_at=NULL WHERE id=f.id;
 IF public.file_has_references(f.file_object_id) OR EXISTS(SELECT 1 FROM public.file_version WHERE file_object_id=f.file_object_id AND id<>f.file_version_id) THEN RAISE EXCEPTION 'Export has additional references'; END IF;
 DELETE FROM public.file_version WHERE id=f.file_version_id;DELETE FROM public.file_object WHERE id=f.file_object_id;
 UPDATE public.portal_export_request SET purged_at=clock_timestamp() WHERE id=f.on_demand_id; RETURN sk;
END $$;
--> statement-breakpoint
ALTER FUNCTION public.export_subscription_abandoned_candidates(integer) RENAME TO export_subscription_scheduled_abandoned_candidates;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_abandoned_candidates(p_size integer) RETURNS SETOF uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT id FROM (SELECT id FROM public.portal_export_request WHERE state<>'ready' AND purged_at IS NULL AND created_at<=clock_timestamp()-interval '20 minutes' AND (purge_retry_at IS NULL OR purge_retry_at<=clock_timestamp())
 UNION ALL SELECT * FROM public.export_subscription_scheduled_abandoned_candidates(p_size)) ids ORDER BY id LIMIT least(100,greatest(1,p_size)) $$;
--> statement-breakpoint
ALTER FUNCTION public.export_subscription_abandoned_remove_claim(uuid) RENAME TO export_subscription_scheduled_abandoned_remove;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_abandoned_remove_claim(p_id uuid) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE result text;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.portal_export_request WHERE id=p_id) THEN RETURN public.export_subscription_scheduled_abandoned_remove(p_id); END IF;
 UPDATE public.portal_export_request j SET state='failed',purged_at=clock_timestamp() WHERE id=p_id AND state<>'ready' AND purged_at IS NULL AND created_at<=clock_timestamp()-interval '20 minutes' AND (purge_retry_at IS NULL OR purge_retry_at<=clock_timestamp()) AND NOT EXISTS(SELECT 1 FROM public.export_files f WHERE f.on_demand_id=j.id) RETURNING storage_key::text INTO result;
 RETURN result;
END $$;
--> statement-breakpoint
ALTER FUNCTION public.export_subscription_purge_defer(uuid,boolean) RENAME TO export_subscription_scheduled_purge_defer;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_purge_defer(p_id uuid,p_abandoned boolean) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF p_abandoned AND EXISTS(SELECT 1 FROM public.portal_export_request WHERE id=p_id) THEN UPDATE public.portal_export_request SET purge_retry_at=clock_timestamp()+interval '5 minutes' WHERE id=p_id AND state<>'ready' AND purged_at IS NULL;
 ELSE PERFORM public.export_subscription_scheduled_purge_defer(p_id,p_abandoned); END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_export_authorize(uuid,uuid,uuid,uuid),public.portal_export_edit(uuid,uuid,uuid,uuid,uuid,uuid,integer,text,jsonb,export_format,subscription_period),
 public.portal_export_allocate(uuid,uuid,uuid,uuid,uuid,text,export_format,jsonb),public.portal_export_fail(uuid,uuid,uuid),public.portal_export_publish(uuid,uuid,uuid,bigint,text,integer,timestamptz,boolean,boolean),public.portal_export_workspace(uuid,uuid,uuid,uuid,jsonb),public.portal_export_history(uuid,uuid,uuid,uuid,jsonb),
 public.export_subscription_delivery(uuid,uuid,uuid),public.export_subscription_expired_candidates(integer),public.export_subscription_expired_remove_claim(uuid),public.export_subscription_abandoned_candidates(integer),public.export_subscription_abandoned_remove_claim(uuid),public.export_subscription_purge_defer(uuid,boolean) FROM PUBLIC;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.export_subscription_claim_v2(p_owner uuid,p_org uuid,p_subscription uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; a public.export_subscription_attempt; started timestamptz; authority text;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_owner,p_org);
  SELECT * INTO s FROM public.export_subscriptions WHERE id=p_subscription AND owner_id=p_owner
    AND portal_owner_org=p_org AND create_key IS NOT NULL AND NOT paused AND deleted_at IS NULL FOR NO KEY UPDATE;
  started=clock_timestamp();
  IF NOT FOUND OR s.next_due_at>started THEN RETURN NULL; END IF;
  authority=public.export_subscription_policy_sha(p_owner,p_org);
  SELECT * INTO a FROM public.export_subscription_attempt WHERE subscription_id=s.id AND scheduled_for=s.next_due_at
    AND phase IN ('allocated','uploaded') FOR UPDATE;
  IF FOUND AND a.lease_until>clock_timestamp() AND a.generation_owner_id=p_owner
    AND a.generation_organization_id=p_org AND a.policy_sha=authority THEN
    IF a.phase='allocated' THEN RETURN NULL; END IF;
  ELSE
    IF a.id IS NOT NULL THEN UPDATE public.export_subscription_attempt SET phase='abandoned' WHERE id=a.id; END IF;
    started=clock_timestamp();
    INSERT INTO public.export_subscription_attempt(subscription_id,generation_owner_id,generation_organization_id,policy_sha,
      scheduled_for,phase,lease_until,created_at)
    VALUES(s.id,p_owner,p_org,authority,s.next_due_at,'allocated',started+interval '15 minutes',started) RETURNING * INTO a;
  END IF;
  RETURN jsonb_build_object('attemptId',a.id,'phase',a.phase,'format',s.format,'filters',s.filters,'groupAndType',s.group_and_type,'authoritySha',a.policy_sha);
END
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.export_subscription_due_v2(p_size int,p_accepts_same_product boolean)
RETURNS TABLE(subscription_id uuid,owner_id uuid,organization_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT s.id,a.id,a.organization_id FROM public.export_subscriptions s
  JOIN public.user_accounts a ON a.id=s.owner_id AND a.role='operator' AND a.state='active'
  JOIN public.organizations o ON o.id=a.organization_id AND o.type='operator'
  WHERE s.portal_owner_org=a.organization_id AND (p_accepts_same_product OR s.group_and_type='independent') AND s.create_key IS NOT NULL AND NOT s.paused AND s.deleted_at IS NULL AND s.next_due_at<=clock_timestamp()
    AND public.export_subscription_allows('subscriptions.manage','d_operator','owner')
    AND public.export_subscription_allows('catalog.search','a_register','visible_profile')
    AND public.export_subscription_allows('catalog.export','a_register','visible_profile')
    AND NOT EXISTS(SELECT 1 FROM public.export_subscription_attempt a WHERE a.subscription_id=s.id
      AND a.scheduled_for=s.next_due_at AND a.phase='allocated' AND a.lease_until>clock_timestamp())
  ORDER BY s.next_due_at,s.id LIMIT least(100,greatest(1,p_size))
$$;
