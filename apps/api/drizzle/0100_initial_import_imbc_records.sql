-- MIG-09, MIG-10, MIG-11: the initial manufacturer import writes the internal workbook columns as IMBC records with
-- source 'migration' (initial-targets.ts: product context, engagement with EOI history, notes). The 0031 seal admitted only
-- expert-authored creations ('Expert cannot fabricate imported provenance'), so every accepted manufacturer apply with
-- those columns was refused and rolled back. Additive (NFR-06): the expert path is unchanged; a migration creation is
-- admitted only inside the apply of an accepted, not yet applied manufacturer batch, for a profile created by that same
-- transaction, without an IMBC author, and with exactly the content of that BIN's accepted row plans.
CREATE FUNCTION initial_import_imbc_record_assert(p_kind text,p_id uuid,p_profile uuid,p_org uuid,p_after jsonb) RETURNS void LANGUAGE plpgsql
 SET search_path=pg_catalog,public,pg_temp AS $$
 DECLARE batch uuid; company_bin text; r jsonb;
 BEGIN
 r=p_after->'row';
 SELECT (p.migration_flags->>'sourceBatchId')::uuid,o.bin INTO batch,company_bin FROM manufacturer_profile p
 JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
 WHERE p.id=p_profile AND p.organization_id=p_org AND p.status='draft' AND p.source='migration' AND p.migrated
 AND p.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296)
 AND o.xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296);
 IF NOT FOUND OR batch IS NULL OR company_bin IS NULL THEN
 RAISE EXCEPTION 'Initial IMBC record needs a profile created by the current initial import' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM import_batch b JOIN import_attestation s ON s.batch_id=b.id AND s.kind='sme_seal'
 JOIN import_attestation ac ON ac.batch_id=b.id AND ac.kind='imbc_acceptance' WHERE b.id=batch AND b.source_kind='manufacturer')
 OR EXISTS(SELECT 1 FROM import_apply_run WHERE batch_id=batch) THEN
 RAISE EXCEPTION 'Initial IMBC record needs an accepted manufacturer batch that is being applied' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(
 SELECT 1 FROM import_row ir
 JOIN LATERAL(SELECT detail FROM import_resolution WHERE row_id=ir.id AND batch_id=ir.batch_id ORDER BY resolved_at DESC,id DESC LIMIT 1)s ON true
 WHERE ir.batch_id=batch AND s.detail->>'outcome'<>'rejected' AND s.detail#>>'{manufacturer,company,bin}'=company_bin AND CASE p_kind
 WHEN 'note' THEN EXISTS(SELECT 1 FROM jsonb_array_elements(s.detail#>'{manufacturer,notes}') n
 WHERE n->>'kind'=r->>'kind' AND n->>'body'=r->>'body')
 WHEN 'product_context' THEN EXISTS(SELECT 1 FROM jsonb_array_elements(s.detail#>'{manufacturer,products}') product
 JOIN import_target t ON t.batch_id=batch AND t.target_kind='product_line_identity' AND t.target_id=p_id AND t.organization_id=p_org
 AND t.scope_key=company_bin||':'||(product->>'scopeKey')
 WHERE product->>'programmeId' IS NOT DISTINCT FROM r->>'programme_id' AND product->>'priorityId' IS NOT DISTINCT FROM r->>'priority_id')
 WHEN 'engagement' THEN p_id=p_profile AND EXISTS(SELECT 1 FROM (SELECT s.detail#>'{manufacturer,engagement}' e) x
 WHERE jsonb_typeof(x.e)='object'
 AND x.e->'receiptConfirmed'=r->'receipt_confirmed' AND x.e->'response'=r->'response' AND x.e->'summary'=r->'response_summary'
 AND x.e->'readyForSiteVisit'=r->'ready_for_site_visit' AND x.e->'addedYear'=r->'added_to_imbc_year' AND x.e->'folderUrl'=r->'folder_url'
 AND (SELECT coalesce(jsonb_agg(v ORDER BY v),'[]'::jsonb) FROM (SELECT DISTINCT value#>>'{}' v FROM jsonb_array_elements(x.e->'sourceEntryIds'))q)
 =(SELECT coalesce(jsonb_agg(v ORDER BY v),'[]'::jsonb) FROM (SELECT value->>'source_entry_id' v FROM jsonb_array_elements(p_after->'sources'))q)
 AND (SELECT coalesce(jsonb_agg(v ORDER BY v),'[]'::jsonb) FROM (SELECT DISTINCT value#>>'{}' v FROM jsonb_array_elements(x.e->'eoiDates'))q)
 =(SELECT coalesce(jsonb_agg(v ORDER BY v),'[]'::jsonb) FROM (SELECT value->>'sent_on' v FROM jsonb_array_elements(p_after->'eoiEvents'))q))
 ELSE false END) THEN
 RAISE EXCEPTION 'Initial IMBC record differs from the accepted row plans' USING ERRCODE='23514'; END IF;
 END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION imbc_records_operation_seal() RETURNS trigger LANGUAGE plpgsql
 SET search_path=pg_catalog,public,pg_temp AS $$
 DECLARE entry record; b jsonb; a jsonb; r jsonb; old_child jsonb; child jsonb; field text; expected_action text; clock timestamptz; migrating boolean;
 BEGIN
 PERFORM imbc_records_assert_actor(NEW.actor_id);
 PERFORM 1 FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
 WHERE p.id=NEW.profile_id AND p.organization_id=NEW.organization_id FOR NO KEY UPDATE OF p;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid manufacturer scope' USING ERRCODE='23514'; END IF;
 IF NEW.record_kind='product_context' THEN
 PERFORM 1 FROM product_line_identity WHERE id=NEW.record_id AND profile_id=NEW.profile_id AND organization_id=NEW.organization_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid product scope' USING ERRCODE='23514'; END IF; END IF;
 SELECT e.*,e.xmin::text AS insert_xid INTO entry FROM audit_entries e WHERE id=NEW.audit_entry_id;
 IF NOT FOUND OR entry.user_id IS DISTINCT FROM NEW.actor_id OR entry.organization_id IS DISTINCT FROM NEW.organization_id
 OR entry.object_type IS DISTINCT FROM 'imbc_'||NEW.record_kind OR entry.object_id IS DISTINCT FROM NEW.record_id::text
 OR entry.action IS DISTINCT FROM NEW.action OR entry.outcome IS DISTINCT FROM 'ok'
 OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text
 OR entry.insert_xid::numeric IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296)
 OR entry.diff->>'operationId' IS DISTINCT FROM NEW.id::text OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user'
 OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.actor_id::text OR entry.diff->>'requestFingerprint' IS DISTINCT FROM NEW.request_fingerprint THEN
 RAISE EXCEPTION 'Invalid transaction-bound IMBC audit' USING ERRCODE='23514'; END IF;
 b=imbc_records_snapshot(NEW.record_kind,NEW.record_id,NEW.profile_id,NEW.organization_id); a=entry.diff->'after'; r=a->'row';
 IF entry.diff->'before' IS DISTINCT FROM b OR a IS DISTINCT FROM imbc_records_normalize(NEW.record_kind,a)
 OR jsonb_typeof(r) IS DISTINCT FROM 'object' OR r->>'profile_id' IS DISTINCT FROM NEW.profile_id::text
 OR r->>'organization_id' IS DISTINCT FROM NEW.organization_id::text
 OR coalesce(r->>'id',r->>'product_line_identity_id',r->>'profile_id') IS DISTINCT FROM NEW.record_id::text THEN
 RAISE EXCEPTION 'IMBC complete before/after snapshot differs' USING ERRCODE='23514'; END IF;
 expected_action='imbc_'||NEW.record_kind||CASE WHEN b='null'::jsonb THEN '.created' ELSE '.updated' END;
 clock=(r->>'updated_at')::timestamptz;
 IF NEW.action IS DISTINCT FROM expected_action OR clock IS NULL OR entry.at IS DISTINCT FROM clock
 OR (r->>'created_at')::timestamptz IS NULL THEN RAISE EXCEPTION 'Invalid IMBC action/clock' USING ERRCODE='23514'; END IF;
 migrating=b='null'::jsonb AND r->>'source'='migration';
 IF b='null'::jsonb THEN
 IF NEW.record_kind='product_context' THEN
 PERFORM 1 FROM product_line p JOIN section_revision rev ON rev.id=p.section_revision_id AND rev.organization_id=p.organization_id
 JOIN profile_section s ON s.id=rev.profile_section_id AND s.organization_id=rev.organization_id AND s.kind='products'
 WHERE p.identity_id=NEW.record_id AND p.organization_id=NEW.organization_id AND s.profile_id=NEW.profile_id FOR SHARE OF p,rev,s;
 IF NOT FOUND THEN RAISE EXCEPTION 'Reserved product identity has no established canonical meaning' USING ERRCODE='23514'; END IF;
 END IF;
 IF migrating THEN
 -- MIG-09: an initial-import record has no IMBC author and exactly the accepted plan's content (initial_import_imbc_record_assert).
 IF coalesce(r->>'author_id',r->>'recorded_by') IS NOT NULL OR clock IS DISTINCT FROM (r->>'created_at')::timestamptz THEN
 RAISE EXCEPTION 'Initial import does not invent IMBC authors or dates' USING ERRCODE='23514'; END IF;
 PERFORM initial_import_imbc_record_assert(NEW.record_kind,NEW.record_id,NEW.profile_id,NEW.organization_id,a);
 ELSIF r->>'source' IS DISTINCT FROM 'expert' OR coalesce(r->>'author_id',r->>'recorded_by') IS DISTINCT FROM NEW.actor_id::text
 OR clock IS DISTINCT FROM (r->>'created_at')::timestamptz OR (NEW.record_kind='note' AND r->>'kind' IS DISTINCT FROM 'general') THEN
 RAISE EXCEPTION 'Expert cannot fabricate imported provenance' USING ERRCODE='23514'; END IF;
 ELSE
 IF clock<=(b#>>'{row,updated_at}')::timestamptz THEN RAISE EXCEPTION 'Stale IMBC clock' USING ERRCODE='23514'; END IF;
 IF NEW.record_kind='note' THEN
 IF (r-ARRAY['body','updated_at']) IS DISTINCT FROM ((b->'row')-ARRAY['body','updated_at']) THEN
 RAISE EXCEPTION 'Immutable note provenance changed' USING ERRCODE='23514'; END IF;
 ELSIF NEW.record_kind='engagement' THEN
 IF (r-ARRAY['receipt_confirmed','response','response_summary','ready_for_site_visit','added_to_imbc_year','folder_url','updated_at'])
 IS DISTINCT FROM ((b->'row')-ARRAY['receipt_confirmed','response','response_summary','ready_for_site_visit','added_to_imbc_year','folder_url','updated_at']) THEN
 RAISE EXCEPTION 'Immutable engagement provenance changed' USING ERRCODE='23514'; END IF;
 ELSE
 IF (r-ARRAY['programme_id','priority_id','updated_at']) IS DISTINCT FROM ((b->'row')-ARRAY['programme_id','priority_id','updated_at']) THEN
 RAISE EXCEPTION 'Immutable product-context provenance changed' USING ERRCODE='23514'; END IF;
 END IF; END IF;
 IF NEW.record_kind<>'engagement' AND ((a->'sources')<>'[]'::jsonb OR (a->'eoiEvents')<>'[]'::jsonb) THEN
 RAISE EXCEPTION 'Only engagement has historical children' USING ERRCODE='23514'; END IF;
 IF jsonb_array_length(a->'sources')>100 OR jsonb_array_length(a->'eoiEvents')>200
 OR (SELECT count(*)<>count(DISTINCT c->>'source_entry_id') FROM jsonb_array_elements(a->'sources') c)
 OR (SELECT count(*)<>count(DISTINCT c->>'id') OR count(*)<>count(DISTINCT c->>'sent_on') FROM jsonb_array_elements(a->'eoiEvents') c) THEN
 RAISE EXCEPTION 'Duplicate or excessive engagement children' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM dictionary_entry WHERE id IN (
 SELECT (c->>'source_entry_id')::uuid FROM jsonb_array_elements(a->'sources') c
 UNION SELECT (r->>'programme_id')::uuid UNION SELECT (r->>'priority_id')::uuid) ORDER BY id FOR SHARE;
 FOR child IN SELECT value FROM jsonb_array_elements(a->'sources') LOOP
 IF child->>'profile_id' IS DISTINCT FROM NEW.profile_id::text OR child->>'organization_id' IS DISTINCT FROM NEW.organization_id::text
 OR NOT EXISTS(SELECT 1 FROM dictionary_entry e JOIN dictionary d ON d.id=e.dictionary_id WHERE e.id=(child->>'source_entry_id')::uuid
 AND d.code='acquisition_source' AND (e.retired_at IS NULL OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(b->'sources','[]'::jsonb)) x WHERE x=child))) THEN
 RAISE EXCEPTION 'Invalid acquisition source' USING ERRCODE='23514'; END IF; END LOOP;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(b->'eoiEvents','[]'::jsonb)) prior_event
 WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a->'eoiEvents') n WHERE n->>'id'=prior_event->>'id')) THEN
 RAISE EXCEPTION 'Historical EOI events cannot be removed' USING ERRCODE='23514'; END IF;
 FOR child IN SELECT value FROM jsonb_array_elements(a->'eoiEvents') LOOP
 SELECT value INTO old_child FROM jsonb_array_elements(coalesce(b->'eoiEvents','[]'::jsonb)) x WHERE x->>'id'=child->>'id';
 IF child->>'profile_id' IS DISTINCT FROM NEW.profile_id::text OR child->>'organization_id' IS DISTINCT FROM NEW.organization_id::text
 OR child->>'id' IS NULL OR child->>'sent_on' IS NULL OR (child->>'sent_on')::date NOT BETWEEN '0001-01-01'::date AND '9999-12-31'::date THEN
 RAISE EXCEPTION 'Invalid historical EOI scope/date' USING ERRCODE='23514'; END IF;
 IF old_child IS NULL THEN
 IF EXISTS(SELECT 1 FROM imbc_eoi_email_event WHERE id=(child->>'id')::uuid) THEN RAISE EXCEPTION 'EOI identity already belongs to established history' USING ERRCODE='23514'; END IF;
 IF (CASE WHEN migrating THEN child->>'source' IS DISTINCT FROM 'migration' OR child->>'recorded_by' IS NOT NULL
 ELSE child->>'source' IS DISTINCT FROM 'expert' OR child->>'recorded_by' IS DISTINCT FROM NEW.actor_id::text END)
 OR (child->>'created_at')::timestamptz IS DISTINCT FROM clock OR (child->>'updated_at')::timestamptz IS DISTINCT FROM clock THEN
 RAISE EXCEPTION 'Invalid new historical EOI provenance' USING ERRCODE='23514'; END IF;
 ELSE
 IF (child-ARRAY['sent_on','updated_at']) IS DISTINCT FROM (old_child-ARRAY['sent_on','updated_at'])
 OR (CASE WHEN child->>'sent_on'=old_child->>'sent_on' THEN child IS DISTINCT FROM old_child
 ELSE (child->>'updated_at')::timestamptz IS DISTINCT FROM clock OR clock<=(old_child->>'updated_at')::timestamptz END) THEN
 RAISE EXCEPTION 'Historical EOI correction changes provenance' USING ERRCODE='23514'; END IF;
 END IF; END LOOP;
 IF NEW.record_kind='product_context' THEN
 FOREACH field IN ARRAY ARRAY['programme_id','priority_id'] LOOP
 IF r->>field IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dictionary_entry e JOIN dictionary d ON d.id=e.dictionary_id
 WHERE e.id=(r->>field)::uuid AND d.code=CASE field WHEN 'programme_id' THEN 'programme' ELSE 'imbc_priority' END
 AND (e.retired_at IS NULL OR r->>field=b#>>ARRAY['row',field])) THEN
 RAISE EXCEPTION 'Invalid product-context dictionary' USING ERRCODE='23514'; END IF; END LOOP;
 NEW.before_programme_id=(b#>>'{row,programme_id}')::uuid; NEW.after_programme_id=(r->>'programme_id')::uuid;
 NEW.before_priority_id=(b#>>'{row,priority_id}')::uuid; NEW.after_priority_id=(r->>'priority_id')::uuid;
 ELSE
 NEW.before_programme_id=NULL; NEW.after_programme_id=NULL; NEW.before_priority_id=NULL; NEW.after_priority_id=NULL;
 END IF;
 IF entry.diff->'beforeView' IS DISTINCT FROM imbc_records_view(NEW.record_kind,b)
 OR entry.diff->'afterView' IS DISTINCT FROM imbc_records_view(NEW.record_kind,a) THEN
 RAISE EXCEPTION 'Immutable IMBC receipt differs from complete row' USING ERRCODE='23514'; END IF;
 NEW.before_record_hash=imbc_records_hash(b); NEW.after_record_hash=imbc_records_hash(a);
 RETURN NEW;
 END $$;
