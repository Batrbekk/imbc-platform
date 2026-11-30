-- Owner's decision 30.11.2026 (delta v1.4, item 8): the earlier notes, visits and cooperation marks of operators move into
-- the new section «Работа с компанией» (OPR-19…22, IMBC-04, OP-03). Expand + migrate only (NFR-06):
-- * the earlier tables `operator_note`, `operator_visit_mark`, `works_with_mark(_change)` and their audit stay untouched,
--   so the previous application keeps reading and writing them on this schema;
-- * every earlier record gets one entry in `operator_relation_entries` with the same operator organisation, author, date,
--   attachment and deletion; `migrated_from`/`migrated_from_id` is the «перенесено из» link, unique, so a replay or a
--   second run adds nothing and the IMBC counters count each record once;
-- * a write of the previous application after this migration (rolling deployment) is absorbed at its commit by the
--   deferred triggers below — the same idempotent function as the backfill;
-- * the status stays where it is decided: a visit decision (IMBC-04, IMBC only) is read live from the linked
--   `operator_visit_mark`, the cooperation approval from the canonical `works_with_mark` (OPR-19/20);
-- * the transfer of each existing record is written to the audit journal (`operator_work.migrated`, system actor),
--   next to the record's original history, which is kept as it is.
ALTER TABLE "operator_relation_entries" ADD COLUMN "migrated_from" text;--> statement-breakpoint
ALTER TABLE "operator_relation_entries" ADD COLUMN "migrated_from_id" uuid;--> statement-breakpoint
ALTER TABLE "operator_relation_entries" ADD CONSTRAINT "private_work_entry_origin_ck" CHECK (("operator_relation_entries"."migrated_from" is null)=("operator_relation_entries"."migrated_from_id" is null) and ("operator_relation_entries"."migrated_from" is null or ("operator_relation_entries"."migrated_from"='operator_note' and "operator_relation_entries"."kind"='note') or ("operator_relation_entries"."migrated_from"='operator_visit_mark' and "operator_relation_entries"."kind"='visit') or ("operator_relation_entries"."migrated_from"='works_with_mark_change' and "operator_relation_entries"."kind"='cooperation')));--> statement-breakpoint
CREATE UNIQUE INDEX "private_work_entry_origin_uq" ON "operator_relation_entries" USING btree ("migrated_from","migrated_from_id") WHERE "operator_relation_entries"."migrated_from" is not null;--> statement-breakpoint
-- An earlier note may hold up to 10 000 characters (operator_note_valid_body); a new note stays within 2 000.
ALTER TABLE "operator_relation_entries" DROP CONSTRAINT "private_work_entry_text_ck";--> statement-breakpoint
ALTER TABLE "operator_relation_entries" ADD CONSTRAINT "private_work_entry_text_ck" CHECK (case when "operator_relation_entries"."kind"='note' then length(trim("operator_relation_entries"."body"))>0 and length("operator_relation_entries"."body")<=case when "operator_relation_entries"."migrated_from" is null then 2000 else 10000 end else length("operator_relation_entries"."body")<=1000 end);--> statement-breakpoint
-- The earlier pages keep history across a later organisation change of the author (operator_note_author_fk and
-- operator_visit_mark.recorded_by reference the account only). The moved records keep that property: the author must
-- belong to the operator organisation when an entry or file is written, not for ever.
ALTER TABLE "operator_relation_entries" DROP CONSTRAINT "private_work_entry_author_fk";--> statement-breakpoint
ALTER TABLE "operator_relation_entries" ADD CONSTRAINT "private_work_entry_author_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operator_relation_files" DROP CONSTRAINT "private_work_file_uploader_fk";--> statement-breakpoint
ALTER TABLE "operator_relation_files" ADD CONSTRAINT "private_work_file_uploader_fk" FOREIGN KEY ("uploader") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION public.operator_work_entry_author_scope() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.user_accounts u WHERE u.id=NEW.author_user_id AND u.organization_id=NEW.operator_organization_id) THEN
  RAISE EXCEPTION 'Entry author outside the operator organisation' USING ERRCODE='23503';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.operator_work_file_uploader_scope() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.user_accounts u WHERE u.id=NEW.uploader AND u.organization_id=NEW.operator_organization_id) THEN
  RAISE EXCEPTION 'File uploader outside the operator organisation' USING ERRCODE='23503';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER operator_work_entry_author_scope BEFORE INSERT OR UPDATE OF author_user_id,operator_organization_id ON operator_relation_entries
