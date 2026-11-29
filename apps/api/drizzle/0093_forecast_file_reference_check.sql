CREATE INDEX "portal_forecast_document_file_object_idx" ON "portal_forecast_document" USING btree ("file_object_id");
--> statement-breakpoint
-- Runtime must be able to retain a file without browsing Class F forecast draft records.
-- The composite FK pins the file version to this same file object. This looks up one object,
-- giving neither the referring edition nor a way to enumerate its registered files.
CREATE FUNCTION public.forecast_document_references_file(p_file uuid) RETURNS boolean
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.portal_forecast_document d WHERE d.file_object_id=p_file)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.forecast_document_references_file(uuid) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.file_has_references(p_file uuid) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE fk record; referenced boolean;
BEGIN
  IF public.forecast_document_references_file(p_file) THEN RETURN true; END IF;
  FOR fk IN
    SELECT c.oid, c.confrelid, rn.nspname AS ref_schema, r.relname AS ref_table,
           sn.nspname AS owner_schema, s.relname AS owner_table,
           string_agg(format('r.%I = o.%I', ra.attname, sa.attname), ' AND ' ORDER BY k.ordinality) AS matches
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class s ON s.oid=c.conrelid
    JOIN pg_catalog.pg_namespace sn ON sn.oid=s.relnamespace
    JOIN pg_catalog.pg_class r ON r.oid=c.confrelid
    JOIN pg_catalog.pg_namespace rn ON rn.oid=r.relnamespace
    CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY k(local_num,ref_num,ordinality)
    JOIN pg_catalog.pg_attribute sa ON sa.attrelid=c.conrelid AND sa.attnum=k.local_num
    JOIN pg_catalog.pg_attribute ra ON ra.attrelid=c.confrelid AND ra.attnum=k.ref_num
    WHERE c.contype='f' AND c.confrelid IN ('public.file_object'::regclass,'public.file_version'::regclass)
      -- Only these two known FK checks are covered by the narrow predicate.
      -- Any future file FK still enters the generic scan and fails closed if inaccessible.
      AND NOT (c.conrelid='public.portal_forecast_document'::regclass AND c.conname IN (
        'portal_forecast_document_file_object_id_file_object_id_fk','portal_forecast_document_object_version_fk'))
      AND NOT (c.conrelid='public.file_version'::regclass AND c.confrelid='public.file_object'::regclass)
    GROUP BY c.oid,c.confrelid,rn.nspname,r.relname,sn.nspname,s.relname
    ORDER BY sn.nspname,s.relname,c.oid
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I o JOIN %I.%I r ON %s WHERE %s=$1)',
      fk.owner_schema,fk.owner_table,fk.ref_schema,fk.ref_table,fk.matches,
      CASE WHEN fk.confrelid='public.file_object'::regclass THEN 'r.id' ELSE 'r.file_object_id' END)
      INTO referenced USING p_file;
    IF referenced THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END $$;
