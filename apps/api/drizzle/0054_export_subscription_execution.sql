-- OPR-15–17, NOT-09/35: durable and personally scoped catalog export execution.
CREATE TABLE "export_subscription_attempt" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"subscription_id" uuid NOT NULL,
	"generation_owner_id" uuid NOT NULL,
	"generation_organization_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"phase" text NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"uploaded_at" timestamp with time zone,
	"byte_size" bigint,
	"sha256" text,
	"row_count" integer,
	"snapshot_at" timestamp with time zone,
	"policy_sha" text NOT NULL,
	"purge_retry_at" timestamp with time zone,
	"requires_focal" boolean,
	"requires_tier3" boolean,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "export_subscription_attempt_phase_ck" CHECK ("export_subscription_attempt"."phase" in ('allocated','uploaded','published','abandoned','purged')),
	CONSTRAINT "export_subscription_attempt_lease_ck" CHECK ("export_subscription_attempt"."lease_until" > "export_subscription_attempt"."created_at"),
	CONSTRAINT "export_subscription_attempt_authority_ck" CHECK ("export_subscription_attempt"."policy_sha" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "export_subscription_attempt_bytes_ck" CHECK (
    case when "export_subscription_attempt"."uploaded_at" is not null then
      coalesce("export_subscription_attempt"."byte_size" between 1 and 26214400 and "export_subscription_attempt"."sha256" ~ '^[a-f0-9]{64}$'
        and "export_subscription_attempt"."row_count" >= 0 and "export_subscription_attempt"."snapshot_at" between date_trunc('milliseconds', "export_subscription_attempt"."scheduled_for") and "export_subscription_attempt"."uploaded_at"
        and "export_subscription_attempt"."requires_focal" is not null and "export_subscription_attempt"."requires_tier3" is not null, false)
        and "export_subscription_attempt"."phase" <> 'allocated'
    else "export_subscription_attempt"."phase" not in ('uploaded','published')
      and num_nonnulls("export_subscription_attempt"."byte_size","export_subscription_attempt"."sha256","export_subscription_attempt"."row_count","export_subscription_attempt"."snapshot_at",
        "export_subscription_attempt"."requires_focal","export_subscription_attempt"."requires_tier3")=0 end)
);
--> statement-breakpoint
CREATE TABLE "export_subscription_notice" (
	"file_id" uuid PRIMARY KEY NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "export_subscription_notice_status_ck" CHECK (
    ("export_subscription_notice"."status"='pending' and "export_subscription_notice"."closed_at" is null)
    or ("export_subscription_notice"."status" in ('sent','expired') and "export_subscription_notice"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "export_subscription_policy_epoch" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"revision" bigint DEFAULT  1  NOT NULL,
	CONSTRAINT "export_subscription_policy_epoch_singleton_ck" CHECK ("export_subscription_policy_epoch"."singleton"),
	CONSTRAINT "export_subscription_policy_epoch_revision_ck" CHECK ("export_subscription_policy_epoch"."revision" > 0)
);
--> statement-breakpoint
ALTER TABLE "export_files" ADD COLUMN "requires_focal" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "export_files" ADD COLUMN "requires_tier3" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "export_files" ADD COLUMN "purge_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "export_subscription_attempt" ADD CONSTRAINT "export_subscription_attempt_subscription_id_export_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."export_subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_subscription_attempt" ADD CONSTRAINT "export_subscription_attempt_generation_owner_id_user_accounts_id_fk" FOREIGN KEY ("generation_owner_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_subscription_attempt" ADD CONSTRAINT "export_subscription_attempt_generation_organization_id_organizations_id_fk" FOREIGN KEY ("generation_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_subscription_notice" ADD CONSTRAINT "export_subscription_notice_file_id_export_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."export_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "export_subscription_attempt_open_uq" ON "export_subscription_attempt" USING btree ("subscription_id","scheduled_for") WHERE "export_subscription_attempt"."phase" in ('allocated','uploaded');--> statement-breakpoint
CREATE INDEX "export_subscription_attempt_cleanup_idx" ON "export_subscription_attempt" USING btree ("lease_until","id") WHERE "export_subscription_attempt"."phase" in ('abandoned','allocated','uploaded');--> statement-breakpoint
CREATE INDEX "export_subscription_notice_due_idx" ON "export_subscription_notice" USING btree ("next_attempt_at","file_id") WHERE "export_subscription_notice"."status" = 'pending';
--> statement-breakpoint
INSERT INTO public.export_subscription_policy_epoch(singleton,revision) VALUES(true,1);
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_policy_changed() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.export_subscription_policy_epoch SET revision=revision+1 WHERE singleton;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER export_subscription_policy_changed AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.policy_rule
FOR EACH STATEMENT EXECUTE FUNCTION public.export_subscription_policy_changed();
--> statement-breakpoint
-- Fold exact current actor/org authority and the monotonic writer epoch into a short-lived upload proof.
-- Actor/org tuple versions fence reversible role/membership/status changes during the at-most-15-minute lease.
CREATE FUNCTION public.export_subscription_policy_sha(p_owner uuid,p_org uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(a.id,a.xmin::text,o.id,o.xmin::text,e.revision)::text,'UTF8')),'hex')
  FROM public.user_accounts a
  JOIN public.organizations o ON o.id=a.organization_id
  CROSS JOIN public.export_subscription_policy_epoch e
  WHERE a.id=p_owner AND o.id=p_org AND a.role='operator' AND a.state='active' AND o.type='operator' AND e.singleton
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_allows(p_action text,p_class data_class,p_condition text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM public.policy_rule p WHERE p.role='operator' AND p.action=p_action AND p.data_class=p_class
    AND p.condition=p_condition AND p.effect='allow')
  AND NOT EXISTS(SELECT 1 FROM public.policy_rule p WHERE p.role='operator' AND p.action=p_action AND p.data_class=p_class
    AND (p.effect='deny' OR p.condition<>p_condition))
$$;
--> statement-breakpoint
-- The worker only receives actor/organization and due IDs here; private settings come from a checked claim.
CREATE FUNCTION public.export_subscription_due(p_size int)
RETURNS TABLE(subscription_id uuid,owner_id uuid,organization_id uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT s.id,a.id,a.organization_id FROM public.export_subscriptions s
  JOIN public.user_accounts a ON a.id=s.owner_id AND a.role='operator' AND a.state='active'
  JOIN public.organizations o ON o.id=a.organization_id AND o.type='operator'
  WHERE s.create_key IS NOT NULL AND NOT s.paused AND s.deleted_at IS NULL AND s.next_due_at<=clock_timestamp()
    AND public.export_subscription_allows('subscriptions.manage','d_operator','owner')
    AND public.export_subscription_allows('catalog.search','a_register','visible_profile')
    AND public.export_subscription_allows('catalog.export','a_register','visible_profile')
    AND NOT EXISTS(SELECT 1 FROM public.export_subscription_attempt a WHERE a.subscription_id=s.id
      AND a.scheduled_for=s.next_due_at AND a.phase='allocated' AND a.lease_until>clock_timestamp())
  ORDER BY s.next_due_at,s.id LIMIT least(100,greatest(1,p_size))
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_claim(p_owner uuid,p_org uuid,p_subscription uuid) RETURNS jsonb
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
  RETURN jsonb_build_object('attemptId',a.id,'phase',a.phase,'format',s.format,'filters',s.filters,'authoritySha',a.policy_sha);
END
$$;
--> statement-breakpoint
-- Only this attempt row lock spans the private upload, so account, policy and subscription updates can proceed.
CREATE FUNCTION public.export_subscription_upload_gate(p_owner uuid,p_org uuid,p_attempt uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.export_subscription_attempt a JOIN public.export_subscriptions s ON s.id=a.subscription_id
    JOIN public.user_accounts u ON u.id=s.owner_id AND u.id=p_owner AND u.organization_id=p_org
    WHERE a.id=p_attempt AND a.phase='allocated' AND a.lease_until>clock_timestamp()
      AND a.generation_owner_id=p_owner AND a.generation_organization_id=p_org FOR UPDATE OF a;
  RETURN FOUND;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_upload_record(p_owner uuid,p_org uuid,p_attempt uuid,p_bytes bigint,
  p_checksum text,p_row_count integer,p_snapshot timestamptz,p_policy text,p_focal boolean,p_tier3 boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT public.export_subscription_upload_gate(p_owner,p_org,p_attempt) THEN RETURN false; END IF;
  UPDATE public.export_subscription_attempt SET uploaded_at=clock_timestamp(),phase='uploaded',byte_size=p_bytes,
    sha256=p_checksum,row_count=p_row_count,snapshot_at=p_snapshot,
    requires_focal=p_focal,requires_tier3=p_tier3 WHERE id=p_attempt AND policy_sha=p_policy;
  RETURN FOUND;
END
$$;
--> statement-breakpoint
-- One transaction and one subscription lock bind the approved snapshot, immutable file/version, terminal run, audit, and mail.
CREATE FUNCTION public.export_subscription_publish(p_owner uuid,p_org uuid,p_attempt uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a public.export_subscription_attempt; s public.export_subscriptions;
  f_id uuid; v_id uuid; receipt uuid; run_id uuid; finished timestamptz; media text; file_name text;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_owner,p_org);
  SELECT s1.* INTO s FROM public.export_subscriptions s1 JOIN public.export_subscription_attempt a1 ON a1.subscription_id=s1.id
    WHERE a1.id=p_attempt AND s1.owner_id=p_owner FOR NO KEY UPDATE OF s1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO a FROM public.export_subscription_attempt WHERE id=p_attempt FOR UPDATE;
  IF a.phase<>'uploaded' THEN RETURN NULL; END IF;
  IF s.deleted_at IS NOT NULL OR s.paused OR s.next_due_at IS DISTINCT FROM a.scheduled_for
    OR a.generation_owner_id IS DISTINCT FROM p_owner OR a.generation_organization_id IS DISTINCT FROM p_org
    OR a.lease_until<=clock_timestamp() OR a.policy_sha IS DISTINCT FROM public.export_subscription_policy_sha(p_owner,p_org)
    OR a.requires_focal IS DISTINCT FROM public.export_subscription_allows('focal_point.read','b_manufacturer','visible_profile')
    OR a.requires_tier3 IS DISTINCT FROM public.export_subscription_allows('tier.read_products','a_register','visible_profile')
  THEN
    UPDATE public.export_subscription_attempt SET phase='abandoned' WHERE id=a.id;
    RETURN NULL;
  END IF;
  finished=clock_timestamp();
  media=CASE s.format WHEN 'csv' THEN 'text/csv' ELSE 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' END;
  file_name='manufacturers-'||to_char(a.snapshot_at AT TIME ZONE 'Asia/Almaty','YYYY-MM-DD')||'.'||s.format::text;
  INSERT INTO public.file_object(organization_id,purpose,data_class,created_at)
    VALUES(p_org,'export','d_operator',finished) RETURNING id INTO f_id;
  INSERT INTO public.file_version(file_object_id,version_number,original_name,byte_size,declared_media_type,
    detected_media_type,checksum,storage_verified_at,uploaded_at,storage_key)
    VALUES(f_id,1,file_name,a.byte_size,media,media,a.sha256,a.uploaded_at,a.uploaded_at,a.id::text) RETURNING id INTO v_id;
  INSERT INTO public.export_files(owner_id,subscription_id,format,filters,result,row_count,
    created_at,expires_at,file_object_id,file_version_id,contract_version,requires_focal,requires_tier3)
    VALUES(p_owner,s.id,s.format,s.filters,'success',a.row_count,finished,finished+interval '2160 hours',
      f_id,v_id,'2',a.requires_focal,a.requires_tier3) RETURNING id INTO receipt;
  INSERT INTO public.subscription_run(export_subscription_id,scheduled_for,ran_at,result,row_count,export_file_id)
    VALUES(s.id,a.scheduled_for,finished,'success',a.row_count,receipt) RETURNING id INTO run_id;
  INSERT INTO public.export_subscription_notice(file_id,created_at) VALUES(receipt,finished);
  UPDATE public.export_subscription_attempt SET phase='published' WHERE id=a.id;
  UPDATE public.export_subscriptions SET next_due_at=public.export_subscription_next_slot(s.created_at,s.period,a.scheduled_for)
    WHERE id=s.id;
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
    VALUES(p_owner,p_org,'subscriptions.manage','subscription_run',run_id,'ok',
      jsonb_build_object('fileId',receipt,'rowCount',a.row_count,'contractVersion',2));
  RETURN receipt;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_fail_attempt(p_owner uuid,p_org uuid,p_attempt uuid,p_reason text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE s public.export_subscriptions; a public.export_subscription_attempt; outcome jsonb;
BEGIN
  PERFORM public.export_subscription_assert_operator(p_owner,p_org);
  SELECT s1.* INTO s FROM public.export_subscriptions s1 JOIN public.export_subscription_attempt a1 ON a1.subscription_id=s1.id
    WHERE a1.id=p_attempt AND s1.owner_id=p_owner FOR NO KEY UPDATE OF s1;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO a FROM public.export_subscription_attempt WHERE id=p_attempt FOR UPDATE;
  -- Unknown upload or publishing COMMIT is never turned into failure. The sweep resumes uploaded and preserves published.
  IF a.phase<>'allocated' OR a.lease_until<=clock_timestamp() OR a.generation_owner_id IS DISTINCT FROM p_owner
    OR a.generation_organization_id IS DISTINCT FROM p_org
    OR a.policy_sha IS DISTINCT FROM public.export_subscription_policy_sha(p_owner,p_org) THEN RETURN false; END IF;
  UPDATE public.export_subscription_attempt SET phase='abandoned' WHERE id=a.id;
  outcome=public.export_subscription_record_failure(p_owner,p_org,s.id,a.scheduled_for,p_reason);
  IF coalesce((outcome->>'recorded')::boolean,false) THEN
    UPDATE public.export_subscriptions SET next_due_at=public.export_subscription_next_slot(s.created_at,s.period,a.scheduled_for)
      WHERE id=s.id;
    RETURN true;
  END IF;
  RETURN false;
END
$$;
--> statement-breakpoint
-- Keep the original restricted return shape, and verify any extra export fields against today's policy.
CREATE OR REPLACE FUNCTION public.export_subscription_delivery(p_actor uuid,p_org uuid,p_file uuid)
RETURNS TABLE(storage_key text,checksum text,byte_size bigint,media_type text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.export_subscription_assert_operator(p_actor,p_org);
  RETURN QUERY SELECT v.storage_key,v.checksum,v.byte_size,v.detected_media_type
    FROM public.export_files f
    JOIN public.subscription_run r ON r.export_file_id=f.id AND r.export_subscription_id=f.subscription_id
      AND r.result='success' AND r.row_count=f.row_count
    JOIN public.export_subscriptions s ON s.id=r.export_subscription_id AND s.owner_id=p_actor AND s.create_key IS NOT NULL
    JOIN public.file_version v ON v.id=f.file_version_id AND v.file_object_id=f.file_object_id
    JOIN public.file_object o ON o.id=v.file_object_id AND o.organization_id=p_org AND o.purpose='export'
      AND o.data_class='d_operator' AND o.purge_requested_at IS NULL
    WHERE f.id=p_file AND f.owner_id=p_actor AND f.expires_at>clock_timestamp()
      AND v.storage_verified_at IS NOT NULL AND v.checksum ~ '^[a-f0-9]{64}$'
      AND v.detected_media_type=CASE f.format WHEN 'csv' THEN 'text/csv'
        ELSE 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' END
      AND (NOT f.requires_focal OR public.export_subscription_allows('focal_point.read','b_manufacturer','visible_profile'))
      AND (NOT f.requires_tier3 OR public.export_subscription_allows('tier.read_products','a_register','visible_profile'))
    FOR SHARE OF f,o,v;
  IF NOT FOUND THEN RAISE EXCEPTION 'Subscription file is not available' USING ERRCODE='PES02'; END IF;
END
$$;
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
CREATE FUNCTION public.export_subscription_notice_candidates(p_size integer) RETURNS SETOF uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT n.file_id FROM public.export_subscription_notice n
  JOIN public.export_files f ON f.id=n.file_id AND f.expires_at>clock_timestamp()
  JOIN public.user_accounts a ON a.id=f.owner_id AND a.state='active' AND a.role='operator'
  JOIN public.organizations o ON o.id=a.organization_id AND o.type='operator'
  JOIN public.subscription_run r ON r.export_file_id=f.id AND r.export_subscription_id=f.subscription_id
    AND r.result='success' AND r.row_count=f.row_count
  JOIN public.export_subscriptions s ON s.id=f.subscription_id AND s.owner_id=a.id AND s.create_key IS NOT NULL
  JOIN public.file_object obj ON obj.id=f.file_object_id AND obj.organization_id=o.id AND obj.purpose='export'
    AND obj.data_class='d_operator' AND obj.purge_requested_at IS NULL
  JOIN public.file_version v ON v.id=f.file_version_id AND v.file_object_id=obj.id
    AND v.storage_verified_at IS NOT NULL AND v.checksum ~ '^[a-f0-9]{64}$'
    AND v.detected_media_type=CASE f.format WHEN 'csv' THEN 'text/csv'
      ELSE 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' END
  JOIN public.notification_rule rule ON rule.code='NOT-09' AND rule.enabled AND rule.recipient_rule='person'
  WHERE n.status='pending' AND n.next_attempt_at<=clock_timestamp()
    AND public.export_subscription_allows('subscriptions.manage','d_operator','owner')
    AND public.export_subscription_allows('catalog.search','a_register','visible_profile')
    AND public.export_subscription_allows('catalog.export','a_register','visible_profile')
    AND (NOT f.requires_focal OR public.export_subscription_allows('focal_point.read','b_manufacturer','visible_profile'))
    AND (NOT f.requires_tier3 OR public.export_subscription_allows('tier.read_products','a_register','visible_profile'))
  ORDER BY n.next_attempt_at,n.file_id LIMIT least(100,greatest(1,p_size))
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_notice_open(p_file uuid)
RETURNS TABLE(owner_id uuid,email text,locale text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE p_owner uuid; p_org uuid; notice_state text;
BEGIN
  SELECT f.owner_id,o.organization_id INTO p_owner,p_org FROM public.export_files f JOIN public.user_accounts o ON o.id=f.owner_id
    WHERE f.id=p_file;
  IF NOT FOUND THEN RETURN; END IF;
  BEGIN
    PERFORM 1 FROM public.export_subscription_delivery(p_owner,p_org,p_file);
  EXCEPTION WHEN insufficient_privilege OR SQLSTATE 'PES02' THEN RETURN;
  END;
  LOCK TABLE public.notification_rule IN SHARE MODE;
  IF NOT EXISTS(SELECT 1 FROM public.notification_rule WHERE code='NOT-09' AND enabled AND recipient_rule='person') THEN RETURN; END IF;
  SELECT n.status INTO notice_state FROM public.export_subscription_notice n WHERE n.file_id=p_file
    AND n.next_attempt_at<=clock_timestamp() FOR UPDATE;
  IF NOT FOUND OR notice_state<>'pending' THEN RETURN; END IF;
  -- export_subscription_delivery holds the account for the remainder of this DB/SMTP transaction.
  RETURN QUERY SELECT u.id,u.email,u.locale::text FROM public.user_accounts u WHERE u.id=p_owner;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_notice_finish(p_file uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  UPDATE public.export_subscription_notice SET status='sent',closed_at=clock_timestamp() WHERE file_id=p_file AND status='pending'
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_notice_defer(p_file uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  UPDATE public.export_subscription_notice SET next_attempt_at=clock_timestamp()+interval '5 minutes'
    WHERE file_id=p_file AND status='pending' AND next_attempt_at<=clock_timestamp()
$$;
--> statement-breakpoint
-- Only 0054 receipts have an exact generated key and owner/timestamp evidence. Old bucket/object-key
-- exports stay with legacy cleanup; an older bound receipt without attempt provenance is not changed here.
CREATE FUNCTION public.export_subscription_expired_candidates(p_size integer) RETURNS SETOF uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT f.id FROM public.export_files f
  JOIN public.file_version v ON v.id=f.file_version_id AND v.file_object_id=f.file_object_id
  JOIN public.export_subscription_attempt a ON a.id=CASE WHEN v.storage_key ~
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN CAST(v.storage_key AS uuid) END
    AND a.phase='published' AND a.subscription_id=f.subscription_id AND a.generation_owner_id=f.owner_id
  WHERE f.expires_at<=clock_timestamp() AND (f.purge_retry_at IS NULL OR f.purge_retry_at<=clock_timestamp())
  ORDER BY coalesce(f.purge_retry_at,f.expires_at),f.id LIMIT least(100,greatest(1,p_size))
$$;
--> statement-breakpoint
-- Call inside the transaction that awaits an idempotent S3 delete. On external error all metadata remains for a retry.
CREATE FUNCTION public.export_subscription_expired_remove_claim(p_file uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE f public.export_files; v public.file_version;
BEGIN
  SELECT * INTO f FROM public.export_files WHERE id=p_file AND file_version_id IS NOT NULL
    AND expires_at<=clock_timestamp() AND (purge_retry_at IS NULL OR purge_retry_at<=clock_timestamp()) FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM 1 FROM public.file_object o WHERE o.id=f.file_object_id AND o.purpose='export' AND o.data_class='d_operator'
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unexpected export file purpose'; END IF;
  SELECT * INTO STRICT v FROM public.file_version WHERE id=f.file_version_id AND file_object_id=f.file_object_id FOR UPDATE;
  IF NOT EXISTS(SELECT 1 FROM public.export_subscription_attempt a WHERE a.id::text=v.storage_key
    AND a.phase='published' AND a.subscription_id=f.subscription_id AND a.generation_owner_id=f.owner_id)
  THEN RAISE EXCEPTION 'Unbound subscription export storage evidence'; END IF;
  UPDATE public.export_files SET file_object_id=NULL,file_version_id=NULL,purge_retry_at=NULL WHERE id=f.id;
  IF public.file_has_references(f.file_object_id) OR EXISTS(SELECT 1 FROM public.file_version AS other
    WHERE other.file_object_id=f.file_object_id AND other.id<>v.id)
  THEN RAISE EXCEPTION 'Subscription export still has another owner'; END IF;
  UPDATE public.export_subscription_notice SET status='expired',closed_at=clock_timestamp()
    WHERE file_id=f.id AND status='pending';
  DELETE FROM public.file_version WHERE id=v.id;
  DELETE FROM public.file_object WHERE id=f.file_object_id;
  RETURN v.storage_key;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_abandoned_candidates(p_size integer) RETURNS SETOF uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT a.id FROM public.export_subscription_attempt a
  WHERE a.lease_until+interval '5 minutes'<=clock_timestamp() AND a.phase IN ('abandoned','allocated','uploaded')
    AND (a.purge_retry_at IS NULL OR a.purge_retry_at<=clock_timestamp())
  ORDER BY coalesce(a.purge_retry_at,a.lease_until),a.id LIMIT least(100,greatest(1,p_size))
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_abandoned_remove_claim(p_attempt uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a public.export_subscription_attempt;
BEGIN
  SELECT * INTO a FROM public.export_subscription_attempt
  WHERE id=p_attempt AND lease_until+interval '5 minutes'<=clock_timestamp()
    AND phase IN ('abandoned','allocated','uploaded') AND (purge_retry_at IS NULL OR purge_retry_at<=clock_timestamp())
    FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS(SELECT 1 FROM public.file_version v WHERE v.storage_key=a.id::text) THEN
    RAISE EXCEPTION 'Subscription attempt is already bound';
  END IF;
  UPDATE public.export_subscription_attempt SET phase='purged',purge_retry_at=NULL WHERE id=a.id;
  RETURN a.id::text;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_purge_defer(p_id uuid,p_abandoned boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF p_abandoned THEN
    UPDATE public.export_subscription_attempt SET purge_retry_at=clock_timestamp()+interval '5 minutes'
      WHERE id=p_id AND phase IN ('abandoned','allocated','uploaded') AND lease_until+interval '5 minutes'<=clock_timestamp()
        AND (purge_retry_at IS NULL OR purge_retry_at<=clock_timestamp());
  ELSE
    UPDATE public.export_files SET purge_retry_at=clock_timestamp()+interval '5 minutes'
      WHERE id=p_id AND file_version_id IS NOT NULL AND expires_at<=clock_timestamp()
        AND (purge_retry_at IS NULL OR purge_retry_at<=clock_timestamp());
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.export_subscription_policy_sha(uuid,uuid),public.export_subscription_policy_changed(),public.export_subscription_allows(text,data_class,text),
  public.export_subscription_due(integer),public.export_subscription_claim(uuid,uuid,uuid),
  public.export_subscription_upload_gate(uuid,uuid,uuid),
  public.export_subscription_upload_record(uuid,uuid,uuid,bigint,text,integer,timestamptz,text,boolean,boolean),
  public.export_subscription_publish(uuid,uuid,uuid),public.export_subscription_fail_attempt(uuid,uuid,uuid,text),
  public.export_subscription_notice_candidates(integer),public.export_subscription_notice_open(uuid),
  public.export_subscription_notice_finish(uuid),public.export_subscription_notice_defer(uuid),public.export_subscription_expired_candidates(integer),
  public.export_subscription_expired_remove_claim(uuid),public.export_subscription_abandoned_candidates(integer),
  public.export_subscription_abandoned_remove_claim(uuid),public.export_subscription_purge_defer(uuid,boolean) FROM PUBLIC;
