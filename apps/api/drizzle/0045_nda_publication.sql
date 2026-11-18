-- ADM-10 / FC-03: publish a new legal text without editing an earlier version or its consent.
CREATE TABLE "nda_publication_operation" (
  "operation_key" uuid PRIMARY KEY NOT NULL,
  "nda_version_id" uuid NOT NULL,
  "previous_version_number" integer
);
--> statement-breakpoint
ALTER TABLE "nda_publication_operation" ADD CONSTRAINT "nda_publication_operation_version_fk"
  FOREIGN KEY ("nda_version_id") REFERENCES "nda_version"("id");
--> statement-breakpoint
ALTER TABLE "nda_publication_operation" ADD CONSTRAINT "nda_publication_operation_previous_fk"
  FOREIGN KEY ("previous_version_number") REFERENCES "nda_version"("version_number");
--> statement-breakpoint
CREATE UNIQUE INDEX "nda_publication_operation_version_uq" ON "nda_publication_operation" ("nda_version_id");
--> statement-breakpoint
CREATE FUNCTION public.nda_version_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME='nda_version' AND TG_OP='UPDATE' THEN
    IF OLD.is_current AND NOT NEW.is_current
      AND (to_jsonb(OLD)-'is_current') IS NOT DISTINCT FROM (to_jsonb(NEW)-'is_current')
    THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Published NDA versions cannot be changed or deleted' USING ERRCODE='23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER nda_version_immutable BEFORE UPDATE OR DELETE ON public.nda_version
FOR EACH ROW EXECUTE FUNCTION public.nda_version_immutable();
--> statement-breakpoint
CREATE TRIGGER nda_version_no_truncate BEFORE TRUNCATE ON public.nda_version
FOR EACH STATEMENT EXECUTE FUNCTION public.nda_version_immutable();
--> statement-breakpoint
CREATE TRIGGER nda_publication_operation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.nda_publication_operation
FOR EACH STATEMENT EXECUTE FUNCTION public.nda_version_immutable();
--> statement-breakpoint
CREATE FUNCTION public.publish_nda_version(p_actor uuid,p_key uuid,p_previous integer,p_body text)
RETURNS TABLE(id uuid,version_number integer,published_at timestamptz,published_by uuid,previous_version_number integer,created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior public.nda_version%ROWTYPE; published public.nda_version%ROWTYPE;
  operation public.nda_publication_operation%ROWTYPE; latest integer;
BEGIN
  IF p_key IS NULL OR p_body IS NULL OR char_length(p_body)>50000 OR p_body !~ '[^[:space:]]'
     OR (p_previous IS NOT NULL AND p_previous<=0)
  THEN RAISE EXCEPTION 'Invalid NDA publication input' USING ERRCODE='22023'; END IF;
  -- Each SQL step must see a current snapshot after acquiring its lock; a caller's older
  -- repeatable-read snapshot cannot be the authority for publication or replay.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'NDA publication requires read committed' USING ERRCODE='25001';
  END IF;
  -- Account and organization authority stay locked; then serialize NDA publications.
  -- Current acceptance/registration must finish before its version can be replaced.
  PERFORM 1 FROM public.user_accounts a JOIN public.organizations o ON o.id=a.organization_id
    WHERE a.id=p_actor AND a.state='active' AND a.role='administrator' AND o.type='imbc' FOR SHARE OF a,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'NDA publication not allowed' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(19761118,45);

  -- Wait for any committed policy release before reading authority, including on a replay.
  -- SHARE conflicts with the release writer's SHARE ROW EXCLUSIVE lock and with policy DML.
  -- Hold it until commit so an allow or the absence of a deny cannot change after this read.
  LOCK TABLE public.policy_rule IN SHARE MODE;
  IF NOT EXISTS (SELECT 1 FROM public.policy_rule
    WHERE role='administrator' AND data_class='f_forecast' AND action='forecast.manage'
      AND condition='none' AND effect='allow')
  OR EXISTS (SELECT 1 FROM public.policy_rule
    WHERE role='administrator' AND data_class='f_forecast' AND action='forecast.manage'
      AND (effect='deny' OR condition<>'none'))
  THEN RAISE EXCEPTION 'NDA publication not allowed' USING ERRCODE='42501'; END IF;

  SELECT o.* INTO operation FROM public.nda_publication_operation o WHERE o.operation_key=p_key;
  IF FOUND THEN
    SELECT v.* INTO STRICT published FROM public.nda_version v WHERE v.id=operation.nda_version_id;
    IF published.published_by IS DISTINCT FROM p_actor OR published.body IS DISTINCT FROM p_body
      OR operation.previous_version_number IS DISTINCT FROM p_previous
    THEN RAISE EXCEPTION 'NDA publication key already used' USING ERRCODE='PNA02'; END IF;
    RETURN QUERY SELECT published.id,published.version_number,published.published_at,published.published_by,
      operation.previous_version_number,false;
    RETURN;
  END IF;

  SELECT v.* INTO prior FROM public.nda_version v WHERE v.is_current FOR NO KEY UPDATE;
  IF prior.version_number IS DISTINCT FROM p_previous
  THEN RAISE EXCEPTION 'Current NDA version changed' USING ERRCODE='PNA01'; END IF;
  SELECT coalesce(max(v.version_number),0) INTO latest FROM public.nda_version v;
  IF latest=2147483647 THEN RAISE EXCEPTION 'NDA version limit' USING ERRCODE='PNA03'; END IF;
  IF prior.id IS NOT NULL THEN
    UPDATE public.nda_version v SET is_current=false WHERE v.id=prior.id;
  END IF;
  INSERT INTO public.nda_version(version_number,body,published_at,published_by,is_current)
    VALUES(latest+1,p_body,clock_timestamp(),p_actor,true) RETURNING * INTO published;
  INSERT INTO public.nda_publication_operation(operation_key,nda_version_id,previous_version_number)
    VALUES(p_key,published.id,p_previous);
  RETURN QUERY SELECT published.id,published.version_number,published.published_at,published.published_by,
    p_previous,true;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.publish_nda_version(uuid,uuid,integer,text) FROM PUBLIC;
