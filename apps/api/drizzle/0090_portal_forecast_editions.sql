ALTER TYPE "public"."file_purpose" ADD VALUE 'forecast_commodity_pdf';--> statement-breakpoint
CREATE TABLE "portal_forecast_document" (
	"version_id" uuid NOT NULL,
	"commodity_id" uuid NOT NULL,
	"file_object_id" uuid NOT NULL,
	"file_version_id" uuid NOT NULL,
	CONSTRAINT "portal_forecast_document_version_id_commodity_id_pk" PRIMARY KEY("version_id","commodity_id")
);
--> statement-breakpoint
CREATE TABLE "portal_forecast_edition" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"revision" integer NOT NULL,
	CONSTRAINT "portal_forecast_edition_shape_ck" CHECK ("portal_forecast_edition"."revision" > 0 and char_length(btrim("portal_forecast_edition"."title")) between 1 and 120 and char_length("portal_forecast_edition"."notes") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "portal_forecast_release" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "portal_forecast_release_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"version_id" uuid NOT NULL,
	"operation_key" uuid NOT NULL,
	"previous_id" uuid,
	"restored_from" uuid,
	"actor_id" uuid NOT NULL,
	"audit_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text,
	CONSTRAINT "portal_forecast_release_operation_key_unique" UNIQUE("operation_key"),
	CONSTRAINT "portal_forecast_release_audit_id_unique" UNIQUE("audit_id"),
	CONSTRAINT "portal_forecast_release_reason_ck" CHECK (("portal_forecast_release"."restored_from" is null and "portal_forecast_release"."reason" is null) or ("portal_forecast_release"."restored_from" is not null and "portal_forecast_release"."previous_id" is not null and "portal_forecast_release"."restored_from"<>"portal_forecast_release"."previous_id" and char_length(btrim("portal_forecast_release"."reason")) between 1 and 1000 and "portal_forecast_release"."reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "portal_forecast_document" ADD CONSTRAINT "portal_forecast_document_version_id_portal_forecast_edition_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."portal_forecast_edition"("version_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_document" ADD CONSTRAINT "portal_forecast_document_commodity_id_dictionary_entry_id_fk" FOREIGN KEY ("commodity_id") REFERENCES "public"."dictionary_entry"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_document" ADD CONSTRAINT "portal_forecast_document_file_object_id_file_object_id_fk" FOREIGN KEY ("file_object_id") REFERENCES "public"."file_object"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_document" ADD CONSTRAINT "portal_forecast_document_object_version_fk" FOREIGN KEY ("file_version_id","file_object_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_edition" ADD CONSTRAINT "portal_forecast_edition_version_id_forecast_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_release" ADD CONSTRAINT "portal_forecast_release_version_id_forecast_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."forecast_version"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_release" ADD CONSTRAINT "portal_forecast_release_previous_id_portal_forecast_release_id_fk" FOREIGN KEY ("previous_id") REFERENCES "public"."portal_forecast_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_release" ADD CONSTRAINT "portal_forecast_release_restored_from_portal_forecast_release_id_fk" FOREIGN KEY ("restored_from") REFERENCES "public"."portal_forecast_release"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_release" ADD CONSTRAINT "portal_forecast_release_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_forecast_release" ADD CONSTRAINT "portal_forecast_release_audit_id_audit_entries_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_forecast_release_number_uq" ON "portal_forecast_release" USING btree ("number");
--> statement-breakpoint
-- Close the purge/attachment race for a PDF whose registered object version is pinned by a publication.
SELECT public.install_file_binding_guards();
--> statement-breakpoint
-- Keep pre-migration workbooks, dates, audit references and the actual linked order. No PDF or human title is invented.
DO $$ DECLARE p record; prev uuid; emitted integer=0; BEGIN
 FOR p IN WITH RECURSIVE chain AS (SELECT x.*,0 AS seq FROM public.forecast_publication x WHERE x.previous_version_id IS NULL
   UNION ALL SELECT x.*,c.seq+1 FROM chain c JOIN public.forecast_publication x ON x.previous_version_id=c.version_id)
   SELECT * FROM chain ORDER BY seq LOOP
   INSERT INTO public.portal_forecast_release(id,version_id,operation_key,previous_id,actor_id,audit_id,created_at)
     VALUES(p.version_id,p.version_id,p.operation_key,prev,p.actor_id,p.audit_entry_id,p.published_at);prev=p.version_id;emitted=emitted+1;
 END LOOP;
 IF emitted<>(SELECT count(*) FROM public.forecast_publication) OR prev IS DISTINCT FROM (SELECT id FROM public.forecast_version WHERE is_current) THEN
   RAISE EXCEPTION 'Forecast release history does not match its current pointer'; END IF;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_forecast_release_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON public.portal_forecast_release
FOR EACH STATEMENT EXECUTE FUNCTION public.forecast_edition_immutable();
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_draft_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' THEN PERFORM public.forecast_require_draft(OLD.version_id); RETURN OLD; END IF;
 IF TG_OP='UPDATE' AND NEW.version_id<>OLD.version_id THEN RAISE EXCEPTION 'Immutable edition identity' USING ERRCODE='23514'; END IF;
 PERFORM public.forecast_require_draft(NEW.version_id);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_forecast_edition_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.portal_forecast_edition FOR EACH ROW EXECUTE FUNCTION public.portal_forecast_draft_guard();
--> statement-breakpoint
CREATE TRIGGER portal_forecast_document_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.portal_forecast_document FOR EACH ROW EXECUTE FUNCTION public.portal_forecast_draft_guard();
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_require_files(v uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE c uuid; BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.portal_forecast_edition d WHERE d.version_id=v) THEN RAISE EXCEPTION 'Forecast edition metadata required' USING ERRCODE='PFD01'; END IF;
 FOR c IN SELECT DISTINCT l.commodity_id FROM public.forecast_line l WHERE l.forecast_version_id=v ORDER BY l.commodity_id LOOP
   PERFORM 1 FROM public.portal_forecast_document d JOIN public.file_object o ON o.id=d.file_object_id
   JOIN public.file_version f ON (f.file_object_id,f.id)=(o.id,d.file_version_id) JOIN public.organizations org ON org.id=o.organization_id
   WHERE d.version_id=v AND d.commodity_id=c AND org.type='imbc' AND o.purpose::text='forecast_commodity_pdf' AND o.data_class='f_forecast'
     AND o.purge_requested_at IS NULL AND f.detected_media_type='application/pdf' AND f.storage_verified_at IS NOT NULL AND f.byte_size>0 FOR SHARE OF f,o;
   IF NOT FOUND THEN RAISE EXCEPTION 'Verified PDF required for each published forecast commodity' USING ERRCODE='PFD01'; END IF;
 END LOOP;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_capture_publication() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prev public.portal_forecast_release%ROWTYPE; BEGIN
 PERFORM public.portal_forecast_require_files(NEW.version_id);
 SELECT * INTO prev FROM public.portal_forecast_release ORDER BY number DESC LIMIT 1;
 IF prev.version_id IS DISTINCT FROM NEW.previous_version_id THEN RAISE EXCEPTION 'Current release changed' USING ERRCODE='PFP05'; END IF;
 INSERT INTO public.portal_forecast_release(version_id,operation_key,previous_id,actor_id,audit_id,created_at)
 VALUES(NEW.version_id,NEW.operation_key,prev.id,NEW.actor_id,NEW.audit_entry_id,NEW.published_at);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER portal_forecast_first_release AFTER INSERT ON public.forecast_publication FOR EACH ROW EXECUTE FUNCTION public.portal_forecast_capture_publication();
--> statement-breakpoint
-- Preserve all previous checks. The sole additional pointer transition needs a new, transaction-owned,
-- immutable restoration receipt. Runtime roles cannot write the ledger or change the version directly.
CREATE OR REPLACE FUNCTION public.forecast_version_edition_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  IF NEW.published_at IS NULL AND NEW.published_by IS NULL AND NOT NEW.is_current THEN RETURN NEW; END IF;
 ELSIF TG_OP='UPDATE' AND (to_jsonb(OLD)-ARRAY['published_at','published_by','is_current']) IS NOT DISTINCT FROM (to_jsonb(NEW)-ARRAY['published_at','published_by','is_current']) THEN
  IF OLD.is_current AND NOT NEW.is_current AND OLD.published_at IS NOT DISTINCT FROM NEW.published_at AND OLD.published_by IS NOT DISTINCT FROM NEW.published_by THEN RETURN NEW; END IF;
  IF OLD.published_at IS NULL AND NEW.published_at IS NOT NULL AND NEW.is_current AND EXISTS(SELECT 1 FROM public.forecast_publication p WHERE p.version_id=OLD.id AND p.published_at=NEW.published_at AND p.actor_id=NEW.published_by) THEN RETURN NEW; END IF;
  IF NOT OLD.is_current AND NEW.is_current AND OLD.published_at IS NOT NULL AND OLD.published_at=NEW.published_at AND OLD.published_by=NEW.published_by AND EXISTS(
   SELECT 1 FROM (SELECT r.id,r.version_id,r.restored_from,r.xmin AS inserted FROM public.portal_forecast_release r ORDER BY number DESC LIMIT 1) r
   WHERE r.version_id=NEW.id AND r.restored_from IS NOT NULL AND r.inserted=pg_current_xact_id()::text::xid) THEN RETURN NEW; END IF;
 END IF;RAISE EXCEPTION 'Forecast edition history is immutable' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_save(p_actor uuid,p_org uuid,v uuid,rev int,title_in text,notes_in text,p_ip inet) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE oldrev int; BEGIN
 PERFORM public.forecast_require_read_committed();PERFORM public.forecast_intake_assert_admin(p_actor,p_org);PERFORM public.forecast_require_draft(v);
 SELECT revision INTO oldrev FROM public.portal_forecast_edition WHERE version_id=v;
 IF coalesce(oldrev,0) IS DISTINCT FROM rev THEN RAISE EXCEPTION 'Forecast draft changed' USING ERRCODE='PFD02'; END IF;
 INSERT INTO public.portal_forecast_edition(version_id,title,notes,revision) VALUES(v,btrim(title_in),notes_in,rev+1)
 ON CONFLICT(version_id) DO UPDATE SET title=excluded.title,notes=excluded.notes,revision=excluded.revision;
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip) VALUES(p_actor,p_org,'forecast.draft_saved','forecast_version',v::text,jsonb_build_object('revision',rev+1),p_ip);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_bind(p_actor uuid,p_org uuid,v uuid,c uuid,fid uuid,rev int,p_ip inet) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE obj uuid; BEGIN
 PERFORM public.forecast_require_read_committed();PERFORM public.forecast_intake_assert_admin(p_actor,p_org);PERFORM public.forecast_require_draft(v);
 IF (SELECT revision FROM public.portal_forecast_edition WHERE version_id=v) IS DISTINCT FROM rev OR rev IS NULL OR rev<1 THEN RAISE EXCEPTION 'Forecast draft changed' USING ERRCODE='PFD02'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.forecast_line l WHERE l.forecast_version_id=v AND l.commodity_id=c) THEN RAISE EXCEPTION 'Unknown source commodity' USING ERRCODE='PFP08'; END IF;
 SELECT o.id INTO obj FROM public.file_version f JOIN public.file_object o ON o.id=f.file_object_id
 WHERE f.id=fid AND o.organization_id=p_org AND o.purpose::text='forecast_commodity_pdf' AND o.data_class='f_forecast' AND o.purge_requested_at IS NULL
 AND f.uploaded_by=p_actor AND f.detected_media_type='application/pdf' AND f.storage_verified_at IS NOT NULL FOR SHARE OF f,o;
 IF NOT FOUND THEN RAISE EXCEPTION 'Verified staged PDF required' USING ERRCODE='PFD01'; END IF;
 INSERT INTO public.portal_forecast_document(version_id,commodity_id,file_object_id,file_version_id) VALUES(v,c,obj,fid)
 ON CONFLICT(version_id,commodity_id) DO UPDATE SET file_object_id=excluded.file_object_id,file_version_id=excluded.file_version_id;
 UPDATE public.portal_forecast_edition SET revision=revision+1 WHERE version_id=v;
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip) VALUES(p_actor,p_org,'forecast.document_attached','forecast_version',v::text,jsonb_build_object('revision',rev+1,'commodityId',c,'fileVersionId',fid),p_ip);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_publish(p_actor uuid,p_org uuid,v uuid,op uuid,expected uuid,sha text,statement_text text,rev int,expected_release uuid,p_ip inet) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 PERFORM public.forecast_require_read_committed();PERFORM public.forecast_intake_assert_admin(p_actor,p_org);PERFORM pg_advisory_xact_lock(19761118,48);
 IF EXISTS(SELECT 1 FROM public.forecast_publication p WHERE p.operation_key=op) THEN
  IF NOT EXISTS(SELECT 1 FROM public.portal_forecast_release r JOIN public.portal_forecast_edition d ON d.version_id=r.version_id
      WHERE r.operation_key=op AND r.restored_from IS NULL AND r.previous_id IS NOT DISTINCT FROM expected_release AND d.revision=rev) THEN
   RAISE EXCEPTION 'Publication approval cannot be replayed with different document/release context' USING ERRCODE='PFP07'; END IF;
 ELSE
  IF (SELECT id FROM public.portal_forecast_release ORDER BY number DESC LIMIT 1) IS DISTINCT FROM expected_release THEN RAISE EXCEPTION 'Current forecast release changed' USING ERRCODE='PFP05'; END IF;
  PERFORM public.forecast_require_draft(v);
  IF (SELECT revision FROM public.portal_forecast_edition WHERE version_id=v) IS DISTINCT FROM rev OR rev IS NULL OR rev<1 THEN RAISE EXCEPTION 'Forecast documents changed' USING ERRCODE='PFD02'; END IF;
 END IF;
 RETURN public.forecast_publish_edition(p_actor,p_org,v,op,expected,sha,statement_text,p_ip);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_restore(p_actor uuid,p_org uuid,target uuid,expected uuid,op uuid,why text,p_ip inet) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE src public.portal_forecast_release%ROWTYPE;cur public.portal_forecast_release%ROWTYPE;saved public.portal_forecast_release%ROWTYPE;a uuid;at_time timestamptz;BEGIN
 PERFORM public.forecast_require_read_committed();PERFORM public.forecast_intake_assert_admin(p_actor,p_org);PERFORM pg_advisory_xact_lock(19761118,48);
 IF target IS NULL OR expected IS NULL OR op IS NULL OR why IS NULL OR char_length(btrim(why)) NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Missing restoration evidence' USING ERRCODE='22023'; END IF;
 SELECT * INTO saved FROM public.portal_forecast_release WHERE operation_key=op;
 IF FOUND THEN IF saved.actor_id IS DISTINCT FROM p_actor OR saved.restored_from IS DISTINCT FROM target OR saved.previous_id IS DISTINCT FROM expected OR saved.reason IS DISTINCT FROM btrim(why) THEN RAISE EXCEPTION 'Operation key already used' USING ERRCODE='PFP07'; END IF;RETURN saved.id;END IF;
 SELECT * INTO cur FROM public.portal_forecast_release ORDER BY number DESC LIMIT 1;
 IF cur.id IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Forecast release changed' USING ERRCODE='PFP05'; END IF;
 SELECT * INTO src FROM public.portal_forecast_release WHERE id=target;
 IF NOT FOUND OR src.version_id=cur.version_id THEN RAISE EXCEPTION 'Source release unavailable or already current' USING ERRCODE='PFD03';END IF;
 PERFORM public.portal_forecast_require_files(src.version_id);
 INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,diff,ip) VALUES(p_actor,p_org,'forecast.restored','forecast_version',src.version_id::text,jsonb_build_object('sourceReleaseId',target,'previousReleaseId',expected),p_ip) RETURNING id,at INTO a,at_time;
 INSERT INTO public.portal_forecast_release(version_id,operation_key,previous_id,restored_from,actor_id,audit_id,created_at,reason) VALUES(src.version_id,op,expected,target,p_actor,a,at_time,btrim(why)) RETURNING * INTO saved;
 UPDATE public.forecast_version SET is_current=false WHERE id=cur.version_id AND is_current;IF NOT FOUND THEN RAISE EXCEPTION 'Forecast release changed' USING ERRCODE='PFP05';END IF;
 UPDATE public.forecast_version SET is_current=true WHERE id=src.version_id AND NOT is_current;IF NOT FOUND THEN RAISE EXCEPTION 'Forecast release changed' USING ERRCODE='PFP05';END IF;RETURN saved.id;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_items(v uuid,lang text,staff boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 WITH used AS (SELECT DISTINCT commodity_id AS c FROM public.forecast_line WHERE forecast_version_id=v), grouped AS (
 SELECT x.c,coalesce(public.forecast_local_label(p.classification_labels->x.c::text,lang),t.name,e.code) label,
 f.id file_id,f.original_name,f.byte_size,coalesce(o.id IS NOT NULL AND o.purge_requested_at IS NULL AND o.purpose::text='forecast_commodity_pdf' AND o.data_class='f_forecast' AND f.detected_media_type='application/pdf' AND f.storage_verified_at IS NOT NULL,false) AS available
 FROM used x JOIN public.dictionary_entry e ON e.id=x.c LEFT JOIN public.dictionary_entry_translation t ON t.dictionary_entry_id=e.id AND t.language::text=lang
 LEFT JOIN public.forecast_publication p ON p.version_id=v LEFT JOIN public.portal_forecast_document d ON d.version_id=v AND d.commodity_id=x.c
 LEFT JOIN public.file_version f ON f.id=d.file_version_id AND f.file_object_id=d.file_object_id LEFT JOIN public.file_object o ON o.id=d.file_object_id)
 SELECT coalesce(jsonb_agg(jsonb_build_object('commodityId',c,'label',label,'available',available)||CASE WHEN staff THEN jsonb_build_object('document',CASE WHEN available THEN jsonb_build_object('fileVersionId',file_id,'name',original_name,'sizeBytes',byte_size) ELSE NULL END) ELSE '{}'::jsonb END ORDER BY label COLLATE "C",c),'[]'::jsonb) FROM grouped
$$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_admin_desk(p_actor uuid,p_org uuid,v uuid,lang text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE result jsonb;BEGIN
 PERFORM public.forecast_intake_assert_admin(p_actor,p_org);
 SELECT jsonb_build_object('versionId',b.id,'title',d.title,'notes',coalesce(d.notes,''),'revision',coalesce(d.revision,0),
 'state',CASE WHEN b.is_current THEN 'current' WHEN b.published_at IS NULL THEN 'draft' ELSE 'superseded' END,'items',public.portal_forecast_items(v,lang,true)) INTO result
 FROM public.forecast_version b JOIN public.forecast_intake_source s ON s.version_id=b.id AND s.preparation_approval_id IS NOT NULL LEFT JOIN public.portal_forecast_edition d ON d.version_id=b.id WHERE b.id=v;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown forecast source version' USING ERRCODE='PFP08';END IF;RETURN result;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_release_row(p public.portal_forecast_release,active_id uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT jsonb_build_object('id',p.id,'versionId',p.version_id,'previousId',p.previous_id,'restoredFrom',p.restored_from,'title',m.title,'notes',coalesce(m.notes,''),'at',p.created_at,'current',p.id=active_id,
 'documents',(SELECT count(*) FROM public.portal_forecast_document d WHERE d.version_id=p.version_id),'rowCount',(f.scope->>'eligibleRows')::integer)
 FROM public.forecast_publication f LEFT JOIN public.portal_forecast_edition m ON m.version_id=f.version_id WHERE f.version_id=p.version_id
$$;
--> statement-breakpoint
CREATE FUNCTION public.portal_forecast_history(p_actor uuid,p_org uuid,off int) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE cur public.portal_forecast_release%ROWTYPE;items jsonb;BEGIN
 PERFORM public.forecast_intake_assert_admin(p_actor,p_org);IF off IS NULL OR off NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'Invalid forecast window' USING ERRCODE='22023'; END IF;
 SELECT * INTO cur FROM public.portal_forecast_release ORDER BY number DESC LIMIT 1;
 SELECT coalesce(jsonb_agg(public.portal_forecast_release_row(s.r,cur.id) ORDER BY s.n DESC),'[]'::jsonb) INTO items
 FROM (SELECT r,r.number n FROM public.portal_forecast_release r ORDER BY r.number DESC OFFSET off LIMIT 25) s;
 RETURN jsonb_build_object('current',CASE WHEN cur.id IS NULL THEN NULL ELSE public.portal_forecast_release_row(cur,cur.id) END,'items',items,'total',(SELECT count(*) FROM public.portal_forecast_release),'offset',off);
END $$;
--> statement-breakpoint
-- Ordinary readers reuse the active session/account, organisation, Class F and accepted NDA checks before querying any PDF metadata, including the empty edition.
CREATE FUNCTION public.portal_forecast_documents(reader_kind text,p_actor uuid,p_org uuid,lang text,expected_release uuid,commodity uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE gate jsonb;v uuid;r uuid;binding jsonb;BEGIN
 gate=public.forecast_read_catalog(reader_kind,p_actor,p_org,lang,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,NULL,NULL,p_actor,p_org);
 IF gate->>'status' IS DISTINCT FROM 'ok' THEN RETURN gate; END IF;
 v=(gate#>>'{edition,id}')::uuid;SELECT id INTO r FROM public.portal_forecast_release ORDER BY number DESC LIMIT 1;
 IF expected_release IS NOT NULL AND r IS DISTINCT FROM expected_release THEN RAISE EXCEPTION 'Forecast release changed' USING ERRCODE='PFP05'; END IF;
 IF commodity IS NULL THEN RETURN jsonb_build_object('status','ok','versionId',v,'releaseId',r,'items',public.portal_forecast_items(v,lang,false)); END IF;
 IF expected_release IS NULL OR r IS NULL OR NOT EXISTS(SELECT 1 FROM public.portal_forecast_release WHERE id=r AND version_id=v) THEN RAISE EXCEPTION 'Document unavailable' USING ERRCODE='PFP08'; END IF;
 SELECT jsonb_build_object('fileObjectId',o.id,'fileVersionId',f.id,'ownerId',o.organization_id,'byteSize',f.byte_size,'checksum',f.checksum) INTO binding
 FROM public.portal_forecast_document d JOIN public.file_object o ON o.id=d.file_object_id JOIN public.file_version f ON (f.file_object_id,f.id)=(o.id,d.file_version_id)
 WHERE d.version_id=v AND d.commodity_id=commodity AND o.data_class='f_forecast' AND o.purpose::text='forecast_commodity_pdf' AND o.purge_requested_at IS NULL AND f.detected_media_type='application/pdf' AND f.storage_verified_at IS NOT NULL FOR SHARE OF f,o;
 IF NOT FOUND THEN RAISE EXCEPTION 'Document unavailable' USING ERRCODE='PFP08'; END IF;
 RETURN jsonb_build_object('status','ok','binding',binding);
END $$;
--> statement-breakpoint
REVOKE ALL ON public.portal_forecast_edition,public.portal_forecast_document,public.portal_forecast_release FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_forecast_draft_guard(), public.portal_forecast_require_files(uuid),public.portal_forecast_capture_publication(),public.portal_forecast_items(uuid,text,boolean),public.portal_forecast_release_row(public.portal_forecast_release,uuid),public.portal_forecast_save(uuid,uuid,uuid,int,text,text,inet),public.portal_forecast_bind(uuid,uuid,uuid,uuid,uuid,int,inet),public.portal_forecast_publish(uuid,uuid,uuid,uuid,uuid,text,text,int,uuid,inet),public.portal_forecast_restore(uuid,uuid,uuid,uuid,uuid,text,inet),public.portal_forecast_admin_desk(uuid,uuid,uuid,text),public.portal_forecast_history(uuid,uuid,int),public.portal_forecast_documents(text,uuid,uuid,text,uuid,uuid) FROM PUBLIC;
