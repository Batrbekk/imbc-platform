-- OPR-04, OPR-15–18: additive saved search rule and rolling-compatible create/worker protocols.
ALTER TABLE "export_subscriptions" ADD COLUMN "group_and_type" text DEFAULT 'independent' NOT NULL;
--> statement-breakpoint
ALTER TABLE "export_subscriptions" ADD CONSTRAINT "export_subscriptions_group_and_type_ck" CHECK ("export_subscriptions"."group_and_type" in ('independent','same-product'));
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_create(p_actor uuid,p_org uuid,p_key uuid,p_name text,p_filters jsonb,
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
    IF (s.name,s.filters,s.format,s.period,s.group_and_type) IS DISTINCT FROM (p_name,p_filters,p_format,p_period,p_group_and_type) THEN
      RAISE EXCEPTION 'Subscription creation key already used' USING ERRCODE='PES01';
    END IF;
  END IF;
  RETURN jsonb_build_object('item',CASE WHEN s.deleted_at IS NULL THEN public.export_subscription_json(s) ELSE NULL END,
    'changed',changed);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.export_subscription_create(p_actor uuid,p_org uuid,p_key uuid,p_name text,p_filters jsonb,
  p_format export_format,p_period subscription_period,p_expected_actor uuid,p_expected_org uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT public.export_subscription_create(p_actor,p_org,p_key,p_name,p_filters,p_format,p_period,p_expected_actor,p_expected_org,'independent'::text)
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_claim_v2(p_owner uuid,p_org uuid,p_subscription uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; a public.export_subscription_attempt; started timestamptz; authority text;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_owner,p_org);
  SELECT * INTO s FROM public.export_subscriptions WHERE id=p_subscription AND owner_id=p_owner
    AND create_key IS NOT NULL AND NOT paused AND deleted_at IS NULL FOR NO KEY UPDATE;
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
CREATE OR REPLACE FUNCTION public.export_subscription_claim(p_owner uuid,p_org uuid,p_subscription uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.export_subscription_assert_operator(p_owner,p_org);
  -- OPR-04: an old worker must never render a portal subscription as independent.
  IF NOT EXISTS (SELECT 1 FROM public.export_subscriptions s WHERE s.id=p_subscription
    AND s.owner_id=p_owner AND s.group_and_type='independent') THEN RETURN NULL; END IF;
  RETURN public.export_subscription_claim_v2(p_owner,p_org,p_subscription) - 'groupAndType';
END
$$;
--> statement-breakpoint
-- OPR-04: filter before LIMIT so old workers can still reach their independent subscriptions.
CREATE FUNCTION public.export_subscription_due_v2(p_size int,p_accepts_same_product boolean)
RETURNS TABLE(subscription_id uuid,owner_id uuid,organization_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT s.id,a.id,a.organization_id FROM public.export_subscriptions s
  JOIN public.user_accounts a ON a.id=s.owner_id AND a.role='operator' AND a.state='active'
  JOIN public.organizations o ON o.id=a.organization_id AND o.type='operator'
  WHERE (p_accepts_same_product OR s.group_and_type='independent') AND s.create_key IS NOT NULL AND NOT s.paused AND s.deleted_at IS NULL AND s.next_due_at<=clock_timestamp()
    AND public.export_subscription_allows('subscriptions.manage','d_operator','owner')
    AND public.export_subscription_allows('catalog.search','a_register','visible_profile')
    AND public.export_subscription_allows('catalog.export','a_register','visible_profile')
    AND NOT EXISTS(SELECT 1 FROM public.export_subscription_attempt a WHERE a.subscription_id=s.id
      AND a.scheduled_for=s.next_due_at AND a.phase='allocated' AND a.lease_until>clock_timestamp())
  ORDER BY s.next_due_at,s.id LIMIT least(100,greatest(1,p_size))
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.export_subscription_due(p_size int)
RETURNS TABLE(subscription_id uuid,owner_id uuid,organization_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT * FROM public.export_subscription_due_v2(p_size,false)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.export_subscription_create(uuid,uuid,uuid,text,jsonb,export_format,subscription_period,uuid,uuid,text),
  public.export_subscription_claim_v2(uuid,uuid,uuid), public.export_subscription_due_v2(integer,boolean) FROM PUBLIC;
