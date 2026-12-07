-- LPS-03 / P0-01: a private document explicitly attached by IMBC, separate from immutable source workbook evidence.
ALTER TYPE public.file_purpose ADD VALUE 'lps_project_attachment';
--> statement-breakpoint
CREATE TABLE lps_project_attachment (
  entry_id uuid PRIMARY KEY REFERENCES lps_entry(id),
  file_object_id uuid NOT NULL UNIQUE REFERENCES file_object(id),
  file_version_id uuid NOT NULL,
  FOREIGN KEY(file_version_id,file_object_id) REFERENCES file_version(id,file_object_id)
);
--> statement-breakpoint
CREATE FUNCTION assert_lps_project_attachment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='UPDATE' AND (NEW.entry_id<>OLD.entry_id OR NEW.file_object_id<>OLD.file_object_id) THEN
    RAISE EXCEPTION 'immutable project attachment owner' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.file_object o JOIN public.file_version v ON v.file_object_id=o.id
    JOIN public.organizations org ON org.id=o.organization_id
    JOIN public.lps_entry e ON e.id=NEW.entry_id
    WHERE e.deleted_at IS NULL AND org.type='imbc' AND o.id=NEW.file_object_id AND v.id=NEW.file_version_id
      AND o.purpose::text='lps_project_attachment' AND o.data_class='g_lps' AND o.purge_requested_at IS NULL
      AND v.storage_verified_at IS NOT NULL AND v.detected_media_type IN ('application/pdf','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    FOR SHARE OF o,v;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid project attachment' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER assert_lps_project_attachment BEFORE INSERT OR UPDATE ON lps_project_attachment
FOR EACH ROW EXECUTE FUNCTION assert_lps_project_attachment();
--> statement-breakpoint
SELECT public.install_file_binding_guards();
