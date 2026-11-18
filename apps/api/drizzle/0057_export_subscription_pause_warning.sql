CREATE TABLE "export_subscription_pause_warning" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"account_id" uuid NOT NULL,
	"cycle_anchor" timestamp with time zone NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	CONSTRAINT "export_subscription_pause_warning_cycle_uq" UNIQUE("account_id","cycle_anchor"),
	CONSTRAINT "export_subscription_pause_warning_sent_ck" CHECK ("export_subscription_pause_warning"."sent_at" is null or "export_subscription_pause_warning"."next_attempt_at" is null)
);
--> statement-breakpoint
ALTER TABLE "export_subscription_pause_warning" ADD CONSTRAINT "export_subscription_pause_warning_account_fk" FOREIGN KEY ("account_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- AUTH-07/NOT-26: use the same local-day anchor and three calendar months as AccountInactivityJob.
CREATE FUNCTION public.export_subscription_warning_deadline(p_anchor timestamptz) RETURNS date
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT ((p_anchor AT TIME ZONE 'Asia/Almaty')::date+interval '3 months')::date
$$;
--> statement-breakpoint
-- Use separate cursor passes so recipients entering a retry cannot leap in front of new warnings.
CREATE FUNCTION public.export_subscription_warning_candidates(p_retry boolean,p_after_at timestamptz,p_after_id uuid,p_size integer)
RETURNS TABLE(account_id uuid,organization_id uuid,cycle_anchor text,retry_at text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  WITH tick AS MATERIALIZED (SELECT public.quarterly_clock() AS at), due AS (
    SELECT a.id,a.organization_id,greatest(coalesce(a.last_sign_in_at,a.created_at),a.credentials_changed_at) AS anchor
    FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id AND o.type='operator'
    WHERE a.state='active' AND a.role='operator'
      AND EXISTS (SELECT 1 FROM public.export_subscriptions s WHERE s.owner_id=a.id
        AND s.create_key IS NOT NULL AND NOT s.paused AND s.deleted_at IS NULL)
  )
  SELECT due.id,due.organization_id,to_char(due.anchor AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    to_char(w.next_attempt_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
  FROM due
  LEFT JOIN public.export_subscription_pause_warning w ON w.account_id=due.id AND w.cycle_anchor=due.anchor
  CROSS JOIN tick t
  WHERE public.export_subscription_warning_deadline(due.anchor)-14=(t.at AT TIME ZONE 'Asia/Almaty')::date
    AND (w.id IS NOT NULL)=p_retry
    AND (p_after_id IS NULL OR (NOT p_retry AND due.id>p_after_id) OR
      (p_retry AND (coalesce(w.next_attempt_at,'-infinity'::timestamptz),due.id)>
        (coalesce(p_after_at,'-infinity'::timestamptz),p_after_id)))
    AND w.sent_at IS NULL AND (w.next_attempt_at IS NULL OR w.next_attempt_at<=t.at)
    AND EXISTS (SELECT 1 FROM public.notification_rule r WHERE r.code='NOT-17' AND r.enabled AND r.recipient_rule='person')
    AND public.export_subscription_allows('subscriptions.manage','d_operator','owner')
    AND public.export_subscription_allows('catalog.search','a_register','visible_profile')
    AND public.export_subscription_allows('catalog.export','a_register','visible_profile')
  ORDER BY w.next_attempt_at NULLS FIRST,due.id LIMIT least(100,greatest(1,p_size))
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_warning_open(p_account uuid,p_org uuid,p_anchor timestamptz)
RETURNS TABLE(warning_id uuid,email text,locale text,inactivity_date text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a public.user_accounts; deadline date; checked_at timestamptz;
BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'Subscription warnings require read committed' USING ERRCODE='25001';
  END IF;
  -- Sign-in, deactivation, account changes and managed subscription changes serialize here.
  SELECT * INTO a FROM public.user_accounts u WHERE u.id=p_account AND u.organization_id=p_org
    AND u.state='active' AND u.role='operator' FOR NO KEY UPDATE;
  IF NOT FOUND OR p_anchor IS DISTINCT FROM greatest(coalesce(a.last_sign_in_at,a.created_at),a.credentials_changed_at) THEN RETURN; END IF;
  BEGIN
    PERFORM public.export_subscription_assert_operator(p_account,p_org);
  EXCEPTION WHEN insufficient_privilege THEN RETURN;
  END;
  LOCK TABLE public.notification_rule IN SHARE MODE;
  IF NOT EXISTS(SELECT 1 FROM public.notification_rule WHERE code='NOT-17' AND enabled AND recipient_rule='person')
    OR NOT EXISTS(SELECT 1 FROM public.export_subscriptions s WHERE s.owner_id=p_account
      AND s.create_key IS NOT NULL AND NOT s.paused AND s.deleted_at IS NULL) THEN RETURN; END IF;
  checked_at=public.quarterly_clock();
  deadline=public.export_subscription_warning_deadline(p_anchor);
  IF deadline-14<>(checked_at AT TIME ZONE 'Asia/Almaty')::date THEN RETURN; END IF;
  INSERT INTO public.export_subscription_pause_warning(account_id,cycle_anchor) VALUES(p_account,p_anchor)
    ON CONFLICT(account_id,cycle_anchor) DO NOTHING;
  RETURN QUERY SELECT w.id,a.email,a.locale::text,to_char(deadline,'YYYY-MM-DD')
    FROM public.export_subscription_pause_warning w WHERE w.account_id=p_account AND w.cycle_anchor=p_anchor
      AND w.sent_at IS NULL AND (w.next_attempt_at IS NULL OR w.next_attempt_at<=checked_at) FOR UPDATE;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_warning_finish(p_warning uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.export_subscription_pause_warning w SET sent_at=public.quarterly_clock(),next_attempt_at=NULL
    WHERE w.id=p_warning AND w.sent_at IS NULL AND EXISTS (SELECT 1 FROM public.notification n
      WHERE n.related_object_type='export_subscription_pause_warning' AND n.related_object_id=w.id
        AND n.user_account_id=w.account_id AND n.rule_code='NOT-17');
  RETURN FOUND;
END
$$;
--> statement-breakpoint
CREATE FUNCTION public.export_subscription_warning_defer(p_account uuid,p_org uuid,p_anchor timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE retry_id uuid;
BEGIN
  -- Reopen the exact still eligible warning after a rolled back send; never disturb an accepted warning.
  SELECT w.warning_id INTO retry_id FROM public.export_subscription_warning_open(p_account,p_org,p_anchor) w;
  IF FOUND THEN
    UPDATE public.export_subscription_pause_warning SET next_attempt_at=public.quarterly_clock()+interval '5 minutes'
      WHERE id=retry_id AND sent_at IS NULL;
  END IF;
END
$$;
--> statement-breakpoint
REVOKE ALL ON public.export_subscription_pause_warning FROM PUBLIC;
REVOKE ALL ON FUNCTION public.export_subscription_warning_deadline(timestamptz),
  public.export_subscription_warning_candidates(boolean,timestamptz,uuid,integer),
  public.export_subscription_warning_open(uuid,uuid,timestamptz),public.export_subscription_warning_finish(uuid),
  public.export_subscription_warning_defer(uuid,uuid,timestamptz) FROM PUBLIC;
