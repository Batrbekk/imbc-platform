-- OPR-15–18: preserve the expand tables and never activate unreviewed legacy rows.
CREATE TABLE "subscription_run" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"export_subscription_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" "run_result" NOT NULL,
	"row_count" integer,
	"export_file_id" uuid,
	"error" text,
	CONSTRAINT "subscription_run_terminal_ck" CHECK (
    case when "subscription_run"."result" = 'success' then "subscription_run"."row_count" is not null
      and "subscription_run"."row_count" >= 0 and "subscription_run"."export_file_id" is not null and "subscription_run"."error" is null
    else "subscription_run"."row_count" is null and "subscription_run"."export_file_id" is null
      and coalesce("subscription_run"."error" in ('catalog_unavailable', 'render_failed', 'storage_unavailable'), false) end),
	CONSTRAINT "subscription_run_after_slot_ck" CHECK ("subscription_run"."ran_at" >= "subscription_run"."scheduled_for")
);
--> statement-breakpoint
ALTER TABLE "export_files" ADD COLUMN "file_object_id" uuid;--> statement-breakpoint
ALTER TABLE "export_files" ADD COLUMN "file_version_id" uuid;--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD COLUMN "create_key" uuid;--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD COLUMN "next_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription_run" ADD CONSTRAINT "subscription_run_export_subscription_id_export_subscriptions_id_fk" FOREIGN KEY ("export_subscription_id") REFERENCES "public"."export_subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "export_files_id_subscription_uq" ON "export_files" USING btree ("id","subscription_id");--> statement-breakpoint
ALTER TABLE "subscription_run" ADD CONSTRAINT "subscription_run_file_subscription_fk" FOREIGN KEY ("export_file_id","export_subscription_id") REFERENCES "public"."export_files"("id","subscription_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_run_slot_uq" ON "subscription_run" USING btree ("export_subscription_id","scheduled_for");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_run_file_uq" ON "subscription_run" USING btree ("export_file_id");--> statement-breakpoint
CREATE INDEX "subscription_run_history_idx" ON "subscription_run" USING btree ("export_subscription_id","ran_at","id");--> statement-breakpoint
ALTER TABLE "export_files" ADD CONSTRAINT "export_files_bound_version_fk" FOREIGN KEY ("file_version_id","file_object_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "export_files_bound_object_uq" ON "export_files" USING btree ("file_object_id");--> statement-breakpoint
CREATE UNIQUE INDEX "export_subscriptions_owner_idempotency_uq" ON "export_subscriptions" USING btree ("owner_id","create_key");--> statement-breakpoint
CREATE INDEX "export_subscriptions_due_idx" ON "export_subscriptions" USING btree ("next_due_at","id") WHERE "export_subscriptions"."create_key" is not null and not "export_subscriptions"."paused" and "export_subscriptions"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "export_files" ADD CONSTRAINT "export_files_bound_receipt_ck" CHECK (("export_files"."file_object_id" is null and "export_files"."file_version_id" is null)
      or ("export_files"."file_object_id" is not null and "export_files"."file_version_id" is not null
        and "export_files"."subscription_id" is not null and "export_files"."result" = 'success'
        and "export_files"."row_count" is not null and "export_files"."row_count" >= 0 and "export_files"."error" is null
        and "export_files"."bucket" is null and "export_files"."object_key" is null
        and "export_files"."expires_at" = "export_files"."created_at" + interval '2160 hours'));--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD CONSTRAINT "export_subscriptions_managed_state_ck" CHECK ("export_subscriptions"."create_key" is null or
    case when "export_subscriptions"."deleted_at" is not null or "export_subscriptions"."paused" then
      "export_subscriptions"."paused" and coalesce("export_subscriptions"."paused_reason" in ('user', 'inactive_account'), false)
      and "export_subscriptions"."next_due_at" is null
    else "export_subscriptions"."paused_reason" is null and "export_subscriptions"."next_due_at" is not null end);
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_assert_operator(p_actor uuid,p_org uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Subscription operations require read committed' USING ERRCODE='25001';
  END IF;
  PERFORM 1 FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
    WHERE a.id=p_actor AND a.organization_id=p_org AND a.role='operator'
      AND a.state='active' AND o.type='operator' FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subscription access denied' USING ERRCODE='42501'; END IF;
  LOCK TABLE public.policy_rule IN SHARE MODE;
  IF EXISTS (
    SELECT 1 FROM (VALUES ('subscriptions.manage','d_operator','owner'),
      ('catalog.search','a_register','visible_profile'),('catalog.export','a_register','visible_profile')) needed(action,class,condition)
    WHERE NOT EXISTS(SELECT 1 FROM public.policy_rule p WHERE p.role='operator' AND p.data_class::text=needed.class
      AND p.action=needed.action AND p.condition=needed.condition AND p.effect='allow')
    OR EXISTS(SELECT 1 FROM public.policy_rule p WHERE p.role='operator' AND p.data_class::text=needed.class
      AND p.action=needed.action AND (p.effect='deny' OR p.condition<>needed.condition))
  ) THEN RAISE EXCEPTION 'Subscription access denied' USING ERRCODE='42501'; END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_check_expected(p_actor uuid,p_org uuid,p_expected_actor uuid,p_expected_org uuid)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF p_expected_actor IS NULL OR p_expected_org IS NULL THEN
    RAISE EXCEPTION 'Missing subscription account context' USING ERRCODE='22023';
  END IF;
  IF p_actor IS DISTINCT FROM p_expected_actor OR p_org IS DISTINCT FROM p_expected_org THEN
    RAISE EXCEPTION 'Subscription account context changed' USING ERRCODE='PES03';
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_next_slot(p_anchor timestamptz,p_period subscription_period,p_after timestamptz)
RETURNS timestamptz LANGUAGE plpgsql STABLE STRICT SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a timestamp:=p_anchor AT TIME ZONE 'Asia/Almaty'; b timestamp:=p_after AT TIME ZONE 'Asia/Almaty';
  i integer; step integer; next_slot timestamptz;
BEGIN
  IF p_period='monthly' THEN
    -- Calculate every month from the original date so February never moves March's slot.
    i=greatest(1,(extract(year FROM b)::int-extract(year FROM a)::int)*12+extract(month FROM b)::int-extract(month FROM a)::int);
    next_slot=(a+make_interval(months=>i)) AT TIME ZONE 'Asia/Almaty';
    IF next_slot<=p_after THEN next_slot=(a+make_interval(months=>i+1)) AT TIME ZONE 'Asia/Almaty'; END IF;
  ELSE
    step=CASE WHEN p_period='weekly' THEN 7 ELSE 1 END;
    i=greatest(1,(b::date-a::date)/step);
    next_slot=(a+make_interval(days=>i*step)) AT TIME ZONE 'Asia/Almaty';
    IF next_slot<=p_after THEN next_slot=(a+make_interval(days=>(i+1)*step)) AT TIME ZONE 'Asia/Almaty'; END IF;
  END IF;
  RETURN next_slot;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_json(s public.export_subscriptions) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object('id',s.id,'name',s.name,'filters',s.filters,'format',s.format,'period',s.period,
    'state',CASE WHEN s.deleted_at IS NOT NULL THEN 'deleted' WHEN s.paused THEN 'paused' ELSE 'active' END,
    'pauseReason',CASE WHEN s.deleted_at IS NULL THEN s.paused_reason END,
    'createdAt',to_char(s.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'nextRunAt',to_char(s.next_due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_create(p_actor uuid,p_org uuid,p_key uuid,p_name text,p_filters jsonb,
  p_format export_format,p_period subscription_period,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; operation_time timestamptz; changed boolean;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  PERFORM public.export_subscription_check_expected(p_actor,p_org,p_expected_actor,p_expected_org);
  IF p_key IS NULL OR p_format IS NULL OR p_period IS NULL OR NOT coalesce(
    length(p_name) BETWEEN 1 AND 120 AND btrim(p_name)=p_name AND p_name !~ '[[:cntrl:]]',false)
    OR jsonb_typeof(p_filters) IS DISTINCT FROM 'object' OR octet_length(p_filters::text)>32768
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_filters) k WHERE k NOT IN ('q','region','group','type','cert',
      'surveyed','tier','tnved','kpved','oked','worksWith','headcountMin','headcountMax','certValidUntil',
      'certAnyStatus','unifiedRegister','verifiedFrom','verifiedTo','updateStatus','sort'))
    THEN RAISE EXCEPTION 'Invalid subscription settings' USING ERRCODE='22023'; END IF;
  operation_time=clock_timestamp();
  INSERT INTO public.export_subscriptions(owner_id,create_key,name,filters,format,period,created_at,next_due_at)
    VALUES(p_actor,p_key,p_name,p_filters,p_format,p_period,operation_time,
      public.export_subscription_next_slot(operation_time,p_period,operation_time))
    ON CONFLICT(owner_id,create_key) DO NOTHING RETURNING * INTO s;
  changed=FOUND;
  IF NOT changed THEN
    SELECT * INTO STRICT s FROM public.export_subscriptions WHERE owner_id=p_actor AND create_key=p_key;
    IF (s.name,s.filters,s.format,s.period) IS DISTINCT FROM (p_name,p_filters,p_format,p_period) THEN
      RAISE EXCEPTION 'Subscription creation key already used' USING ERRCODE='PES01';
    END IF;
  END IF;
  RETURN jsonb_build_object('item',CASE WHEN s.deleted_at IS NULL THEN public.export_subscription_json(s) ELSE NULL END,
    'changed',changed);
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_change(p_actor uuid,p_org uuid,p_id uuid,p_state text,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; changed boolean:=false; operation_time timestamptz;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  PERFORM public.export_subscription_check_expected(p_actor,p_org,p_expected_actor,p_expected_org);
  IF p_state IS NULL OR p_state NOT IN ('active','paused','deleted') THEN
    RAISE EXCEPTION 'Invalid subscription state' USING ERRCODE='22023';
  END IF;
  SELECT * INTO s FROM public.export_subscriptions
    WHERE id=p_id AND owner_id=p_actor AND create_key IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR (s.deleted_at IS NOT NULL AND p_state<>'deleted') THEN
    RAISE EXCEPTION 'Subscription is not available' USING ERRCODE='PES02';
  END IF;
  operation_time=clock_timestamp();
  IF p_state='deleted' AND s.deleted_at IS NULL THEN
    UPDATE public.export_subscriptions SET deleted_at=operation_time,paused=true,paused_reason='user',next_due_at=NULL
      WHERE id=s.id RETURNING * INTO s;
    changed=true;
  ELSIF p_state='paused' AND NOT s.paused THEN
    UPDATE public.export_subscriptions SET paused=true,paused_reason='user',next_due_at=NULL
      WHERE id=s.id RETURNING * INTO s;
    changed=true;
  ELSIF p_state='active' AND s.paused THEN
    UPDATE public.export_subscriptions SET paused=false,paused_reason=NULL,
      next_due_at=public.export_subscription_next_slot(s.created_at,s.period,operation_time)
      WHERE id=s.id RETURNING * INTO s;
    changed=true;
  END IF;
  RETURN jsonb_build_object('item',CASE WHEN s.deleted_at IS NULL THEN public.export_subscription_json(s) ELSE NULL END,
    'changed',changed);
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_list(p_actor uuid,p_org uuid,p_after uuid,p_size int,p_archive boolean,
  p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE page jsonb; operation_time timestamptz;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  PERFORM public.export_subscription_check_expected(p_actor,p_org,p_expected_actor,p_expected_org);
  operation_time=clock_timestamp();
  IF p_archive IS NULL OR NOT coalesce(p_size BETWEEN 1 AND 100,false) THEN RAISE EXCEPTION 'Invalid subscription page' USING ERRCODE='22023'; END IF;
  IF p_after IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.export_subscriptions
    WHERE owner_id=p_actor AND create_key IS NOT NULL AND id=p_after)
  THEN RAISE EXCEPTION 'Subscription is not available' USING ERRCODE='PES02'; END IF;
  WITH items AS (
    SELECT id,public.export_subscription_json(s) AS item FROM public.export_subscriptions s
    WHERE s.owner_id=p_actor AND s.create_key IS NOT NULL AND (p_after IS NULL OR s.id<p_after)
      AND (NOT p_archive AND s.deleted_at IS NULL OR p_archive AND s.deleted_at IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.subscription_run r WHERE r.export_subscription_id=s.id
          AND r.ran_at>operation_time-interval '2160 hours'
      ))
    ORDER BY s.id DESC LIMIT p_size+1
  ), ordered AS (SELECT *,row_number() OVER(ORDER BY id DESC) AS n FROM items)
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(item ORDER BY id DESC) FILTER(WHERE n<=p_size),'[]'::jsonb),
    'next',CASE WHEN count(*)>p_size THEN (array_agg(id ORDER BY id DESC))[p_size] ELSE NULL END)
    INTO page FROM ordered;
  RETURN page;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_runs(p_actor uuid,p_org uuid,p_id uuid,p_after uuid,p_size int,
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
        AND v.detected_media_type=CASE f.format WHEN 'csv' THEN 'text/csv'
          ELSE 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' END
    ) f ON true
    WHERE r.export_subscription_id=p_id AND r.ran_at>operation_time-interval '2160 hours'
      AND (p_after IS NULL OR (r.ran_at,r.id)<(after_time,p_after))
    ORDER BY r.ran_at DESC,r.id DESC LIMIT p_size+1
  ), ordered AS (SELECT *,row_number() OVER(ORDER BY ran_at DESC,id DESC) AS n FROM items)
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(item ORDER BY ran_at DESC,id DESC) FILTER(WHERE n<=p_size),'[]'::jsonb),
    'next',CASE WHEN count(*)>p_size THEN (array_agg(id ORDER BY ran_at DESC,id DESC))[p_size] ELSE NULL END)
    INTO page FROM ordered;
  RETURN page;