FOR EACH ROW EXECUTE FUNCTION public.operator_work_entry_author_scope();
--> statement-breakpoint
CREATE TRIGGER operator_work_file_uploader_scope BEFORE INSERT OR UPDATE OF uploader,operator_organization_id ON operator_relation_files
FOR EACH ROW EXECUTE FUNCTION public.operator_work_file_uploader_scope();
--> statement-breakpoint
-- An earlier visit file stays where it was uploaded: the entry's file row points at the same private object.
ALTER TABLE "operator_relation_files" ADD COLUMN "storage_key" text;--> statement-breakpoint
ALTER TABLE "operator_relation_files" ADD CONSTRAINT "private_work_file_storage_key_ck" CHECK ("operator_relation_files"."storage_key" is null or ("operator_relation_files"."entry_id" is not null and length("operator_relation_files"."storage_key") between 1 and 512));--> statement-breakpoint
CREATE UNIQUE INDEX "private_work_file_origin_uq" ON "operator_relation_files" USING btree ("entry_id","storage_key") WHERE "operator_relation_files"."storage_key" is not null;--> statement-breakpoint
CREATE FUNCTION public.operator_work_absorb(source text, source_id uuid, journal boolean) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE org uuid; prof uuid; author uuid; entry_kind text; day date; val boolean; txt text := ''; made timestamptz; gone timestamptz;
 rel uuid; entry uuid; prior record; f record;
