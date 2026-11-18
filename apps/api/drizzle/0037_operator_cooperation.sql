-- Exact0008 GEN05 bootstrap adopts unique operator names case-insensitively. No guessed aliases/IDs.
DO $$ DECLARE code text;BEGIN
 IF (SELECT count(*) FROM organizations WHERE is_major_operator)>3 THEN RAISE EXCEPTION 'More than three major organisations require reconciliation' USING ERRCODE='23514',CONSTRAINT='major_operator_limit';END IF;
 IF NOT EXISTS(SELECT 1 FROM drizzle.__drizzle_migrations WHERE hash='d4a3ab8c6cf124ffff0034e4254bd2ad25913851bd007ad3481d4c6f0dc933c3') THEN RAISE EXCEPTION 'Exact GEN05 bootstrap provenance is required' USING ERRCODE='23514',CONSTRAINT='canonical_major_operator_bootstrap';END IF;
 FOREACH code IN ARRAY ARRAY['NCOC','TCO','KPO'] LOOP
  IF (SELECT count(*) FROM organizations WHERE type='operator' AND lower(name)=lower(code))<>1 OR (SELECT count(*) FROM organizations WHERE type='operator' AND lower(btrim(name))=lower(code))<>1 THEN RAISE EXCEPTION 'Missing or ambiguous canonical operator needs reconciliation' USING ERRCODE='23514',CONSTRAINT='canonical_major_operator_bootstrap';END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM organizations WHERE is_major_operator AND (type<>'operator' OR lower(name) NOT IN('ncoc','tco','kpo'))) THEN RAISE EXCEPTION 'Noncanonical major operator requires reconciliation' USING ERRCODE='23514',CONSTRAINT='major_operator_not_canonical';END IF;