END
$$;
--> statement-breakpoint
-- Only the owner of a canonical successful run can resolve private storage metadata. No legacy/raw key is accepted.
CREATE FUNCTION public.export_subscription_delivery(p_actor uuid,p_org uuid,p_file uuid)
RETURNS TABLE(storage_key text,checksum text,byte_size bigint,media_type text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  RETURN QUERY SELECT v.storage_key,v.checksum,v.byte_size,v.detected_media_type
    FROM public.export_files f
    JOIN public.subscription_run r ON r.export_file_id=f.id AND r.export_subscription_id=f.subscription_id
      AND r.result='success' AND r.row_count=f.row_count
    JOIN public.export_subscriptions s ON s.id=r.export_subscription_id AND s.owner_id=p_actor
      AND s.create_key IS NOT NULL
    JOIN public.file_version v ON v.id=f.file_version_id AND v.file_object_id=f.file_object_id
    JOIN public.file_object o ON o.id=v.file_object_id AND o.organization_id=p_org
      AND o.purpose='export' AND o.data_class='d_operator' AND o.purge_requested_at IS NULL
    WHERE f.id=p_file AND f.owner_id=p_actor AND f.expires_at>clock_timestamp()
      AND v.storage_verified_at IS NOT NULL AND v.checksum ~ '^[a-f0-9]{64}$'
      AND v.detected_media_type=CASE f.format WHEN 'csv' THEN 'text/csv'
        ELSE 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' END
    FOR SHARE OF f,v,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subscription file is not available' USING ERRCODE='PES02'; END IF;
END
$$;
--> statement-breakpoint
-- Internal schedule support only. No route or cron creates failures or claims success without a real attempt.
CREATE FUNCTION public.export_subscription_record_failure(p_actor uuid,p_org uuid,p_id uuid,p_slot timestamptz,p_error text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; run_id uuid; operation_time timestamptz; recorded boolean:=false;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  IF p_slot IS NULL OR NOT coalesce(p_error IN ('catalog_unavailable','render_failed','storage_unavailable'),false)
    THEN RAISE EXCEPTION 'Invalid subscription run' USING ERRCODE='22023'; END IF;
  SELECT * INTO s FROM public.export_subscriptions
    WHERE id=p_id AND owner_id=p_actor AND create_key IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subscription is not available' USING ERRCODE='PES02'; END IF;
  SELECT id INTO run_id FROM public.subscription_run WHERE export_subscription_id=p_id AND scheduled_for=p_slot;
  operation_time=clock_timestamp();
  IF run_id IS NULL AND s.deleted_at IS NULL AND NOT s.paused AND s.next_due_at=p_slot AND p_slot<=operation_time THEN
    INSERT INTO public.subscription_run(export_subscription_id,scheduled_for,ran_at,result,error)
      VALUES(s.id,p_slot,operation_time,'failure',p_error) RETURNING id INTO run_id;
    UPDATE public.export_subscriptions
      SET next_due_at=public.export_subscription_next_slot(s.created_at,s.period,operation_time) WHERE id=s.id;
    INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
      VALUES(p_actor,p_org,'subscriptions.manage','subscription_run',run_id,'failed',jsonb_build_object('reason',p_error));
    recorded=true;
  END IF;
  RETURN jsonb_build_object('id',run_id,'recorded',recorded);
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_pause_on_inactive() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  WITH paused AS (
    UPDATE public.export_subscriptions SET paused=true,paused_reason='inactive_account',next_due_at=NULL
    WHERE owner_id=NEW.id AND NOT paused AND deleted_at IS NULL RETURNING id
  ) INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
    SELECT NEW.id,NEW.organization_id,'subscriptions.manage','export_subscription',id,'ok',
      jsonb_build_object('state','paused','reason','inactive_account') FROM paused;
  RETURN NEW;
END
$$;
CREATE TRIGGER export_subscription_pause_on_inactive AFTER UPDATE OF state ON public.user_accounts
FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state='inactive')
EXECUTE FUNCTION public.export_subscription_pause_on_inactive();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.export_subscription_assert_operator(uuid,uuid),
  public.export_subscription_check_expected(uuid,uuid,uuid,uuid),
  public.export_subscription_next_slot(timestamptz,subscription_period,timestamptz),
  public.export_subscription_json(public.export_subscriptions),
  public.export_subscription_create(uuid,uuid,uuid,text,jsonb,export_format,subscription_period,uuid,uuid),
  public.export_subscription_change(uuid,uuid,uuid,text,uuid,uuid),
  public.export_subscription_list(uuid,uuid,uuid,integer,boolean,uuid,uuid),
  public.export_subscription_runs(uuid,uuid,uuid,uuid,integer,uuid,uuid),
  public.export_subscription_delivery(uuid,uuid,uuid),
  public.export_subscription_record_failure(uuid,uuid,uuid,timestamptz,text),
  public.export_subscription_pause_on_inactive() FROM PUBLIC;