BEGIN
 IF source='operator_note' THEN
  SELECT n.operator_organization_id,n.profile_id,n.author_id,n.body,n.created_at,n.deleted_at INTO org,prof,author,txt,made,gone
   FROM public.operator_note n WHERE n.id=source_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  entry_kind:='note'; day:=(made AT TIME ZONE 'Asia/Almaty')::date;
 ELSIF source='operator_visit_mark' THEN
  SELECT m.operator_organization_id,m.profile_id,m.recorded_by,m.visited_on,m.recorded_at INTO org,prof,author,day,made
   FROM public.operator_visit_mark m WHERE m.id=source_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  entry_kind:='visit';
 ELSIF source='works_with_mark_change' THEN
  -- Only the operator's own request is a personal record; an SME decision is not. A request made from the new section
  -- carries the same actor and key as its private operation and is already an entry there.
  SELECT c.operator_organization_id,c.profile_id,c.actor_id,(c.after_record->>'requested')::boolean,c.recorded_at INTO org,prof,author,val,made
   FROM public.works_with_mark_change c WHERE c.id=source_id AND c.action='works_with.requested'
   AND NOT EXISTS(SELECT 1 FROM public.operator_relation_operations op WHERE op.actor=c.actor_id AND op.operation_key=c.idempotency_key);
  IF NOT FOUND OR val IS NULL THEN RETURN NULL; END IF;
  entry_kind:='cooperation'; day:=(made AT TIME ZONE 'Asia/Almaty')::date;
 ELSE
  RAISE EXCEPTION 'Unknown earlier operator record' USING ERRCODE='22023';
 END IF;
 -- The new section writes an entry for an author of the same operator organisation. An author who has since moved to
 -- another organisation keeps the record in the earlier table only; the IMBC counters still count it there.
 IF NOT EXISTS(SELECT 1 FROM public.user_accounts u JOIN public.organizations o ON o.id=u.organization_id
  WHERE u.id=author AND u.organization_id=org AND o.type='operator') THEN RETURN NULL; END IF;
 SELECT e.id,e.relation_id,e.deleted_at INTO prior FROM public.operator_relation_entries e
  WHERE e.migrated_from=source AND e.migrated_from_id=source_id FOR NO KEY UPDATE;
 IF FOUND THEN
  entry:=prior.id; rel:=prior.relation_id;
  -- An earlier note deleted later by the previous application stays deleted here; nothing else is rewritten.
  IF gone IS NOT NULL AND prior.deleted_at IS NULL THEN
   UPDATE public.operator_relation_entries SET deleted_at=gone,version=version+1 WHERE id=entry;
  END IF;
 ELSE
  INSERT INTO public.operator_company_relations(operator_organization_id,profile_id) VALUES(org,prof) ON CONFLICT DO NOTHING;
  SELECT r.id INTO rel FROM public.operator_company_relations r WHERE r.operator_organization_id=org AND r.profile_id=prof;
  INSERT INTO public.operator_relation_entries(relation_id,operator_organization_id,kind,author_user_id,event_date,cooperation_value,body,
   created_at,deleted_at,version,migrated_from,migrated_from_id)
  VALUES(rel,org,entry_kind,author,day,val,txt,made,gone,CASE WHEN gone IS NULL THEN 1 ELSE 2 END,source,source_id) RETURNING id INTO entry;
  IF journal THEN
   INSERT INTO public.audit_entries(user_id,organization_id,action,object_type,object_id,outcome,diff)
   VALUES(NULL,org,'operator_work.migrated','operator_relation_entry',entry::text,'ok',jsonb_build_object(
    'source',jsonb_build_object('table',source,'id',source_id),'kind',entry_kind,'authorUserId',author,
    'recordedAt',to_char(made AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'deleted',gone IS NOT NULL));
  END IF;
 END IF;
 IF source='operator_visit_mark' THEN
  SELECT v.storage_key,v.original_name,coalesce(v.detected_media_type,v.declared_media_type) mime,v.byte_size,v.checksum INTO f
   FROM public.operator_visit_mark m JOIN public.file_version v ON v.id=m.file_version_id AND v.file_object_id=m.file_object_id
   AND v.version_number=m.file_version_number WHERE m.id=source_id;
  IF FOUND AND f.byte_size BETWEEN 1 AND 26214400 AND f.checksum ~ '^[a-f0-9]{64}$'
   AND NOT EXISTS(SELECT 1 FROM public.operator_relation_files x WHERE x.entry_id=entry AND x.storage_key=f.storage_key) THEN
   INSERT INTO public.operator_relation_files(relation_id,operator_organization_id,uploader,entry_id,name,media_type,size_bytes,digest,created_at,storage_key)
   VALUES(rel,org,author,entry,f.original_name,f.mime,f.byte_size,f.checksum,made,f.storage_key);
  END IF;
 END IF;
 RETURN entry;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.operator_work_absorb_trigger() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.operator_work_absorb(TG_TABLE_NAME,NEW.id,false);
 RETURN NULL;
END $$;
--> statement-breakpoint
-- Deferred to commit: the earlier writers complete their own operation rows first, and a request of the new section has
-- its private operation by then, so it is recognised and not copied a second time.
CREATE CONSTRAINT TRIGGER operator_work_absorb_note AFTER INSERT OR UPDATE ON operator_note DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.operator_work_absorb_trigger();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER operator_work_absorb_visit AFTER INSERT ON operator_visit_mark DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.operator_work_absorb_trigger();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER operator_work_absorb_cooperation AFTER INSERT ON works_with_mark_change DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW.action='works_with.requested') EXECUTE FUNCTION public.operator_work_absorb_trigger();
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.operator_work_absorb(text,uuid,boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.operator_work_absorb_trigger() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.operator_work_entry_author_scope() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.operator_work_file_uploader_scope() FROM PUBLIC;
--> statement-breakpoint
-- Backfill in the order the records were made, so the newest cooperation request stays the effective personal value.
DO $$ DECLARE r record; BEGIN
 FOR r IN SELECT 'operator_note' t,n.id,n.created_at at_ FROM public.operator_note n
  UNION ALL SELECT 'operator_visit_mark',m.id,m.recorded_at FROM public.operator_visit_mark m
  UNION ALL SELECT 'works_with_mark_change',c.id,c.recorded_at FROM public.works_with_mark_change c WHERE c.action='works_with.requested'
  ORDER BY 3,2 LOOP
  PERFORM public.operator_work_absorb(r.t,r.id,true);
 END LOOP;
END $$;
