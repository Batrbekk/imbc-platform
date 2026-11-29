CREATE TABLE "portal_nda_document" (
	"id" uuid PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"texts" jsonb NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"require_reacceptance" boolean DEFAULT false NOT NULL,
	"revision" integer NOT NULL,
	"valid_from" date,
	"valid_until" date,
	"nda_version_id" uuid,
	"publish_key" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid NOT NULL,
	CONSTRAINT "portal_nda_draft_fields_ck" CHECK ("portal_nda_document"."revision">0 and length(btrim("portal_nda_document"."label")) between 1 and 32 and length("portal_nda_document"."notes")<=2000 and jsonb_typeof("portal_nda_document"."texts")='object' and "portal_nda_document"."texts" ?& array['ru','kk','en'] and ("portal_nda_document"."texts" - array['ru','kk','en'])='{}'::jsonb and jsonb_typeof("portal_nda_document"."texts"->'ru')='string' and jsonb_typeof("portal_nda_document"."texts"->'kk')='string' and jsonb_typeof("portal_nda_document"."texts"->'en')='string' and greatest(length("portal_nda_document"."texts"->>'ru'),length("portal_nda_document"."texts"->>'kk'),length("portal_nda_document"."texts"->>'en'))<=50000 and ("portal_nda_document"."valid_until" is null or "portal_nda_document"."valid_from" is not null and "portal_nda_document"."valid_until">="portal_nda_document"."valid_from")),
	CONSTRAINT "portal_nda_published_ck" CHECK (("portal_nda_document"."nda_version_id" is null)=("portal_nda_document"."publish_key" is null) and ("portal_nda_document"."nda_version_id" is null or ("portal_nda_document"."valid_from" is not null and "portal_nda_document"."texts"->>'ru' ~ '[^[:space:]]' and "portal_nda_document"."texts"->>'kk' ~ '[^[:space:]]' and "portal_nda_document"."texts"->>'en' ~ '[^[:space:]]')))
);
--> statement-breakpoint
CREATE TABLE "portal_nda_staff_acceptance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nda_version_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text NOT NULL,
	"locale" text NOT NULL,
	CONSTRAINT "portal_nda_staff_acceptance_ck" CHECK ("portal_nda_staff_acceptance"."locale" in ('ru','kk','en') and nullif(trim("portal_nda_staff_acceptance"."ip_address"),'') is not null)
);
--> statement-breakpoint
ALTER TABLE "portal_nda_document" ADD CONSTRAINT "portal_nda_document_nda_version_id_nda_version_id_fk" FOREIGN KEY ("nda_version_id") REFERENCES "public"."nda_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_nda_document" ADD CONSTRAINT "portal_nda_document_updated_by_user_accounts_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_nda_staff_acceptance" ADD CONSTRAINT "portal_nda_staff_acceptance_nda_version_id_nda_version_id_fk" FOREIGN KEY ("nda_version_id") REFERENCES "public"."nda_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_nda_staff_acceptance" ADD CONSTRAINT "portal_nda_staff_account_org_fk" FOREIGN KEY ("account_id","organization_id") REFERENCES "public"."user_accounts"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_nda_label_uq" ON "portal_nda_document" USING btree (lower("label"));--> statement-breakpoint
CREATE UNIQUE INDEX "portal_nda_version_uq" ON "portal_nda_document" USING btree ("nda_version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_nda_publish_key_uq" ON "portal_nda_document" USING btree ("publish_key");--> statement-breakpoint
CREATE UNIQUE INDEX "portal_nda_staff_acceptance_uq" ON "portal_nda_staff_acceptance" USING btree ("account_id","nda_version_id");
--> statement-breakpoint
-- Old editions and their signatures are unchanged. Only an explicit new publication can request another sign-in consent.
CREATE FUNCTION public.portal_nda_check_editor(a uuid,o uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'NDA transaction isolation' USING ERRCODE='25001'; END IF;
 PERFORM 1 FROM public.user_accounts u JOIN public.organizations g ON g.id=u.organization_id
 WHERE u.id=a AND g.id=o AND u.state='active' AND u.role='administrator' AND g.type='imbc' FOR SHARE OF u,g;
 IF NOT FOUND THEN RAISE EXCEPTION 'NDA editor unavailable' USING ERRCODE='42501'; END IF;
 LOCK TABLE public.policy_rule IN SHARE MODE;
 IF NOT EXISTS(SELECT FROM public.policy_rule WHERE role='administrator' AND data_class='f_forecast' AND action='forecast.manage' AND condition='none' AND effect='allow')
 OR EXISTS(SELECT FROM public.policy_rule WHERE role='administrator' AND data_class='f_forecast' AND action='forecast.manage' AND (effect='deny' OR condition<>'none')) THEN
 RAISE EXCEPTION 'NDA editor unavailable' USING ERRCODE='42501'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_nda_write(a uuid,o uuid,d uuid,r integer,p_label text,p_texts jsonb,p_notes text,req boolean,since date,until_date date) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE n integer;
BEGIN
 PERFORM public.portal_nda_check_editor(a,o);
 IF r=0 THEN
  INSERT INTO public.portal_nda_document(id,label,texts,notes,require_reacceptance,revision,valid_from,valid_until,updated_by)
  VALUES(d,p_label,p_texts,p_notes,req,1,since,until_date,a) RETURNING revision INTO n;
 ELSE
  UPDATE public.portal_nda_document SET label=p_label,texts=p_texts,notes=p_notes,require_reacceptance=req,revision=revision+1,
    valid_from=since,valid_until=until_date,updated_at=clock_timestamp(),updated_by=a WHERE id=d AND revision=r AND nda_version_id IS NULL RETURNING revision INTO n;
  IF NOT FOUND THEN RAISE EXCEPTION 'NDA draft changed' USING ERRCODE='PNA01'; END IF;
 END IF;
 RETURN n;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_nda_remove(a uuid,o uuid,d uuid,r integer) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.portal_nda_check_editor(a,o);
 DELETE FROM public.portal_nda_document WHERE id=d AND revision=r AND nda_version_id IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'NDA draft changed' USING ERRCODE='PNA01'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_nda_publish(a uuid,o uuid,d uuid,r integer,prev integer,k uuid)
RETURNS TABLE(version_id uuid,n integer,created boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE doc public.portal_nda_document%ROWTYPE; v record; today date=(transaction_timestamp() AT TIME ZONE 'Asia/Almaty')::date;
BEGIN
 PERFORM public.portal_nda_check_editor(a,o);
 SELECT * INTO doc FROM public.portal_nda_document WHERE id=d FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'NDA draft changed' USING ERRCODE='PNA01'; END IF;
 IF doc.nda_version_id IS NOT NULL THEN
  IF doc.revision<>r+1 OR doc.publish_key<>k OR doc.updated_by<>a OR NOT EXISTS(SELECT FROM public.nda_publication_operation p WHERE p.nda_version_id=doc.nda_version_id AND p.previous_version_number IS NOT DISTINCT FROM prev)
   THEN RAISE EXCEPTION 'NDA publication replay differs' USING ERRCODE='PNA02'; END IF;
  RETURN QUERY SELECT doc.nda_version_id,vv.version_number,false FROM public.nda_version vv WHERE vv.id=doc.nda_version_id;
  RETURN;
 END IF;
 IF doc.revision<>r THEN RAISE EXCEPTION 'NDA draft changed' USING ERRCODE='PNA01'; END IF;
 IF EXISTS(SELECT FROM jsonb_each_text(doc.texts) t WHERE t.value !~ '[^[:space:]]') OR (doc.valid_from IS NOT NULL AND doc.valid_from<>today) OR doc.valid_until IS NOT NULL
  THEN RAISE EXCEPTION 'Missing legal translation or invalid effective date for immediate publication' USING ERRCODE='22023'; END IF;
 SELECT * INTO STRICT v FROM public.publish_nda_version(a,k,prev,doc.texts->>'ru');
 -- Never attach translated text to an earlier unrelated legacy operation with a coincidental operation key.
 IF NOT v.created THEN RAISE EXCEPTION 'NDA publication key reused' USING ERRCODE='PNA02'; END IF;
 UPDATE public.portal_nda_document SET nda_version_id=v.id,publish_key=k,revision=revision+1,
  valid_from=coalesce(valid_from,today),updated_at=clock_timestamp(),updated_by=a WHERE id=d;
 RETURN QUERY SELECT v.id,v.version_number,true;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_nda_protect() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='portal_nda_document' AND TG_LEVEL='ROW' AND OLD.nda_version_id IS NULL THEN
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
 END IF;
 RAISE EXCEPTION 'Published legal editions and consents are immutable' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_nda_doc_immutable BEFORE UPDATE OR DELETE ON public.portal_nda_document FOR EACH ROW EXECUTE FUNCTION public.portal_nda_protect();
--> statement-breakpoint
CREATE TRIGGER portal_nda_doc_no_truncate BEFORE TRUNCATE ON public.portal_nda_document FOR EACH STATEMENT EXECUTE FUNCTION public.portal_nda_protect();
--> statement-breakpoint
CREATE TRIGGER portal_nda_staff_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.portal_nda_staff_acceptance FOR EACH STATEMENT EXECUTE FUNCTION public.portal_nda_protect();
--> statement-breakpoint
CREATE FUNCTION public.portal_nda_staff_accept(a uuid,o uuid,v_num integer,addr inet,lang text)
RETURNS TABLE(receipt_id uuid,created boolean) LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_id uuid; n integer; e uuid;
BEGIN
 PERFORM 1 FROM public.user_accounts u JOIN public.organizations g ON g.id=u.organization_id WHERE u.id=a AND u.organization_id=o AND u.state='active' AND
    ((u.role IN ('administrator','expert','director') AND g.type='imbc') OR (u.role='observer' AND g.type='observer') OR (u.role='operator' AND g.type='operator')) FOR SHARE OF u,g;
 IF NOT FOUND THEN RAISE EXCEPTION 'NDA acceptance unavailable' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock_shared(19761118,45);
 SELECT v.id,v.version_number INTO v_id,n FROM public.nda_version v JOIN public.portal_nda_document d ON d.nda_version_id=v.id WHERE v.is_current AND d.require_reacceptance;
 IF NOT FOUND OR n<>v_num THEN RAISE EXCEPTION 'NDA edition changed' USING ERRCODE='PNA01'; END IF;
 INSERT INTO public.portal_nda_staff_acceptance(nda_version_id,account_id,organization_id,ip_address,locale) VALUES(v_id,a,o,host(addr),lang)
 ON CONFLICT(account_id,nda_version_id) DO NOTHING RETURNING id INTO e;
 IF e IS NOT NULL THEN RETURN QUERY SELECT e,true; ELSE RETURN QUERY SELECT p.id,false FROM public.portal_nda_staff_acceptance p WHERE p.nda_version_id=v_id AND p.account_id=a AND p.organization_id=o; END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_nda_check_editor(uuid,uuid), public.portal_nda_write(uuid,uuid,uuid,integer,text,jsonb,text,boolean,date,date), public.portal_nda_remove(uuid,uuid,uuid,integer),
 public.portal_nda_publish(uuid,uuid,uuid,integer,integer,uuid),public.portal_nda_staff_accept(uuid,uuid,integer,inet,text),public.portal_nda_protect() FROM PUBLIC;