END $$;
--> statement-breakpoint
CREATE TABLE "canonical_major_operator" (
	"code" text PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"bootstrap_sql_sha256" text NOT NULL,
	"source_revision" text NOT NULL,
	"bound_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canonical_major_operator_code_ck" CHECK ("canonical_major_operator"."code" in ('NCOC','TCO','KPO')),
	CONSTRAINT "canonical_major_operator_source_ck" CHECK ("canonical_major_operator"."bootstrap_sql_sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "major_operator_set_guard" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "major_operator_singleton_ck" CHECK ("major_operator_set_guard"."singleton")
);
--> statement-breakpoint
CREATE TABLE "works_with_mark" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"manufacturer_organization_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"requested" boolean NOT NULL,
	"confirmed" boolean,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"requested_by" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"decision" "mark_state" NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "works_with_decision_ck" CHECK (("works_with_mark"."decision"='waiting' and "works_with_mark"."decided_by" is null and "works_with_mark"."decided_at" is null and "works_with_mark"."updated_at"="works_with_mark"."requested_at") or ("works_with_mark"."decision" in ('validated','rejected') and "works_with_mark"."decided_by" is not null and "works_with_mark"."decided_at" is not null and "works_with_mark"."updated_at"="works_with_mark"."decided_at" and "works_with_mark"."decided_at">"works_with_mark"."requested_at")),
	CONSTRAINT "works_with_confirmed_ck" CHECK ("works_with_mark"."decision"<>'validated' or "works_with_mark"."confirmed" is not distinct from "works_with_mark"."requested")
);
--> statement-breakpoint
CREATE TABLE "works_with_mark_change" (
	"id" uuid PRIMARY KEY NOT NULL,
	"mark_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"manufacturer_organization_id" uuid NOT NULL,
	"operator_organization_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"action" text NOT NULL,
	"idempotency_key" uuid NOT NULL,
	"request_fingerprint" text NOT NULL,
	"transaction_id" text DEFAULT pg_current_xact_id()::text NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	"before_record" jsonb,
	"after_record" jsonb NOT NULL,
	"response_receipt" jsonb NOT NULL,
	"before_hash" text,
	"after_hash" text NOT NULL,
	"response_hash" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "works_with_change_action_ck" CHECK ("works_with_mark_change"."action" in ('works_with.requested','works_with.decided')),
	CONSTRAINT "works_with_change_fingerprint_ck" CHECK ("works_with_mark_change"."request_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "works_with_change_before_ck" CHECK (("works_with_mark_change"."before_record" is null)=("works_with_mark_change"."before_hash" is null))
);
--> statement-breakpoint
ALTER TABLE "canonical_major_operator" ADD CONSTRAINT "canonical_major_operator_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works_with_mark" ADD CONSTRAINT "works_with_mark_operator_organization_id_organizations_id_fk" FOREIGN KEY ("operator_organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works_with_mark" ADD CONSTRAINT "works_with_mark_created_by_user_accounts_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works_with_mark" ADD CONSTRAINT "works_with_mark_requested_by_user_accounts_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works_with_mark" ADD CONSTRAINT "works_with_mark_decided_by_user_accounts_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works_with_mark" ADD CONSTRAINT "works_with_manufacturer_scope_fk" FOREIGN KEY ("profile_id","manufacturer_organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works_with_mark_change" ADD CONSTRAINT "works_with_mark_change_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "works_with_mark_change" ADD CONSTRAINT "works_with_mark_change_audit_entry_id_audit_entries_id_fk" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "works_with_mark_scope_uq" ON "works_with_mark" USING btree ("id","profile_id","manufacturer_organization_id","operator_organization_id");--> statement-breakpoint
ALTER TABLE "works_with_mark_change" ADD CONSTRAINT "works_with_change_scope_fk" FOREIGN KEY ("mark_id","profile_id","manufacturer_organization_id","operator_organization_id") REFERENCES "public"."works_with_mark"("id","profile_id","manufacturer_organization_id","operator_organization_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "canonical_major_operator_organization_uq" ON "canonical_major_operator" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "works_with_mark_owner_profile_uq" ON "works_with_mark" USING btree ("operator_organization_id","profile_id");--> statement-breakpoint

CREATE UNIQUE INDEX "works_with_mark_request_uq" ON "works_with_mark" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "works_with_mark_list_idx" ON "works_with_mark" USING btree ("profile_id","updated_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "works_with_change_actor_key_uq" ON "works_with_mark_change" USING btree ("actor_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "works_with_change_mark_transaction_uq" ON "works_with_mark_change" USING btree ("mark_id","transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "works_with_change_audit_uq" ON "works_with_mark_change" USING btree ("audit_entry_id");--> statement-breakpoint
CREATE INDEX "works_with_change_history_idx" ON "works_with_mark_change" USING btree ("profile_id","mark_id","recorded_at","id");
--> statement-breakpoint
INSERT INTO canonical_major_operator(code,organization_id,bootstrap_sql_sha256,source_revision)
 SELECT v.code,o.id,'d4a3ab8c6cf124ffff0034e4254bd2ad25913851bd007ad3481d4c6f0dc933c3','073fe16c097293c17474002438a35b0e6116c1f1' FROM(VALUES('NCOC'),('TCO'),('KPO'))v(code) JOIN organizations o ON o.type='operator'AND lower(o.name)=lower(v.code);
--> statement-breakpoint
ALTER TABLE works_with_mark_change ALTER CONSTRAINT works_with_change_scope_fk DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION works_with_row_hash(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN NULL ELSE encode(sha256(convert_to(value::text,'UTF8')),'hex') END $$;
--> statement-breakpoint
CREATE FUNCTION works_with_native_row(value jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN 'null'::jsonb ELSE to_jsonb(r) END FROM jsonb_populate_record(null::works_with_mark,coalesce(nullif(value,'null'::jsonb),'{}'::jsonb))r $$;
--> statement-breakpoint
CREATE FUNCTION works_with_view(value jsonb,staff boolean) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT CASE WHEN value IS NULL OR value='null'::jsonb THEN 'null'::jsonb ELSE
jsonb_build_object('id',r.id,'profileId',r.profile_id,'operatorOrganizationId',r.operator_organization_id,'requestId',r.request_id,'requested',r.requested,'confirmed',r.confirmed,'pending',r.decision='waiting','requestedBy',r.requested_by,'requestedByName',a.full_name,'requestedAt',to_char(r.requested_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'updatedAt',to_char(r.updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
||case when staff then jsonb_build_object('operatorOrganizationName',o.name,'decision',r.decision,'decidedBy',r.decided_by,'decidedByName',d.full_name,'decidedAt',case when r.decided_at is null then null else to_char(r.decided_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') end) else '{}'::jsonb end END
FROM jsonb_populate_record(null::works_with_mark,coalesce(nullif(value,'null'::jsonb),'{}'::jsonb))r LEFT JOIN organizations o ON o.id=r.operator_organization_id LEFT JOIN user_accounts a ON a.id=r.requested_by LEFT JOIN user_accounts d ON d.id=r.decided_by $$;
--> statement-breakpoint
CREATE FUNCTION works_with_major_count(target uuid) RETURNS integer LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT count(*)::integer FROM works_with_mark m JOIN canonical_major_operator c ON c.organization_id=m.operator_organization_id JOIN organizations o ON o.id=m.operator_organization_id AND o.type='operator' AND o.is_major_operator WHERE m.profile_id=target AND m.confirmed IS TRUE $$;
--> statement-breakpoint
CREATE FUNCTION works_with_assert_actor(actor uuid,owner uuid,target_profile uuid,target_org uuid,operation text) RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE actual record;action_name text;class_name text;condition_name text;
BEGIN
 SELECT a.role,a.state,a.organization_id,o.type INTO actual FROM user_accounts a JOIN organizations o ON o.id=a.organization_id
 WHERE a.id=actor FOR NO KEY UPDATE OF a FOR SHARE OF o;
 IF NOT FOUND OR actual.state<>'active' THEN RAISE EXCEPTION 'Cooperation current actor refused' USING ERRCODE='23514'; END IF;
 IF operation='works_with.requested' THEN
  IF actual.role<>'operator' OR actual.type<>'operator' OR actual.organization_id IS DISTINCT FROM owner
  THEN RAISE EXCEPTION 'Cooperation current owner refused' USING ERRCODE='23514'; END IF;
  action_name='operator_marks.write';class_name='d_operator';condition_name='owner';
 ELSIF operation='works_with.decided' THEN
  IF actual.role<>'expert' OR actual.type<>'imbc' THEN RAISE EXCEPTION 'Cooperation current expert refused' USING ERRCODE='23514'; END IF;
  action_name='works_with.validate';class_name='c_imbc';condition_name='none';
 ELSE RAISE EXCEPTION 'Unknown visit operation' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM policy_rule WHERE role=actual.role AND action=action_name AND data_class::text=class_name AND condition=condition_name AND effect='allow')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role=actual.role AND action=action_name AND data_class::text=class_name AND (effect='deny' OR condition<>condition_name))
 THEN RAISE EXCEPTION 'Cooperation current policy refused' USING ERRCODE='23514'; END IF;
 PERFORM 1 FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
 WHERE p.id=target_profile AND p.organization_id=target_org FOR NO KEY UPDATE OF p;
 IF NOT FOUND THEN RAISE EXCEPTION 'Cooperation manufacturer scope refused' USING ERRCODE='23514'; END IF;
 IF operation='works_with.requested' AND (
 NOT EXISTS(SELECT 1 FROM policy_rule WHERE role='operator' AND action='catalog.search' AND data_class='a_register' AND condition='visible_profile' AND effect='allow')
 OR EXISTS(SELECT 1 FROM policy_rule WHERE role='operator' AND action='catalog.search' AND data_class='a_register' AND (effect='deny' OR condition<>'visible_profile'))
 OR NOT operator_note_visible_profile(target_profile,target_org))
 THEN RAISE EXCEPTION 'Cooperation current visible company refused' USING ERRCODE='23514'; END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION works_with_seal() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE entry record;actual_before jsonb;before_state jsonb;after_state jsonb;r works_with_mark%ROWTYPE;
BEGIN
 PERFORM works_with_assert_actor(NEW.actor_id,NEW.operator_organization_id,NEW.profile_id,NEW.manufacturer_organization_id,NEW.action);
 SELECT a.*,a.xmin::text AS insert_xid INTO entry FROM audit_entries a WHERE a.id=NEW.audit_entry_id;
 IF NOT FOUND OR entry.user_id IS DISTINCT FROM NEW.actor_id OR entry.organization_id IS DISTINCT FROM NEW.operator_organization_id OR entry.object_type IS DISTINCT FROM 'works_with' OR entry.object_id IS DISTINCT FROM NEW.mark_id::text OR entry.outcome IS DISTINCT FROM 'ok' OR entry.action IS DISTINCT FROM NEW.action OR entry.diff->>'operationId' IS DISTINCT FROM NEW.id::text OR entry.diff#>>'{actor,type}' IS DISTINCT FROM 'user' OR entry.diff#>>'{actor,id}' IS DISTINCT FROM NEW.actor_id::text OR entry.diff->>'requestFingerprint' IS DISTINCT FROM NEW.request_fingerprint OR NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text OR entry.insert_xid::numeric IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296) THEN RAISE EXCEPTION 'Cooperation transaction audit mismatch' USING ERRCODE='23514'; END IF;
 SELECT works_with_native_row(to_jsonb(m)) INTO actual_before FROM works_with_mark m WHERE m.id=NEW.mark_id AND m.profile_id=NEW.profile_id AND m.manufacturer_organization_id=NEW.manufacturer_organization_id AND m.operator_organization_id=NEW.operator_organization_id FOR NO KEY UPDATE;
 before_state=entry.diff->'before';after_state=entry.diff->'after';
 IF before_state IS DISTINCT FROM coalesce(actual_before,'null'::jsonb) OR coalesce(NEW.before_record,'null'::jsonb) IS DISTINCT FROM before_state OR jsonb_typeof(after_state) IS DISTINCT FROM 'object' OR NEW.after_record IS DISTINCT FROM after_state OR works_with_native_row(after_state) IS DISTINCT FROM after_state THEN RAISE EXCEPTION 'Cooperation complete native facts mismatch' USING ERRCODE='23514'; END IF;
 r=jsonb_populate_record(null::works_with_mark,after_state);
 IF r.id IS DISTINCT FROM NEW.mark_id OR r.profile_id IS DISTINCT FROM NEW.profile_id OR r.manufacturer_organization_id IS DISTINCT FROM NEW.manufacturer_organization_id OR r.operator_organization_id IS DISTINCT FROM NEW.operator_organization_id OR r.request_id IS NULL OR r.requested IS NULL OR r.created_by IS NULL OR r.created_at IS NULL OR r.requested_by IS NULL OR r.requested_at IS NULL OR r.updated_at IS DISTINCT FROM entry.at OR r.updated_at IS DISTINCT FROM NEW.recorded_at OR r.updated_at<transaction_timestamp() OR r.updated_at>clock_timestamp() THEN RAISE EXCEPTION 'Cooperation scope/clock mismatch' USING ERRCODE='23514'; END IF;
 IF NEW.action='works_with.requested' THEN
  IF r.requested_by IS DISTINCT FROM NEW.actor_id OR r.requested_at IS DISTINCT FROM r.updated_at OR r.decision IS DISTINCT FROM 'waiting' OR r.decided_by IS NOT NULL OR r.decided_at IS NOT NULL THEN RAISE EXCEPTION 'Cooperation request author mismatch' USING ERRCODE='23514'; END IF;
  IF actual_before IS NULL THEN
   IF r.created_by IS DISTINCT FROM NEW.actor_id OR r.created_at IS DISTINCT FROM r.updated_at OR r.confirmed IS NOT NULL THEN RAISE EXCEPTION 'Cooperation initial state mismatch' USING ERRCODE='23514'; END IF;
  ELSE
   IF r.updated_at<=(actual_before->>'updated_at')::timestamptz OR r.request_id IS NOT DISTINCT FROM (actual_before->>'request_id')::uuid OR after_state-'request_id'-'requested'-'requested_by'-'requested_at'-'updated_at'-'decision'-'decided_by'-'decided_at' IS DISTINCT FROM actual_before-'request_id'-'requested'-'requested_by'-'requested_at'-'updated_at'-'decision'-'decided_by'-'decided_at' THEN RAISE EXCEPTION 'Cooperation request overwrote accepted/creation evidence' USING ERRCODE='23514'; END IF;
  END IF;
 ELSIF NEW.action='works_with.decided' THEN
  IF actual_before IS NULL OR r.decision NOT IN('validated','rejected') OR r.decided_by IS DISTINCT FROM NEW.actor_id OR r.decided_at IS DISTINCT FROM r.updated_at OR r.updated_at<=(actual_before->>'updated_at')::timestamptz OR after_state-'confirmed'-'updated_at'-'decision'-'decided_by'-'decided_at' IS DISTINCT FROM actual_before-'confirmed'-'updated_at'-'decision'-'decided_by'-'decided_at' OR r.confirmed IS DISTINCT FROM (CASE WHEN r.decision='validated' THEN r.requested ELSE (actual_before->>'confirmed')::boolean END) THEN RAISE EXCEPTION 'Cooperation exact request/verdict mismatch' USING ERRCODE='23514'; END IF;
 ELSE RAISE EXCEPTION 'Unknown cooperation operation' USING ERRCODE='23514'; END IF;
 IF entry.diff->'beforeView' IS DISTINCT FROM works_with_view(before_state,true) OR entry.diff->'afterView' IS DISTINCT FROM works_with_view(after_state,true) OR NEW.response_receipt IS DISTINCT FROM works_with_view(after_state,NEW.action='works_with.decided') THEN RAISE EXCEPTION 'Cooperation immutable receipt mismatch' USING ERRCODE='23514'; END IF;
 NEW.before_hash=works_with_row_hash(before_state);NEW.after_hash=works_with_row_hash(after_state);NEW.response_hash=works_with_row_hash(NEW.response_receipt);RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER works_with_change_seal BEFORE INSERT ON works_with_mark_change FOR EACH ROW EXECUTE FUNCTION works_with_seal();
--> statement-breakpoint
CREATE FUNCTION works_with_row_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE operation works_with_mark_change%ROWTYPE;before_state jsonb;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Cooperation evidence cannot be deleted' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN before_state=works_with_native_row(to_jsonb(OLD)); END IF;
 SELECT * INTO operation FROM works_with_mark_change WHERE id=nullif(current_setting('imbc.works_with_operation_id',true),'')::uuid AND mark_id=NEW.id AND profile_id=NEW.profile_id AND manufacturer_organization_id=NEW.manufacturer_organization_id AND operator_organization_id=NEW.operator_organization_id AND transaction_id=pg_current_xact_id()::text;
 IF NOT FOUND OR works_with_row_hash(before_state) IS DISTINCT FROM operation.before_hash OR works_with_row_hash(works_with_native_row(to_jsonb(NEW))) IS DISTINCT FROM operation.after_hash THEN RAISE EXCEPTION 'Cooperation row lacks sealed operation' USING ERRCODE='23514'; END IF;RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER works_with_row_guard BEFORE INSERT OR UPDATE OR DELETE ON works_with_mark FOR EACH ROW EXECUTE FUNCTION works_with_row_guard();
--> statement-breakpoint
CREATE FUNCTION works_with_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ DECLARE actual jsonb;
BEGIN SELECT works_with_native_row(to_jsonb(m)) INTO actual FROM works_with_mark m WHERE m.id=NEW.mark_id AND m.profile_id=NEW.profile_id AND m.manufacturer_organization_id=NEW.manufacturer_organization_id AND m.operator_organization_id=NEW.operator_organization_id;
 IF NEW.transaction_id IS DISTINCT FROM pg_current_xact_id()::text OR works_with_row_hash(actual) IS DISTINCT FROM NEW.after_hash THEN RAISE EXCEPTION 'Cooperation final row mismatch' USING ERRCODE='23514'; END IF;RETURN NULL;END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER works_with_change_complete AFTER INSERT ON works_with_mark_change DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION works_with_complete();
--> statement-breakpoint
CREATE FUNCTION works_with_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN RAISE EXCEPTION 'Cooperation history immutable' USING ERRCODE='23514'; END $$;
--> statement-breakpoint
CREATE TRIGGER works_with_change_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON works_with_mark_change FOR EACH STATEMENT EXECUTE FUNCTION works_with_append_only();
--> statement-breakpoint
CREATE TRIGGER works_with_no_truncate BEFORE TRUNCATE ON works_with_mark FOR EACH STATEMENT EXECUTE FUNCTION works_with_append_only();
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_row_hash(jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_native_row(jsonb) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_view(jsonb,boolean) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_major_count(uuid) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_assert_actor(uuid,uuid,uuid,uuid,text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_seal() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_row_guard() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_complete() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION works_with_append_only() FROM PUBLIC;
--> statement-breakpoint
INSERT INTO major_operator_set_guard(singleton,revision) VALUES(true,0);
--> statement-breakpoint
CREATE FUNCTION major_operator_guard_row() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF pg_trigger_depth()<>2 OR TG_OP<>'UPDATE' OR NEW.singleton IS DISTINCT FROM OLD.singleton OR NEW.revision<>OLD.revision+1 THEN RAISE EXCEPTION 'Major set guard is private' USING ERRCODE='23514'; END IF;RETURN NEW;END $$;
--> statement-breakpoint
CREATE TRIGGER major_operator_guard_private BEFORE INSERT OR UPDATE OR DELETE ON major_operator_set_guard FOR EACH ROW EXECUTE FUNCTION major_operator_guard_row();
--> statement-breakpoint
CREATE TRIGGER major_operator_guard_no_truncate BEFORE TRUNCATE ON major_operator_set_guard FOR EACH STATEMENT EXECUTE FUNCTION works_with_append_only();
--> statement-breakpoint
CREATE FUNCTION lock_major_operator_set() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF pg_trigger_depth()=0 THEN PERFORM singleton FROM major_operator_set_guard WHERE singleton FOR UPDATE;
 ELSE UPDATE major_operator_set_guard SET revision=revision+1 WHERE singleton; END IF;
 IF NOT FOUND THEN RAISE EXCEPTION 'Major set serialization unavailable' USING ERRCODE='23514';END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION major_operator_statement_lock() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN PERFORM lock_major_operator_set();RETURN NULL;END $$;
--> statement-breakpoint
CREATE FUNCTION major_operator_statement_check() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM organizations o WHERE o.is_major_operator AND NOT EXISTS(SELECT 1 FROM canonical_major_operator c WHERE c.organization_id=o.id)) OR EXISTS(SELECT 1 FROM canonical_major_operator c JOIN organizations o ON o.id=c.organization_id WHERE o.type<>'operator') THEN RAISE EXCEPTION 'Only canonical NCOC/TCO/KPO identities may be major operators' USING ERRCODE='23514',CONSTRAINT='major_operator_not_canonical';END IF;
 IF EXISTS(SELECT 1 FROM organizations o JOIN canonical_major_operator c ON lower(btrim(o.name))=lower(c.code) WHERE o.type='operator' AND o.id<>c.organization_id) THEN RAISE EXCEPTION 'Reserved canonical name cannot replace identity' USING ERRCODE='23514',CONSTRAINT='canonical_major_operator_alias';END IF;
 IF (SELECT count(*) FROM organizations WHERE is_major_operator)>3 THEN RAISE EXCEPTION 'At most three major organisations' USING ERRCODE='23514',CONSTRAINT='major_operator_limit';END IF;RETURN NULL;END $$;
--> statement-breakpoint
CREATE TRIGGER major_operator_serialize BEFORE INSERT OR UPDATE OR DELETE ON organizations FOR EACH STATEMENT EXECUTE FUNCTION major_operator_statement_lock();
--> statement-breakpoint
CREATE TRIGGER major_operator_limit AFTER INSERT OR UPDATE OR DELETE ON organizations FOR EACH STATEMENT EXECUTE FUNCTION major_operator_statement_check();
--> statement-breakpoint
REVOKE ALL ON major_operator_set_guard FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION lock_major_operator_set() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION major_operator_guard_row() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION major_operator_statement_lock() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION major_operator_statement_check() FROM PUBLIC;

--> statement-breakpoint
CREATE TRIGGER canonical_major_operator_immutable BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON canonical_major_operator FOR EACH STATEMENT EXECUTE FUNCTION works_with_append_only();
--> statement-breakpoint
REVOKE ALL ON canonical_major_operator FROM PUBLIC;
