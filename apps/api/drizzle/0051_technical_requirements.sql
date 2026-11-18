CREATE TYPE "public"."technical_requirements_kind" AS ENUM('str', 'ktre');--> statement-breakpoint
CREATE TABLE "technical_requirements_file" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"technical_requirements_product_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "technical_requirements_kind" NOT NULL,
	"file_object_id" uuid NOT NULL,
	"file_version_id" uuid NOT NULL,
	"uploaded_by" uuid NOT NULL,
	"uploaded_at" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "technical_requirements_file_object_uq" UNIQUE("file_object_id"),
	CONSTRAINT "technical_requirements_file_removed_ck" CHECK ("technical_requirements_file"."removed_at" >= "technical_requirements_file"."uploaded_at")
);
--> statement-breakpoint
CREATE TABLE "technical_requirements_product" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"commodity_group_id" uuid NOT NULL,
	"product_label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone,
	CONSTRAINT "technical_requirements_product_id_org_uq" UNIQUE("id","organization_id"),
	CONSTRAINT "technical_requirements_product_label_uq" UNIQUE("organization_id","commodity_group_id","product_label"),
	CONSTRAINT "technical_requirements_product_label_ck" CHECK (char_length("technical_requirements_product"."product_label") between 1 and 240
      and "technical_requirements_product"."product_label"=btrim("technical_requirements_product"."product_label") and "technical_requirements_product"."product_label" !~ '[[:cntrl:]]'),
	CONSTRAINT "technical_requirements_product_retired_ck" CHECK ("technical_requirements_product"."retired_at" >= "technical_requirements_product"."created_at")
);
--> statement-breakpoint
ALTER TABLE "technical_requirements_file" ADD CONSTRAINT "technical_requirements_file_uploaded_by_user_accounts_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_requirements_file" ADD CONSTRAINT "technical_requirements_file_product_owner_fk" FOREIGN KEY ("technical_requirements_product_id","organization_id") REFERENCES "public"."technical_requirements_product"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_requirements_file" ADD CONSTRAINT "technical_requirements_file_object_owner_fk" FOREIGN KEY ("file_object_id","organization_id") REFERENCES "public"."file_object"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_requirements_file" ADD CONSTRAINT "technical_requirements_file_version_object_fk" FOREIGN KEY ("file_version_id","file_object_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_requirements_product" ADD CONSTRAINT "technical_requirements_product_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "technical_requirements_product" ADD CONSTRAINT "technical_requirements_product_commodity_group_id_dictionary_entry_id_fk" FOREIGN KEY ("commodity_group_id") REFERENCES "public"."dictionary_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "technical_requirements_file_one_live_uq" ON "technical_requirements_file" USING btree ("technical_requirements_product_id","kind") WHERE "technical_requirements_file"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "technical_requirements_file_history_idx" ON "technical_requirements_file" USING btree ("technical_requirements_product_id","id");--> statement-breakpoint
CREATE INDEX "technical_requirements_product_org_page_idx" ON "technical_requirements_product" USING btree ("organization_id","id");--> statement-breakpoint
-- ADM-15: no historical row is deleted or rebound. A mapping can always target this stable product.
CREATE FUNCTION public.technical_requirements_product_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Technical requirements product history is retained' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN
    PERFORM 1 FROM public.organizations o WHERE o.id=NEW.organization_id AND o.type='imbc' FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Technical requirements require an IMBC owner' USING ERRCODE='PTR03'; END IF;
    PERFORM 1 FROM public.dictionary_entry e JOIN public.dictionary d ON d.id=e.dictionary_id
      WHERE e.id=NEW.commodity_group_id AND d.code='commodity_group' AND e.retired_at IS NULL
      FOR SHARE OF e,d;
    IF NOT FOUND THEN RAISE EXCEPTION 'Select an active commodity group' USING ERRCODE='PTR03'; END IF;
    IF NEW.retired_at IS NOT NULL THEN
      RAISE EXCEPTION 'New technical requirements product cannot be retired' USING ERRCODE='23514';
    END IF;
  ELSE
    IF (to_jsonb(OLD)-ARRAY['product_label','retired_at']) IS DISTINCT FROM
       (to_jsonb(NEW)-ARRAY['product_label','retired_at']) OR OLD.retired_at IS NOT NULL
    THEN RAISE EXCEPTION 'Technical requirements identity is immutable' USING ERRCODE='23514'; END IF;
    IF NEW.retired_at IS NOT NULL AND (NEW.product_label IS DISTINCT FROM OLD.product_label OR
      EXISTS(SELECT 1 FROM public.technical_requirements_file f
        WHERE f.technical_requirements_product_id=OLD.id AND f.removed_at IS NULL))
    THEN RAISE EXCEPTION 'Retirement must close live files first' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER technical_requirements_product_guard BEFORE INSERT OR UPDATE OR DELETE ON public.technical_requirements_product
FOR EACH ROW EXECUTE FUNCTION public.technical_requirements_product_guard();
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_file_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Technical requirements file history is retained' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.removed_at IS NOT NULL OR NEW.removed_at IS NULL OR
      (to_jsonb(OLD)-'removed_at') IS DISTINCT FROM (to_jsonb(NEW)-'removed_at')
    THEN RAISE EXCEPTION 'Technical requirements file version is immutable' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  PERFORM 1 FROM public.technical_requirements_product p
    WHERE p.id=NEW.technical_requirements_product_id AND p.organization_id=NEW.organization_id
      AND p.retired_at IS NULL FOR SHARE;
  IF NOT FOUND OR NEW.removed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Active technical requirements product is required' USING ERRCODE='PTR01';
  END IF;
  PERFORM 1 FROM public.file_object f JOIN public.file_version v ON v.file_object_id=f.id
    WHERE f.id=NEW.file_object_id AND f.organization_id=NEW.organization_id
      AND f.purpose='technical_requirements' AND f.data_class='f_forecast' AND f.purge_requested_at IS NULL
      AND v.id=NEW.file_version_id AND v.storage_verified_at IS NOT NULL AND v.detected_media_type='application/pdf'
      AND v.checksum ~ '^[0-9a-f]{64}$' FOR SHARE OF f,v;
  IF NOT FOUND THEN RAISE EXCEPTION 'Private technical requirements PDF unavailable' USING ERRCODE='PTR04'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER technical_requirements_file_guard BEFORE INSERT OR UPDATE OR DELETE ON public.technical_requirements_file
FOR EACH ROW EXECUTE FUNCTION public.technical_requirements_file_guard();
--> statement-breakpoint
-- Private Class F documents must not become downloadable by moving their file object to another purpose.
CREATE FUNCTION public.technical_requirements_object_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF (OLD.organization_id,OLD.purpose,OLD.data_class) IS DISTINCT FROM (NEW.organization_id,NEW.purpose,NEW.data_class) THEN
    RAISE EXCEPTION 'Technical requirements file ownership and classification are immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.purge_requested_at IS NOT NULL AND NEW.purge_requested_at IS DISTINCT FROM OLD.purge_requested_at
    AND EXISTS(SELECT 1 FROM public.technical_requirements_file f WHERE f.file_object_id=OLD.id)
  THEN RAISE EXCEPTION 'Technical requirements history retains the private file' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER technical_requirements_object_guard BEFORE UPDATE OF organization_id,purpose,data_class,purge_requested_at ON public.file_object
FOR EACH ROW WHEN (OLD.purpose='technical_requirements' OR NEW.purpose='technical_requirements')
EXECUTE FUNCTION public.technical_requirements_object_guard();
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_file_view(p_file public.technical_requirements_file) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object('id',p_file.id,'kind',p_file.kind,'uploadedAt',p_file.uploaded_at,'removedAt',p_file.removed_at)
$$;
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_product_view(p_product public.technical_requirements_product) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object('id',p_product.id,'commodityGroupId',p_product.commodity_group_id,
    'productLabel',p_product.product_label,'createdAt',p_product.created_at,'retiredAt',p_product.retired_at,
    'files',coalesce((SELECT jsonb_agg(public.technical_requirements_file_view(f) ORDER BY f.kind)
      FROM public.technical_requirements_file f WHERE f.technical_requirements_product_id=p_product.id AND f.removed_at IS NULL),'[]'::jsonb))
$$;
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_admin_read(p_actor uuid,p_org uuid,p_product uuid,p_after uuid,p_limit int)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE product public.technical_requirements_product%ROWTYPE; items jsonb; next_id uuid;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid technical requirements page' USING ERRCODE='PTR03';
  END IF;
  IF p_product IS NULL THEN
    WITH page AS MATERIALIZED (
      SELECT p AS row_value,p.id FROM public.technical_requirements_product p
        WHERE p.organization_id=p_org AND (p_after IS NULL OR p.id>p_after) ORDER BY p.id LIMIT p_limit+1
    ), displayed AS (SELECT * FROM page ORDER BY id LIMIT p_limit)
    SELECT coalesce(jsonb_agg(public.technical_requirements_product_view(row_value) ORDER BY id),'[]'::jsonb),
      CASE WHEN (SELECT count(*) FROM page)>p_limit THEN (array_agg(id ORDER BY id DESC))[1] END
      INTO items,next_id FROM displayed;
    RETURN jsonb_build_object('mode','products','items',items,'nextAfter',next_id);
  END IF;
  -- A product lock keeps the current file list and requested history page in one consistent revision.
  SELECT p.* INTO product FROM public.technical_requirements_product p
    WHERE p.id=p_product AND p.organization_id=p_org FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Technical requirements product unavailable' USING ERRCODE='PTR01'; END IF;
  WITH page AS MATERIALIZED (
    SELECT f AS row_value,f.id FROM public.technical_requirements_file f
      WHERE f.technical_requirements_product_id=p_product AND f.organization_id=p_org
        AND (p_after IS NULL OR f.id<p_after) ORDER BY f.id DESC LIMIT p_limit+1
  ), displayed AS (SELECT * FROM page ORDER BY id DESC LIMIT p_limit)
  SELECT coalesce(jsonb_agg(public.technical_requirements_file_view(row_value) ORDER BY id DESC),'[]'::jsonb),
    CASE WHEN (SELECT count(*) FROM page)>p_limit THEN (array_agg(id ORDER BY id))[1] END
    INTO items,next_id FROM displayed;
  RETURN jsonb_build_object('mode','product','product',public.technical_requirements_product_view(product),'history',items,'nextAfter',next_id);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_admin_product(p_actor uuid,p_org uuid,p_product uuid,p_change text,
  p_group uuid,p_label text,p_expected_label text,p_expected_str uuid,p_expected_ktre uuid,p_ip inet) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE product public.technical_requirements_product%ROWTYPE; prior jsonb; event text; changed_at timestamptz;
  current_str uuid; current_ktre uuid;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF NOT coalesce(p_change IN ('create','rename','retire'),false)
    OR ((p_change='create') IS DISTINCT FROM (p_product IS NULL AND p_group IS NOT NULL AND p_expected_label IS NULL))
    OR (p_change<>'create' AND (p_product IS NULL OR p_group IS NOT NULL OR p_expected_label IS NULL))
    OR ((p_change='retire') IS DISTINCT FROM (p_label IS NULL))
    OR (p_change<>'retire' AND (p_expected_str IS NOT NULL OR p_expected_ktre IS NOT NULL))
    OR (p_label IS NOT NULL AND (char_length(p_label) NOT BETWEEN 1 AND 240
      OR p_label<>btrim(p_label) OR p_label ~ '[[:cntrl:]]'))
  THEN RAISE EXCEPTION 'Invalid technical requirements product change' USING ERRCODE='PTR03'; END IF;
  IF p_change='create' THEN
    INSERT INTO public.technical_requirements_product(organization_id,commodity_group_id,product_label)
      VALUES(p_org,p_group,p_label) RETURNING * INTO product;
    event='technical_requirements.product_created';
  ELSE
    SELECT p.* INTO product FROM public.technical_requirements_product p
      WHERE p.id=p_product AND p.organization_id=p_org FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Technical requirements product unavailable' USING ERRCODE='PTR01'; END IF;
    IF product.retired_at IS NOT NULL OR product.product_label IS DISTINCT FROM p_expected_label
    THEN RAISE EXCEPTION 'Technical requirements product changed' USING ERRCODE='PTR02'; END IF;
    prior=public.technical_requirements_product_view(product);
    IF p_change='rename' THEN
      IF product.product_label=p_label THEN RETURN prior; END IF;
      UPDATE public.technical_requirements_product SET product_label=p_label WHERE id=p_product RETURNING * INTO product;
      event='technical_requirements.product_renamed';
    ELSE
      -- File writers take the same product lock. The reviewed slots must still match before either is closed.
      SELECT
        (SELECT f.id FROM public.technical_requirements_file f WHERE f.technical_requirements_product_id=p_product
          AND f.organization_id=p_org AND f.kind='str' AND f.removed_at IS NULL),
        (SELECT f.id FROM public.technical_requirements_file f WHERE f.technical_requirements_product_id=p_product
          AND f.organization_id=p_org AND f.kind='ktre' AND f.removed_at IS NULL)
        INTO current_str,current_ktre;
      IF current_str IS DISTINCT FROM p_expected_str OR current_ktre IS DISTINCT FROM p_expected_ktre THEN
        RAISE EXCEPTION 'Current technical requirements files changed' USING ERRCODE='PTR02';
      END IF;
      changed_at=clock_timestamp();
      UPDATE public.technical_requirements_file SET removed_at=changed_at
        WHERE technical_requirements_product_id=p_product AND organization_id=p_org AND removed_at IS NULL;
      UPDATE public.technical_requirements_product SET retired_at=changed_at WHERE id=p_product RETURNING * INTO product;
      event='technical_requirements.product_retired';
    END IF;
  END IF;
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
    VALUES(p_actor,p_org,event,'technical_requirements_product',product.id::text,
      jsonb_build_object('before',prior,'after',public.technical_requirements_product_view(product)),p_ip);
  RETURN public.technical_requirements_product_view(product);
END $$;
--> statement-breakpoint
-- Guarded multipart can reject a stale actor or an unowned product before the body is buffered.
CREATE FUNCTION public.technical_requirements_admin_upload_target(p_actor uuid,p_org uuid,p_product uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  PERFORM 1 FROM public.technical_requirements_product p WHERE p.id=p_product AND p.organization_id=p_org AND p.retired_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active technical requirements product unavailable' USING ERRCODE='PTR01'; END IF;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.technical_requirements_admin_file(p_actor uuid,p_org uuid,p_product uuid,
  p_kind public.technical_requirements_kind,p_expected uuid,p_object uuid,p_version uuid,p_statement text,p_ip inet)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE was public.technical_requirements_file%ROWTYPE; replacement public.technical_requirements_file%ROWTYPE;
  event text; changed_at timestamptz;
BEGIN
  PERFORM public.forecast_require_read_committed();
  PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
  IF p_kind IS NULL OR (p_object IS NULL) IS DISTINCT FROM (p_version IS NULL)
    OR (p_object IS NOT NULL AND p_statement IS DISTINCT FROM 'imbc_technical_requirements_prepared_pdf_v1')
    OR (p_object IS NULL AND (p_expected IS NULL OR p_statement IS NOT NULL))
  THEN RAISE EXCEPTION 'Invalid technical requirements file change' USING ERRCODE='PTR03'; END IF;
  PERFORM 1 FROM public.technical_requirements_product p WHERE p.id=p_product AND p.organization_id=p_org AND p.retired_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active technical requirements product unavailable' USING ERRCODE='PTR01'; END IF;
  SELECT f.* INTO was FROM public.technical_requirements_file f WHERE f.technical_requirements_product_id=p_product
    AND f.organization_id=p_org AND f.kind=p_kind AND f.removed_at IS NULL;
  IF was.id IS DISTINCT FROM p_expected THEN
    RAISE EXCEPTION 'Current technical requirements file changed' USING ERRCODE='PTR02';
  END IF;
  changed_at=clock_timestamp();
  IF was.id IS NOT NULL THEN
    UPDATE public.technical_requirements_file SET removed_at=changed_at WHERE id=was.id;
  END IF;
  IF p_object IS NOT NULL THEN
    INSERT INTO public.technical_requirements_file(technical_requirements_product_id,organization_id,kind,file_object_id,
      file_version_id,uploaded_by,uploaded_at) VALUES(p_product,p_org,p_kind,p_object,p_version,p_actor,changed_at)
      RETURNING * INTO replacement;
  END IF;
  event=CASE WHEN p_object IS NULL THEN 'technical_requirements.file_removed'
    WHEN was.id IS NULL THEN 'technical_requirements.file_added' ELSE 'technical_requirements.file_replaced' END;
  INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip)
    VALUES(p_actor,p_org,event,'technical_requirements_product',p_product::text,jsonb_build_object(
      'kind',p_kind,'beforeFileId',was.id,'beforeVersionId',was.file_version_id,
      'afterFileId',replacement.id,'afterVersionId',replacement.file_version_id,'statement',p_statement),p_ip);
  RETURN jsonb_build_object('productId',p_product,'kind',p_kind,
    'file',CASE WHEN replacement.id IS NULL THEN NULL ELSE public.technical_requirements_file_view(replacement) END);
END $$;
--> statement-breakpoint
REVOKE ALL ON public.technical_requirements_product,public.technical_requirements_file FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.technical_requirements_product_guard(),public.technical_requirements_file_guard(),
  public.technical_requirements_object_guard(),public.technical_requirements_product_view(public.technical_requirements_product),
  public.technical_requirements_file_view(public.technical_requirements_file),
  public.technical_requirements_admin_read(uuid,uuid,uuid,uuid,int),
  public.technical_requirements_admin_product(uuid,uuid,uuid,text,uuid,text,text,uuid,uuid,inet),
  public.technical_requirements_admin_upload_target(uuid,uuid,uuid),
  public.technical_requirements_admin_file(uuid,uuid,uuid,public.technical_requirements_kind,uuid,uuid,uuid,text,inet) FROM PUBLIC;
