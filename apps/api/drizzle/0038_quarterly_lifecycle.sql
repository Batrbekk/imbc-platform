-- Preserve ambiguous legacy deadlines: a date alone cannot prove rule, quarter or complete SMTP fanout.
LOCK TABLE manufacturer_profile IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM manufacturer_profile WHERE final_notice_due_at IS NOT NULL) THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_deadline_reconciliation_required',
   HINT='Read-only inventory and exact immutable NOT12/15 complete sent evidence are required; do not clear or infer the old deadline.';
 END IF;
END $$;
-- Stage7 expand candidate. Reserved0038 requires accepted Source0037 before production journal integration.
-- Historical0–36 remain byte-exact; no fabricated historical delivery facts.
CREATE FUNCTION quarterly_clock() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path=pg_catalog AS $$ SELECT clock_timestamp() $$;
CREATE FUNCTION quarterly_today() RETURNS date LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT (public.quarterly_clock() AT TIME ZONE 'Asia/Almaty')::date $$;
CREATE FUNCTION quarterly_date(anchor date, quarter_index integer) RETURNS date LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT (date_trunc('month',anchor::timestamp)+make_interval(months=>quarter_index*3)
 + (least(extract(day from anchor)::integer,extract(day from (date_trunc('month',anchor::timestamp)+make_interval(months=>quarter_index*3+1)-interval '1 day'))::integer)-1)*interval '1 day')::date $$;
-- Private delivery batching is separate from each immutable generation/threshold fact (NOT30).
-- Exact Drizzle-generated table/constraint layout; native pointer FK additionally defers to the final candidate snapshot.
CREATE TABLE "activity_snapshot" (
	"id" uuid PRIMARY KEY NOT NULL,
	"period" "snapshot_period" NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"new_registrations" integer NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "activity_snapshot_period_period_start_key" UNIQUE("period","period_start"),
	CONSTRAINT "activity_snapshot_audit_entry_id_key" UNIQUE("audit_entry_id"),
	CONSTRAINT "activity_snapshot_new_registrations_check" CHECK ("activity_snapshot"."new_registrations">=0),
	CONSTRAINT "activity_snapshot_check" CHECK ("activity_snapshot"."period_end">="activity_snapshot"."period_start")
);

CREATE TABLE "activity_snapshot_count" (
	"id" uuid PRIMARY KEY NOT NULL,
	"activity_snapshot_id" uuid NOT NULL,
	"dimension" text NOT NULL,
	"dimension_key" text NOT NULL,
	"manufacturer_count" integer NOT NULL,
	CONSTRAINT "activity_snapshot_count_activity_snapshot_id_dime_4d9d441d4e" UNIQUE("activity_snapshot_id","dimension","dimension_key"),
	CONSTRAINT "activity_snapshot_count_dimension_check" CHECK ("activity_snapshot_count"."dimension" in('profile_status','update_status','region','commodity_group')),
	CONSTRAINT "activity_snapshot_count_manufacturer_count_check" CHECK ("activity_snapshot_count"."manufacturer_count">=0)
);

CREATE TABLE "certificate_expiry_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"batch_id" uuid NOT NULL,
	"local_day" date NOT NULL,
	"recipient_key" text NOT NULL,
	"dispatch_token" uuid NOT NULL,
	"disposition" text NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "certificate_expiry_attempt_disposition_check" CHECK ("certificate_expiry_attempt"."disposition" in('started','accepted','rejected','uncertain','cancelled'))
);

CREATE TABLE "certificate_expiry_batch" (
	"id" uuid PRIMARY KEY NOT NULL,
	"local_day" date NOT NULL,
	"recipient_key" text NOT NULL,
	"snapshots" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "certificate_expiry_batch_snapshots_check" CHECK (jsonb_typeof("certificate_expiry_batch"."snapshots")='array')
);

CREATE TABLE "certificate_expiry_delivery" (
	"id" uuid PRIMARY KEY NOT NULL,
	"local_day" date NOT NULL,
	"recipient_key" text NOT NULL,
	"schedule_id" uuid NOT NULL,
	"threshold_days" integer NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "certificate_expiry_delivery_local_day_recipient_k_4e02aeb282" UNIQUE("local_day","recipient_key","schedule_id","threshold_days"),
	CONSTRAINT "certificate_expiry_delivery_threshold_days_check" CHECK ("certificate_expiry_delivery"."threshold_days" in(60,30,7,0))
);

CREATE TABLE "certificate_expiry_notice" (
	"id" uuid PRIMARY KEY NOT NULL,
	"schedule_id" uuid NOT NULL,
	"threshold_days" integer NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "certificate_expiry_notice_schedule_id_threshold_days_key" UNIQUE("schedule_id","threshold_days"),
	CONSTRAINT "certificate_expiry_notice_threshold_days_check" CHECK ("certificate_expiry_notice"."threshold_days" in(60,30,7,0))
);

CREATE TABLE "certificate_expiry_schedule" (
	"id" uuid PRIMARY KEY NOT NULL,
	"certificate_identity_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"state" text NOT NULL,
	"file_object_id" uuid,
	"file_version_id" uuid,
	"expires_on" date,
	"created_at" timestamp with time zone NOT NULL,
	"created_by" uuid,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "certificate_expiry_schedule_certificate_identity__3ff9e5bdf3" UNIQUE("certificate_identity_id","generation"),
	CONSTRAINT "certificate_expiry_schedule_id_certificate_identi_cf4199269c" UNIQUE("id","certificate_identity_id","organization_id"),
	CONSTRAINT "certificate_expiry_schedule_audit_entry_id_key" UNIQUE("audit_entry_id"),
	CONSTRAINT "certificate_expiry_schedule_generation_check" CHECK ("certificate_expiry_schedule"."generation">0),
	CONSTRAINT "certificate_expiry_schedule_state_check" CHECK ("certificate_expiry_schedule"."state" in('active','stopped')),
	CONSTRAINT "certificate_expiry_schedule_check" CHECK (("certificate_expiry_schedule"."file_object_id" is null)=("certificate_expiry_schedule"."file_version_id" is null)),
	CONSTRAINT "certificate_expiry_schedule_check1" CHECK ("certificate_expiry_schedule"."state"<>'active' or "certificate_expiry_schedule"."expires_on" is not null)
);

CREATE TABLE "profile_update_status" (
	"profile_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"state" "update_status" DEFAULT 'active' NOT NULL,
	"anchor_on" date NOT NULL,
	"current_quarter_on" date NOT NULL,
	"missed_quarters" integer DEFAULT 0 NOT NULL,
	"response_due_on" date,
	"outdated_by_certificate" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"generation" bigint DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"quarter_index" integer DEFAULT 1 NOT NULL,
	"response_kind" text,
	"response_quarter_on" date,
	CONSTRAINT "profile_update_status_check" CHECK ("profile_update_status"."generation">0 and "profile_update_status"."version">0 and "profile_update_status"."quarter_index">0 and "profile_update_status"."missed_quarters">=0),
	CONSTRAINT "profile_update_status_check1" CHECK ("profile_update_status"."current_quarter_on"=quarterly_date("profile_update_status"."anchor_on","profile_update_status"."quarter_index")),
	CONSTRAINT "profile_update_status_check2" CHECK (("profile_update_status"."response_due_on" is null)=("profile_update_status"."response_kind" is null) and ("profile_update_status"."response_due_on" is null)=("profile_update_status"."response_quarter_on" is null)),
	CONSTRAINT "profile_update_status_response_kind_check" CHECK ("profile_update_status"."response_kind" is null or "profile_update_status"."response_kind" in('quarter_notice','second_notice')),
	CONSTRAINT "profile_update_status_check3" CHECK (not "profile_update_status"."outdated_by_certificate" or "profile_update_status"."state"='outdated')
);

CREATE TABLE "quarterly_mail_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"outbox_id" uuid NOT NULL,
	"recipient_key" text NOT NULL,
	"attempted_at" timestamp with time zone NOT NULL,
	"local_day" date NOT NULL,
	"accepted_at" timestamp with time zone,
	"disposition" text DEFAULT 'reserved' NOT NULL,
	"dispatch_token" uuid,
	CONSTRAINT "quarterly_mail_attempt_check" CHECK ("quarterly_mail_attempt"."local_day"=("quarterly_mail_attempt"."attempted_at" at time zone 'Asia/Almaty')::date),
	CONSTRAINT "quarterly_mail_attempt_disposition_check" CHECK ("quarterly_mail_attempt"."disposition" in('reserved','started','accepted','rejected','uncertain','cancelled'))
);

CREATE TABLE "quarterly_notice_outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"profile_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"generation" bigint NOT NULL,
	"quarter_on" date NOT NULL,
	"kind" text NOT NULL,
	"due_on" date NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "quarterly_notice_outbox_profile_id_generation_qua_2fc3a91cbd" UNIQUE("profile_id","generation","quarter_on","kind"),
	CONSTRAINT "quarterly_notice_outbox_kind_check" CHECK ("quarterly_notice_outbox"."kind" in('quarter_notice','second_notice','unresponsive_notice')),
	CONSTRAINT "quarterly_notice_outbox_state_check" CHECK ("quarterly_notice_outbox"."state" in('pending','sent','obsolete','no_recipients'))
);

CREATE TABLE "quarterly_review_applied" (
	"assignment_id" uuid PRIMARY KEY NOT NULL,
	"applied_at" timestamp with time zone NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "quarterly_review_applied_audit_entry_id_key" UNIQUE("audit_entry_id")
);

CREATE TABLE "quarterly_review_decision_applied" (
	"decision_id" uuid PRIMARY KEY NOT NULL,
	"assignment_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"applied_at" timestamp with time zone NOT NULL,
	"audit_entry_id" uuid NOT NULL
);

CREATE TABLE "update_confirmation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"profile_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"section_kind" "section_kind",
	"confirmed_by" uuid NOT NULL,
	"confirmed_at" timestamp with time zone NOT NULL,
	"generation" bigint NOT NULL,
	"operation_key" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"before_record" jsonb NOT NULL,
	"after_record" jsonb NOT NULL,
	"receipt" jsonb NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "update_confirmation_confirmed_by_operation_key_key" UNIQUE("confirmed_by","operation_key"),
	CONSTRAINT "update_confirmation_audit_entry_id_key" UNIQUE("audit_entry_id"),
	CONSTRAINT "update_confirmation_kind_check" CHECK ("update_confirmation"."kind" in('quarter','section')),
	CONSTRAINT "update_confirmation_check" CHECK (("update_confirmation"."kind"='section')=("update_confirmation"."section_kind" is not null)),
	CONSTRAINT "update_confirmation_fingerprint_check" CHECK ("update_confirmation"."fingerprint"~'^[a-f0-9]{64}$')
);

CREATE TABLE "update_status_event" (
	"id" uuid PRIMARY KEY NOT NULL,
	"profile_id" uuid NOT NULL,
	"organization_id" uuid NOT NULL,
	"quarter_on" date NOT NULL,
	"kind" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"generation" bigint NOT NULL,
	"audit_entry_id" uuid NOT NULL,
	CONSTRAINT "update_status_event_profile_id_quarter_on_kind_key" UNIQUE("profile_id","quarter_on","kind"),
	CONSTRAINT "update_status_event_audit_entry_id_key" UNIQUE("audit_entry_id"),
	CONSTRAINT "update_status_event_kind_check" CHECK ("update_status_event"."kind" in('quarter_notice','second_notice','unresponsive_notice'))
);

ALTER TABLE "certificate_identity" DROP CONSTRAINT "certificate_identity_schedule_reserved_ck";
ALTER TABLE "activity_snapshot" ADD CONSTRAINT "activity_snapshot_audit_entry_id_fkey" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "activity_snapshot_count" ADD CONSTRAINT "activity_snapshot_count_activity_snapshot_id_fkey" FOREIGN KEY ("activity_snapshot_id") REFERENCES "public"."activity_snapshot"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "certificate_expiry_attempt" ADD CONSTRAINT "certificate_expiry_attempt_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "public"."certificate_expiry_batch"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "certificate_expiry_delivery" ADD CONSTRAINT "certificate_expiry_delivery_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "public"."certificate_expiry_schedule"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "certificate_expiry_notice" ADD CONSTRAINT "certificate_expiry_notice_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "public"."certificate_expiry_schedule"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "certificate_expiry_schedule" ADD CONSTRAINT "certificate_expiry_schedule_certificate_identity__7968027951" FOREIGN KEY ("certificate_identity_id","organization_id") REFERENCES "public"."certificate_identity"("id","organization_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "certificate_expiry_schedule" ADD CONSTRAINT "certificate_expiry_schedule_file_object_id_organization_id_fkey" FOREIGN KEY ("file_object_id","organization_id") REFERENCES "public"."file_object"("id","organization_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "certificate_expiry_schedule" ADD CONSTRAINT "certificate_expiry_schedule_file_version_id_file_object_id_fkey" FOREIGN KEY ("file_version_id","file_object_id") REFERENCES "public"."file_version"("id","file_object_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "certificate_expiry_schedule" ADD CONSTRAINT "certificate_expiry_schedule_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "certificate_expiry_schedule" ADD CONSTRAINT "certificate_expiry_schedule_audit_entry_id_fkey" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "profile_update_status" ADD CONSTRAINT "profile_update_status_profile_id_organization_id_fkey" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "quarterly_mail_attempt" ADD CONSTRAINT "quarterly_mail_attempt_outbox_id_fkey" FOREIGN KEY ("outbox_id") REFERENCES "public"."quarterly_notice_outbox"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "quarterly_notice_outbox" ADD CONSTRAINT "quarterly_notice_outbox_profile_id_organization_id_fkey" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "quarterly_review_applied" ADD CONSTRAINT "quarterly_review_applied_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "public"."review_assignment"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "quarterly_review_applied" ADD CONSTRAINT "quarterly_review_applied_audit_entry_id_fkey" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "quarterly_review_decision_applied" ADD CONSTRAINT "quarterly_review_decision_applied_decision_id_fkey" FOREIGN KEY ("decision_id") REFERENCES "public"."review_decision"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "quarterly_review_decision_applied" ADD CONSTRAINT "quarterly_review_decision_applied_assignment_id_fkey" FOREIGN KEY ("assignment_id") REFERENCES "public"."review_assignment"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "quarterly_review_decision_applied" ADD CONSTRAINT "quarterly_review_decision_applied_profile_id_orga_0a3806cbdd" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "quarterly_review_decision_applied" ADD CONSTRAINT "quarterly_review_decision_applied_audit_entry_id_fkey" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "update_confirmation" ADD CONSTRAINT "update_confirmation_profile_id_organization_id_fkey" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "update_confirmation" ADD CONSTRAINT "update_confirmation_confirmed_by_fkey" FOREIGN KEY ("confirmed_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "update_confirmation" ADD CONSTRAINT "update_confirmation_audit_entry_id_fkey" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "update_status_event" ADD CONSTRAINT "update_status_event_profile_id_organization_id_fkey" FOREIGN KEY ("profile_id","organization_id") REFERENCES "public"."manufacturer_profile"("id","organization_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "update_status_event" ADD CONSTRAINT "update_status_event_audit_entry_id_fkey" FOREIGN KEY ("audit_entry_id") REFERENCES "public"."audit_entries"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "certificate_expiry_attempt_live_uq" ON "certificate_expiry_attempt" USING btree ("local_day","recipient_key") WHERE "certificate_expiry_attempt"."disposition" in('started','accepted','uncertain');
CREATE INDEX "quarterly_mail_attempt_day_idx" ON "quarterly_mail_attempt" USING btree ("local_day");
CREATE UNIQUE INDEX "update_confirmation_section_uq" ON "update_confirmation" USING btree ("profile_id","generation","section_kind") WHERE "update_confirmation"."kind"='section';
ALTER TABLE "certificate_identity" ADD CONSTRAINT "certificate_identity_current_schedule_fk" FOREIGN KEY ("current_expiry_schedule_id","id","organization_id") REFERENCES "public"."certificate_expiry_schedule"("id","certificate_identity_id","organization_id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
CREATE FUNCTION quarterly_view(p_profile uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('profileId',u.profile_id,'organizationId',u.organization_id,'state',u.state,'anchorOn',u.anchor_on,
 'currentQuarterOn',u.current_quarter_on,'missedQuarters',u.missed_quarters,'responseDueOn',u.response_due_on,
 'outdatedByCertificate',u.outdated_by_certificate,'generation',u.generation::text,'version',u.version,
 'confirmedSections',coalesce((SELECT jsonb_agg(c.section_kind ORDER BY c.section_kind) FROM update_confirmation c
   WHERE c.profile_id=u.profile_id AND c.generation=u.generation AND c.kind='section'),'[]'::jsonb),'updatedAt',u.updated_at)
 FROM profile_update_status u WHERE u.profile_id=p_profile $$;
CREATE FUNCTION quarterly_audit(p_profile uuid,p_actor uuid,p_action text,p_before jsonb,p_after jsonb) RETURNS uuid
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$ DECLARE aid uuid:=gen_random_uuid(); org uuid;
 BEGIN SELECT organization_id INTO STRICT org FROM manufacturer_profile WHERE id=p_profile;
 INSERT INTO audit_entries(id,at,user_id,organization_id,action,object_type,object_id,outcome,diff)
 VALUES(aid,quarterly_clock(),p_actor,org,p_action,'update_status',p_profile::text,'ok',
 jsonb_build_object('operationId',aid,'before',p_before,'after',p_after)); RETURN aid; END $$;
CREATE FUNCTION quarterly_initialize(p_profile uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE p manufacturer_profile; BEGIN SELECT * INTO STRICT p FROM manufacturer_profile WHERE id=p_profile FOR NO KEY UPDATE;
 INSERT INTO profile_update_status(profile_id,organization_id,state,anchor_on,current_quarter_on,missed_quarters,updated_at)
 VALUES(p.id,p.organization_id,coalesce(p.update_status,'active'),coalesce(p.quarter_anchor_at,(p.created_at AT TIME ZONE 'Asia/Almaty')::date),
 quarterly_date(coalesce(p.quarter_anchor_at,(p.created_at AT TIME ZONE 'Asia/Almaty')::date),1),p.missed_quarters,quarterly_clock()) ON CONFLICT DO NOTHING;
 END $$;
-- Expand preserves stored freshness/anchor. It does not invent previous sent dates or confirmations.
SELECT quarterly_initialize(id) FROM manufacturer_profile;
CREATE FUNCTION quarterly_profile_created() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 BEGIN PERFORM quarterly_initialize(NEW.id); RETURN NEW; END $$;
CREATE TRIGGER quarterly_profile_created AFTER INSERT ON manufacturer_profile FOR EACH ROW EXECUTE FUNCTION quarterly_profile_created();
CREATE FUNCTION quarterly_mirror(p_profile uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 UPDATE manufacturer_profile p SET update_status=u.state,quarter_anchor_at=u.anchor_on,missed_quarters=u.missed_quarters,
 final_notice_due_at=u.response_due_on FROM profile_update_status u WHERE u.profile_id=p.id AND p.id=p_profile;
 UPDATE catalog_visible c SET update_status=u.state FROM profile_update_status u WHERE c.profile_id=u.profile_id AND c.profile_id=p_profile $$;
CREATE FUNCTION quarterly_reset(p_profile uuid,p_actor uuid,p_reason text,p_at timestamptz DEFAULT quarterly_clock()) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE before_value jsonb; BEGIN
 PERFORM quarterly_initialize(p_profile); PERFORM 1 FROM manufacturer_profile WHERE id=p_profile FOR NO KEY UPDATE;
 SELECT quarterly_view(p_profile) INTO before_value;
 UPDATE profile_update_status SET state='active',anchor_on=(p_at AT TIME ZONE 'Asia/Almaty')::date,current_quarter_on=quarterly_date((p_at AT TIME ZONE 'Asia/Almaty')::date,1),quarter_index=1,
 missed_quarters=0,response_due_on=NULL,response_kind=NULL,response_quarter_on=NULL,outdated_by_certificate=false,
 generation=generation+1,version=version+1,updated_at=quarterly_clock() WHERE profile_id=p_profile;
 UPDATE quarterly_notice_outbox SET state='obsolete' WHERE profile_id=p_profile AND state='pending';
 PERFORM quarterly_mirror(p_profile);
 PERFORM quarterly_audit(p_profile,p_actor,p_reason,before_value,quarterly_view(p_profile));
 END $$;
CREATE FUNCTION quarterly_move_anchor(p_profile uuid,p_actor uuid,p_at timestamptz) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE before_value jsonb; BEGIN
 PERFORM quarterly_initialize(p_profile); PERFORM 1 FROM manufacturer_profile WHERE id=p_profile FOR NO KEY UPDATE;
 SELECT quarterly_view(p_profile) INTO before_value;
 UPDATE profile_update_status SET anchor_on=(p_at AT TIME ZONE 'Asia/Almaty')::date,
 current_quarter_on=quarterly_date((p_at AT TIME ZONE 'Asia/Almaty')::date,1),quarter_index=1,
 response_due_on=NULL,response_kind=NULL,response_quarter_on=NULL,
 generation=generation+1,version=version+1,updated_at=quarterly_clock() WHERE profile_id=p_profile;
 UPDATE quarterly_notice_outbox SET state='obsolete' WHERE profile_id=p_profile AND state='pending';
 PERFORM quarterly_mirror(p_profile);
 PERFORM quarterly_audit(p_profile,p_actor,'profile.freshness.accepted_change',before_value,quarterly_view(p_profile));
 END $$;
CREATE FUNCTION quarterly_certificate_snapshot(p_identity uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('state',CASE WHEN c.id IS NOT NULL AND NOT c.not_held AND c.expires_on IS NOT NULL THEN 'active' ELSE 'stopped' END,
 'fileObjectId',CASE WHEN v.id IS NOT NULL THEN c.file_object_id ELSE NULL END,'fileVersionId',v.id,
 'expiresOn',CASE WHEN c.id IS NOT NULL AND NOT c.not_held THEN c.expires_on ELSE NULL END)
 FROM certificate_identity i
 LEFT JOIN profile_section s ON s.profile_id=i.profile_id AND s.organization_id=i.organization_id AND s.kind='certificates'
 LEFT JOIN profile_section_candidate cursor ON cursor.profile_section_id=s.id AND cursor.organization_id=s.organization_id
 LEFT JOIN section_revision r ON r.id=coalesce(s.working_revision_id,s.pending_revision_id,cursor.section_revision_id,s.verified_revision_id)
 AND r.profile_section_id=s.id AND r.organization_id=s.organization_id
 LEFT JOIN certificate c ON c.identity_id=i.id AND c.section_revision_id=r.id AND c.organization_id=i.organization_id
 LEFT JOIN revision_file_version pin ON pin.section_revision_id=r.id AND pin.file_object_id=c.file_object_id AND pin.organization_id=c.organization_id
 LEFT JOIN LATERAL(SELECT fv.id FROM file_version fv WHERE fv.file_object_id=c.file_object_id
 AND ((r.state='working' AND r.submitted_at IS NULL) OR fv.id=pin.file_version_id) ORDER BY fv.version_number DESC LIMIT 1) v ON true
 WHERE i.id=p_identity $$;
CREATE FUNCTION quarterly_sync_certificates(p_profile uuid,p_actor uuid DEFAULT NULL) RETURNS integer
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE i certificate_identity; prev certificate_expiry_schedule; snapshot jsonb; sid uuid; aid uuid; changed integer:=0;
 BEGIN PERFORM 1 FROM manufacturer_profile WHERE id=p_profile FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='quarterly_profile_missing'; END IF;
 FOR i IN SELECT * FROM certificate_identity WHERE profile_id=p_profile ORDER BY id FOR UPDATE LOOP
 snapshot:=quarterly_certificate_snapshot(i.id); SELECT * INTO prev FROM certificate_expiry_schedule WHERE id=i.current_expiry_schedule_id;
 IF prev.id IS NOT NULL AND jsonb_build_object('state',prev.state,'fileObjectId',prev.file_object_id,'fileVersionId',prev.file_version_id,'expiresOn',prev.expires_on)=snapshot THEN CONTINUE; END IF;
 sid:=gen_random_uuid(); aid:=gen_random_uuid();
 INSERT INTO audit_entries(id,at,user_id,organization_id,action,object_type,object_id,outcome,diff)
 VALUES(aid,quarterly_clock(),p_actor,i.organization_id,'certificate.schedule.changed','certificate_identity',i.id::text,'ok',
 jsonb_build_object('operationId',aid,'before',CASE WHEN prev.id IS NOT NULL THEN to_jsonb(prev) ELSE NULL END,
 'after',snapshot||jsonb_build_object('id',sid,'generation',coalesce(prev.generation,0)+1),'beforePointer',i.current_expiry_schedule_id,'afterPointer',sid));
 INSERT INTO certificate_expiry_schedule(id,certificate_identity_id,organization_id,generation,state,file_object_id,file_version_id,expires_on,created_at,created_by,audit_entry_id)
 VALUES(sid,i.id,i.organization_id,coalesce(prev.generation,0)+1,snapshot->>'state',(snapshot->>'fileObjectId')::uuid,
 (snapshot->>'fileVersionId')::uuid,(snapshot->>'expiresOn')::date,quarterly_clock(),p_actor,aid);
 UPDATE certificate_identity SET current_expiry_schedule_id=sid WHERE id=i.id; changed:=changed+1;
 END LOOP; RETURN changed; END $$;
CREATE FUNCTION quarterly_expiry_state(p_profile uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE u profile_update_status; expired boolean; before_value jsonb; BEGIN
 PERFORM quarterly_initialize(p_profile); IF NOT EXISTS(SELECT 1 FROM manufacturer_profile WHERE id=p_profile AND status='verified') THEN RETURN; END IF; SELECT * INTO STRICT u FROM profile_update_status WHERE profile_id=p_profile FOR UPDATE;
 SELECT EXISTS(SELECT 1 FROM certificate_identity i JOIN certificate_expiry_schedule s ON s.id=i.current_expiry_schedule_id
 WHERE i.profile_id=p_profile AND s.state='active' AND s.expires_on<quarterly_today()) INTO expired;
 IF (expired AND u.state='active') OR (NOT expired AND u.outdated_by_certificate) THEN
 before_value:=quarterly_view(p_profile);
 UPDATE profile_update_status SET state=CASE WHEN expired THEN 'outdated'::update_status ELSE 'active'::update_status END,
 outdated_by_certificate=expired,version=version+1,updated_at=quarterly_clock() WHERE profile_id=p_profile;
 PERFORM quarterly_mirror(p_profile); PERFORM quarterly_audit(p_profile,NULL,'profile.freshness.certificate',before_value,quarterly_view(p_profile));
 END IF; END $$;
CREATE FUNCTION quarterly_tick(p_profile uuid) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE u profile_update_status; p manufacturer_profile; before_value jsonb; q date; k text; count_added integer:=0; BEGIN
 PERFORM quarterly_initialize(p_profile); SELECT * INTO STRICT p FROM manufacturer_profile WHERE id=p_profile FOR NO KEY UPDATE;
 PERFORM quarterly_sync_certificates(p_profile,NULL); PERFORM quarterly_expiry_state(p_profile);
 SELECT * INTO STRICT u FROM profile_update_status WHERE profile_id=p_profile FOR UPDATE;
 IF p.status<>'verified' THEN RETURN 0; END IF;
 IF u.response_due_on IS NOT NULL AND u.response_due_on<=quarterly_today() THEN
 before_value:=quarterly_view(p_profile); q:=u.response_quarter_on;
 UPDATE profile_update_status SET state=CASE WHEN response_kind='second_notice' THEN 'unresponsive'::update_status ELSE 'outdated'::update_status END,
 missed_quarters=missed_quarters+1,outdated_by_certificate=false,quarter_index=quarter_index+1,
 current_quarter_on=quarterly_date(anchor_on,quarter_index+1),response_due_on=NULL,response_kind=NULL,response_quarter_on=NULL,
 version=version+1,updated_at=quarterly_clock() WHERE profile_id=p_profile;
 PERFORM quarterly_mirror(p_profile); PERFORM quarterly_audit(p_profile,NULL,'profile.freshness.grace_elapsed',before_value,quarterly_view(p_profile));
 SELECT * INTO u FROM profile_update_status WHERE profile_id=p_profile;
 IF u.state='unresponsive' THEN
 INSERT INTO quarterly_notice_outbox(id,profile_id,organization_id,generation,quarter_on,kind,due_on,created_at)
 VALUES(gen_random_uuid(),u.profile_id,u.organization_id,u.generation,q,'unresponsive_notice',quarterly_today(),quarterly_clock()) ON CONFLICT DO NOTHING;
 END IF;
 END IF;
 IF u.state<>'unresponsive' AND u.response_due_on IS NULL AND u.current_quarter_on<=quarterly_today() THEN
 k:=CASE WHEN u.state='active' THEN 'quarter_notice' ELSE 'second_notice' END;
 INSERT INTO quarterly_notice_outbox(id,profile_id,organization_id,generation,quarter_on,kind,due_on,created_at)
 VALUES(gen_random_uuid(),u.profile_id,u.organization_id,u.generation,u.current_quarter_on,k,u.current_quarter_on,quarterly_clock()) ON CONFLICT DO NOTHING;
 GET DIAGNOSTICS count_added=ROW_COUNT;
 END IF; RETURN count_added; END $$;
CREATE FUNCTION quarterly_notice_current(p_outbox uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT n.state='pending' AND n.generation=u.generation AND p.status='verified' AND
 CASE n.kind WHEN 'quarter_notice' THEN u.state='active' AND u.current_quarter_on=n.quarter_on
 WHEN 'second_notice' THEN u.state='outdated' AND u.current_quarter_on=n.quarter_on
 ELSE u.state='unresponsive' END
 FROM quarterly_notice_outbox n JOIN profile_update_status u ON u.profile_id=n.profile_id JOIN manufacturer_profile p ON p.id=n.profile_id WHERE n.id=p_outbox $$;
CREATE FUNCTION quarterly_confirm(p_actor uuid,p_profile uuid,p_generation bigint,p_version integer,p_section section_kind,p_key uuid,p_fingerprint text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE a user_accounts; p manufacturer_profile; u profile_update_status; old update_confirmation; before_value jsonb; after_value jsonb; receipt_value jsonb;
 cid uuid:=gen_random_uuid(); aid uuid:=gen_random_uuid(); kind_value text; complete boolean;
 BEGIN SELECT * INTO a FROM user_accounts WHERE id=p_actor FOR NO KEY UPDATE;
 SELECT * INTO p FROM manufacturer_profile WHERE id=p_profile FOR NO KEY UPDATE;
 IF a.id IS NULL OR a.state<>'active' OR a.role<>'manufacturer' OR p.id IS NULL OR a.organization_id<>p.organization_id
 OR NOT EXISTS(SELECT 1 FROM organizations WHERE id=a.organization_id AND type='manufacturer')
 OR NOT EXISTS(SELECT 1 FROM policy_rule WHERE role='manufacturer' AND action='profile.edit' AND data_class='b_manufacturer' AND condition='own_organisation' AND effect='allow')
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='quarterly_denied'; END IF;
 SELECT * INTO old FROM update_confirmation WHERE confirmed_by=p_actor AND operation_key=p_key;
 IF old.id IS NOT NULL THEN
 IF old.profile_id<>p_profile OR old.fingerprint<>p_fingerprint OR old.generation<>p_generation OR (old.before_record->>'version')::integer<>p_version OR old.section_kind IS DISTINCT FROM p_section THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_operation_conflict'; END IF;
 RETURN old.receipt; END IF;
 IF p.status<>'verified' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_not_verified'; END IF;
 PERFORM quarterly_initialize(p_profile); SELECT * INTO STRICT u FROM profile_update_status WHERE profile_id=p_profile FOR UPDATE;
 IF u.generation<>p_generation OR u.version<>p_version THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='quarterly_changed'; END IF;
 IF (u.state='unresponsive')<>(p_section IS NOT NULL) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_confirmation_kind'; END IF;
 IF p_section IS NOT NULL AND NOT EXISTS(SELECT 1 FROM profile_section WHERE profile_id=p_profile AND kind=p_section)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_section_missing'; END IF;
 IF p_section IS NOT NULL AND EXISTS(SELECT 1 FROM update_confirmation WHERE profile_id=p_profile AND generation=u.generation AND section_kind=p_section)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_section_confirmed'; END IF;
 before_value:=quarterly_view(p_profile); kind_value:=CASE WHEN p_section IS NULL THEN 'quarter' ELSE 'section' END;
 complete:=p_section IS NULL OR (SELECT count(DISTINCT section_kind) FROM update_confirmation WHERE profile_id=p_profile AND generation=u.generation AND kind='section')+1=7;
 IF complete THEN PERFORM quarterly_reset(p_profile,p_actor,'profile.freshness.confirmed');
 PERFORM quarterly_expiry_state(p_profile);
 ELSE UPDATE profile_update_status SET version=version+1,updated_at=quarterly_clock() WHERE profile_id=p_profile; END IF;
 -- Include this confirmation in the complete immutable receipt, even after generation reset.
 after_value:=quarterly_view(p_profile);
 IF NOT complete THEN after_value:=jsonb_set(after_value,'{confirmedSections}',(SELECT coalesce(jsonb_agg(k ORDER BY k),'[]'::jsonb)
 FROM(SELECT section_kind::text k FROM update_confirmation WHERE profile_id=p_profile AND generation=u.generation AND kind='section' UNION SELECT p_section::text) keys)); END IF;
 receipt_value:=jsonb_build_object('operationId',cid,'profileId',p_profile,'kind',kind_value,'sectionKind',p_section,'confirmedAt',quarterly_clock(),'state',after_value);
 INSERT INTO audit_entries(id,at,user_id,organization_id,action,object_type,object_id,outcome,diff)
 VALUES(aid,quarterly_clock(),p_actor,p.organization_id,'profile.update.confirmation','update_confirmation',cid::text,'ok',
 jsonb_build_object('operationId',cid,'before',before_value,'after',after_value,'receipt',receipt_value));
 INSERT INTO update_confirmation(id,profile_id,organization_id,kind,section_kind,confirmed_by,confirmed_at,generation,operation_key,fingerprint,before_record,after_record,receipt,audit_entry_id)
 VALUES(cid,p_profile,p.organization_id,kind_value,p_section,p_actor,(receipt_value->>'confirmedAt')::timestamptz,u.generation,p_key,p_fingerprint,before_value,after_value,receipt_value,aid);
 RETURN receipt_value; END $$;
CREATE FUNCTION quarterly_rule(p_kind text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE p_kind WHEN 'quarter_notice' THEN 'NOT-12' WHEN 'second_notice' THEN 'NOT-15' WHEN 'unresponsive_notice' THEN 'NOT-16' END $$;
CREATE FUNCTION quarterly_recipients(p_profile uuid) RETURNS TABLE(recipient_key text,account_id uuid,language locale)
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 WITH candidate AS(SELECT s.id,coalesce(s.working_revision_id,s.pending_revision_id,c.section_revision_id,s.verified_revision_id) revision_id
 FROM profile_section s LEFT JOIN profile_section_candidate c ON c.profile_section_id=s.id AND c.organization_id=s.organization_id WHERE s.profile_id=p_profile AND s.kind='contacts'),
 addresses AS(
 SELECT lower(btrim(a.email)) recipient_key,a.id account_id,a.locale language,0 rank FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
 JOIN user_accounts a ON a.organization_id=p.organization_id AND a.role='manufacturer' WHERE p.id=p_profile
 UNION ALL SELECT lower(btrim(c.email)),NULL::uuid,coalesce(a.locale,'kk'::locale),1 FROM manufacturer_profile p
 JOIN candidate s ON true JOIN contact c ON c.section_revision_id=s.revision_id AND c.organization_id=p.organization_id AND c.is_focal_point
 LEFT JOIN user_accounts a ON a.organization_id=p.organization_id AND a.role='manufacturer' WHERE p.id=p_profile)
 SELECT DISTINCT ON(recipient_key) recipient_key,account_id,language FROM addresses r
 WHERE recipient_key ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
 AND NOT EXISTS(SELECT 1 FROM user_accounts a WHERE a.role='observer' AND lower(btrim(a.email))=r.recipient_key)
 ORDER BY recipient_key,rank $$;



CREATE FUNCTION quarterly_certificate_due() RETURNS TABLE(schedule_id uuid,threshold_days integer,profile_id uuid,organization_id uuid)
 LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
 WITH day AS MATERIALIZED(SELECT quarterly_today() today)
 SELECT s.id,t.threshold,i.profile_id,i.organization_id FROM certificate_identity i JOIN certificate_expiry_schedule s ON s.id=i.current_expiry_schedule_id
 CROSS JOIN day CROSS JOIN(VALUES(60),(30),(7),(0)) t(threshold)
 WHERE s.state='active' AND s.expires_on-t.threshold=day.today
 AND (s.created_at AT TIME ZONE 'Asia/Almaty')::date<=s.expires_on-t.threshold $$;
CREATE FUNCTION quarterly_certificate_recipients(p_profile uuid) RETURNS TABLE(recipient_key text,account_id uuid,language locale)
 LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT lower(btrim(a.email)),a.id,a.locale FROM manufacturer_profile p JOIN organizations o ON o.id=p.organization_id AND o.type='manufacturer'
 JOIN user_accounts a ON a.organization_id=p.organization_id AND a.role='manufacturer' WHERE p.id=p_profile AND a.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
 UNION SELECT lower(btrim(o.notification_mailbox)),NULL::uuid,'kk'::locale FROM organizations o WHERE o.type='imbc'
 AND o.notification_mailbox ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' $$;
CREATE FUNCTION quarterly_certificate_prepare(p_recipient text) RETURNS certificate_expiry_batch
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE captured_pairs jsonb; batch certificate_expiry_batch; BEGIN
 SELECT jsonb_agg(jsonb_build_object('scheduleId',d.schedule_id,'thresholdDays',d.threshold_days,'profileId',d.profile_id) ORDER BY d.schedule_id,d.threshold_days)
 INTO captured_pairs FROM quarterly_certificate_due() d WHERE EXISTS(SELECT 1 FROM quarterly_certificate_recipients(d.profile_id) r WHERE r.recipient_key=p_recipient)
 AND NOT EXISTS(SELECT 1 FROM user_accounts a WHERE a.role IN('observer','operator') AND lower(btrim(a.email))=p_recipient);
 IF captured_pairs IS NULL THEN RETURN NULL; END IF;
 -- One physically accepted email per recipient/Almaty day; uncertainty from an earlier day also fences reuse.
 IF EXISTS(SELECT 1 FROM notification WHERE rule_code='NOT-06' AND lower(btrim(recipient_email))=p_recipient AND (sent_at AT TIME ZONE 'Asia/Almaty')::date>=quarterly_today()) THEN RETURN NULL; END IF;
 SELECT * INTO batch FROM certificate_expiry_batch WHERE local_day=quarterly_today() AND recipient_key=p_recipient AND snapshots=captured_pairs ORDER BY created_at DESC,id LIMIT 1;
 IF FOUND THEN RETURN batch; END IF;
 INSERT INTO certificate_expiry_batch(id,local_day,recipient_key,snapshots,created_at)
 VALUES(gen_random_uuid(),quarterly_today(),p_recipient,captured_pairs,quarterly_clock()) RETURNING * INTO batch; RETURN batch; END $$;
CREATE FUNCTION quarterly_certificate_guard(p_batch uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE b certificate_expiry_batch; x jsonb; BEGIN SELECT * INTO b FROM certificate_expiry_batch WHERE id=p_batch;
 IF b.id IS NULL OR b.local_day<>quarterly_today() THEN RETURN false; END IF;
 PERFORM quarterly_lock_recipient(b.recipient_key,ARRAY(SELECT DISTINCT p.organization_id FROM manufacturer_profile p WHERE p.id IN(SELECT(entry.value->>'profileId')::uuid FROM jsonb_array_elements(b.snapshots) AS entry(value)) UNION SELECT id FROM organizations WHERE type='imbc'));
 -- The IMBC mailbox UNION does not override a current operator/observer identity.
 -- Recheck after the address lock so changes since preparation/start cannot reach SMTP.
 IF EXISTS(SELECT 1 FROM user_accounts a WHERE a.role IN('observer','operator') AND lower(btrim(a.email))=b.recipient_key) THEN RETURN false; END IF;
 PERFORM 1 FROM notification_rule WHERE code='NOT-06' AND enabled AND recipient_rule='manufacturer_account+imbc_mailbox' FOR SHARE; IF NOT FOUND THEN RETURN false; END IF;
 -- Stable lock order across manufacturers and certificate identities before any mail content leaves.
 PERFORM p.id FROM manufacturer_profile p WHERE p.id IN(SELECT(entry.value->>'profileId')::uuid FROM jsonb_array_elements(b.snapshots) AS entry(value)) ORDER BY p.id FOR NO KEY UPDATE;
 PERFORM i.id FROM certificate_identity i JOIN certificate_expiry_schedule s ON s.certificate_identity_id=i.id
 WHERE s.id IN(SELECT(entry.value->>'scheduleId')::uuid FROM jsonb_array_elements(b.snapshots) AS entry(value)) ORDER BY i.id FOR UPDATE OF i;
 FOR x IN SELECT value FROM jsonb_array_elements(b.snapshots) LOOP
 IF NOT EXISTS(SELECT 1 FROM quarterly_certificate_due() d WHERE d.schedule_id=(x->>'scheduleId')::uuid AND d.threshold_days=(x->>'thresholdDays')::integer
 AND EXISTS(SELECT 1 FROM quarterly_certificate_recipients(d.profile_id) r WHERE r.recipient_key=b.recipient_key)) THEN RETURN false; END IF;
 END LOOP; RETURN true; END $$;
CREATE FUNCTION quarterly_certificate_accept(p_batch uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE b certificate_expiry_batch; x jsonb; sent_time timestamptz; BEGIN SELECT * INTO STRICT b FROM certificate_expiry_batch WHERE id=p_batch;
 SELECT sent_at INTO sent_time FROM notification WHERE dedup_key='NOT-06'||E'\n'||'certificate-expiry:'||b.local_day::text||E'\n'||b.recipient_key;
 IF sent_time IS NULL THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='certificate_delivery_unproved'; END IF;
 -- Only the exact batch attached to the immutable journal can prove which certificate snapshots were sent.
 IF NOT EXISTS(SELECT 1 FROM notification WHERE dedup_key='NOT-06'||E'\n'||'certificate-expiry:'||b.local_day::text||E'\n'||b.recipient_key
 AND related_object_type='certificate_expiry_batch' AND related_object_id=b.id) THEN RETURN; END IF;
 FOR x IN SELECT value FROM jsonb_array_elements(b.snapshots) LOOP
 INSERT INTO certificate_expiry_delivery(id,local_day,recipient_key,schedule_id,threshold_days,sent_at)
 VALUES(gen_random_uuid(),b.local_day,b.recipient_key,(x->>'scheduleId')::uuid,(x->>'thresholdDays')::integer,sent_time) ON CONFLICT DO NOTHING;
 INSERT INTO certificate_expiry_notice(id,schedule_id,threshold_days,sent_at)
 VALUES(gen_random_uuid(),(x->>'scheduleId')::uuid,(x->>'thresholdDays')::integer,sent_time) ON CONFLICT DO NOTHING;
 END LOOP; END $$;
-- Immutable decision-level first-finalization ledger. It preserves Unlock-before-result retention
-- while refusing a second freshness reset from an already finalized accepted retained revision.
-- Pre38 finalizations are reconciled from exact immutable canonical audit/map/decision provenance.
-- No login, latest generic audit or synthetic application timestamp is used.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM review_assignment a JOIN audit_entries e ON e.object_id=a.id::text AND e.action='review.submit_result'
 AND e.object_type='review_assignment' AND e.outcome='ok' AND e.user_id=a.closed_by AND e.organization_id=a.organization_id
 WHERE a.close_reason='review_result' AND e.diff->>'profileId'=a.profile_id::text GROUP BY a.id HAVING count(*)>1) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_legacy_review_audit_ambiguous'; END IF;
 IF EXISTS(SELECT 1 FROM review_assignment a WHERE a.close_reason='review_result' AND NOT EXISTS(
 SELECT 1 FROM audit_entries e WHERE e.object_id=a.id::text AND e.action='review.submit_result' AND e.object_type='review_assignment'
 AND e.outcome='ok' AND e.user_id=a.closed_by AND e.organization_id=a.organization_id AND e.diff->>'profileId'=a.profile_id::text
 AND jsonb_typeof(e.diff->'decisions')='array' AND jsonb_array_length(e.diff->'decisions')=7)) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_legacy_review_provenance_required'; END IF;
END $$;
INSERT INTO quarterly_review_applied(assignment_id,applied_at,audit_entry_id)
 SELECT a.id,a.closed_at,e.id FROM review_assignment a JOIN audit_entries e ON e.object_id=a.id::text AND e.action='review.submit_result'
 AND e.object_type='review_assignment' AND e.outcome='ok' AND e.user_id=a.closed_by AND e.organization_id=a.organization_id
 AND e.diff->>'profileId'=a.profile_id::text WHERE a.close_reason='review_result' AND a.closed_at IS NOT NULL;
INSERT INTO quarterly_review_decision_applied(decision_id,assignment_id,profile_id,organization_id,applied_at,audit_entry_id)
 SELECT DISTINCT ON(d.id) d.id,a.id,a.profile_id,a.organization_id,a.closed_at,e.id
 FROM quarterly_review_applied f JOIN review_assignment a ON a.id=f.assignment_id JOIN audit_entries e ON e.id=f.audit_entry_id
 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.diff->'decisions')='array' THEN e.diff->'decisions' ELSE '[]'::jsonb END) item
 JOIN review_assignment_section m ON m.review_assignment_id=a.id AND m.section_revision_id::text=item->>'revisionId'
 AND m.profile_id=a.profile_id AND m.organization_id=a.organization_id
 JOIN profile_section s ON s.id=m.profile_section_id AND s.kind::text=item->>'kind'
 JOIN review_decision d ON d.id::text=item->>'decisionId' AND d.section_revision_id=m.section_revision_id
 AND d.subject_revision_id=m.section_revision_id AND d.organization_id=a.organization_id AND d.outcome='verified'
 JOIN review_assignment_section origin ON origin.review_assignment_id=d.review_assignment_id AND origin.profile_section_id=m.profile_section_id
 AND origin.section_revision_id=d.section_revision_id AND origin.profile_id=a.profile_id AND origin.organization_id=a.organization_id
 WHERE origin.review_required AND (m.review_required OR m.retained_decision_id=d.id)
 ORDER BY d.id,a.assignment_order,e.id;
CREATE FUNCTION quarterly_review_new_decisions(p_assignment uuid,p_before jsonb) RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT d.id FROM review_assignment a JOIN review_assignment_section m ON m.review_assignment_id=a.id AND m.profile_id=a.profile_id AND m.organization_id=a.organization_id
 JOIN profile_section s ON s.id=m.profile_section_id AND s.profile_id=a.profile_id AND s.organization_id=a.organization_id
 JOIN review_decision d ON d.id=profile_review_effective_decision(a.profile_id,a.organization_id,m.section_revision_id)
 JOIN review_assignment_section origin ON origin.review_assignment_id=d.review_assignment_id AND origin.profile_section_id=s.id
 AND origin.section_revision_id=d.section_revision_id AND origin.profile_id=a.profile_id AND origin.organization_id=a.organization_id
 WHERE a.id=p_assignment AND d.section_revision_id=m.section_revision_id AND d.subject_revision_id=m.section_revision_id
 AND d.organization_id=a.organization_id AND d.outcome='verified' AND origin.review_required
 AND (m.review_required OR m.retained_decision_id=d.id)
 AND m.section_revision_id::text IS DISTINCT FROM p_before->>s.kind::text
 AND NOT EXISTS(SELECT 1 FROM quarterly_review_decision_applied x WHERE x.decision_id=d.id)
 ORDER BY d.id $$;
CREATE FUNCTION quarterly_accepted_review(p_assignment uuid,p_audit uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE a review_assignment; audit audit_entries; decision_ids uuid[]; BEGIN
 SELECT * INTO STRICT a FROM review_assignment WHERE id=p_assignment;
 IF a.closed_at IS NULL OR a.close_reason<>'review_result' OR a.closed_by IS NULL THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_review_scope'; END IF;
 PERFORM 1 FROM manufacturer_profile WHERE id=a.profile_id FOR NO KEY UPDATE;
 IF EXISTS(SELECT 1 FROM quarterly_review_applied WHERE assignment_id=a.id AND audit_entry_id=p_audit) THEN RETURN; END IF;
 SELECT * INTO audit FROM audit_entries WHERE id=p_audit AND action='review.submit_result' AND object_type='review_assignment'
 AND object_id=a.id::text AND outcome='ok' AND user_id=a.closed_by AND organization_id=a.organization_id
 AND xmin::text=pg_current_xact_id()::text;
 IF NOT FOUND OR audit.diff->>'profileId' IS DISTINCT FROM a.profile_id::text OR (SELECT count(*) FROM jsonb_object_keys(audit.diff->'verifiedBefore'))<>7 THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_review_audit_required'; END IF;
 IF jsonb_typeof(audit.diff->'verifiedBefore') IS DISTINCT FROM 'object' OR jsonb_typeof(audit.diff->'decisions') IS DISTINCT FROM 'array'
 OR jsonb_array_length(audit.diff->'decisions')<>7 OR EXISTS(
 SELECT 1 FROM jsonb_each(audit.diff->'verifiedBefore') entry WHERE NOT EXISTS(SELECT 1 FROM profile_section s WHERE s.profile_id=a.profile_id AND s.kind::text=entry.key)
 OR (entry.value<>'null'::jsonb AND NOT EXISTS(SELECT 1 FROM section_revision r JOIN profile_section s ON s.id=r.profile_section_id
 WHERE s.profile_id=a.profile_id AND s.organization_id=a.organization_id AND s.kind::text=entry.key AND r.id::text=entry.value#>>'{}')))
 OR EXISTS(SELECT 1 FROM review_assignment_section m JOIN profile_section s ON s.id=m.profile_section_id WHERE m.review_assignment_id=a.id AND NOT EXISTS(
 SELECT 1 FROM jsonb_array_elements(audit.diff->'decisions') entry JOIN review_decision d ON d.id::text=entry->>'decisionId'
 WHERE entry->>'kind'=s.kind::text AND entry->>'revisionId'=m.section_revision_id::text AND d.id=profile_review_effective_decision(a.profile_id,a.organization_id,m.section_revision_id))) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_review_audit_context'; END IF;
 SELECT array_agg(id ORDER BY id) INTO decision_ids FROM quarterly_review_new_decisions(a.id,audit.diff->'verifiedBefore') id;
 INSERT INTO quarterly_review_applied VALUES(a.id,quarterly_clock(),audit.id);
 IF a.submission_mode='verified_changes' AND cardinality(decision_ids)>0 THEN
 PERFORM quarterly_move_anchor(a.profile_id,a.closed_by,a.closed_at);
 ELSE PERFORM quarterly_initialize(a.profile_id); PERFORM quarterly_mirror(a.profile_id); END IF;
 INSERT INTO quarterly_review_decision_applied SELECT id,a.id,a.profile_id,a.organization_id,quarterly_clock(),audit.id FROM unnest(decision_ids) id;
 IF audit.diff->>'quarterAnchorAfter' IS DISTINCT FROM (SELECT anchor_on::text FROM profile_update_status WHERE profile_id=a.profile_id) THEN
 RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_review_anchor_mismatch'; END IF;
 PERFORM quarterly_sync_certificates(a.profile_id,a.closed_by); PERFORM quarterly_expiry_state(a.profile_id);
 END $$;
CREATE FUNCTION quarterly_receipt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
 BEGIN IF TG_OP<>'INSERT' THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_history_immutable'; END IF; RETURN NEW; END $$;
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['update_confirmation','update_status_event','certificate_expiry_schedule','certificate_expiry_notice','certificate_expiry_delivery','certificate_expiry_batch','quarterly_review_applied','quarterly_review_decision_applied'] LOOP
 EXECUTE format('CREATE TRIGGER immutable_%I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION quarterly_receipt_guard()',t,t);
 END LOOP; END $$;
CREATE FUNCTION quarterly_profile_consistency() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
 DECLARE p manufacturer_profile; u profile_update_status; BEGIN
 SELECT * INTO p FROM manufacturer_profile WHERE id=coalesce(NEW.id,OLD.id); SELECT * INTO u FROM profile_update_status WHERE profile_id=p.id;
 IF u.profile_id IS NOT NULL AND (coalesce(p.update_status,'active')<>u.state OR p.missed_quarters<>u.missed_quarters OR
 (p.quarter_anchor_at IS NOT NULL AND p.quarter_anchor_at<>u.anchor_on) OR p.final_notice_due_at IS DISTINCT FROM u.response_due_on)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_profile_mirror_required'; END IF;
 RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER quarterly_profile_consistency AFTER INSERT OR UPDATE ON manufacturer_profile DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION quarterly_profile_consistency();
CREATE FUNCTION quarterly_schedule_consistency() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE i certificate_identity; s certificate_expiry_schedule; BEGIN
 SELECT * INTO i FROM certificate_identity WHERE id=NEW.id; IF i.id IS NULL THEN RETURN NULL; END IF;
 SELECT * INTO s FROM certificate_expiry_schedule WHERE id=i.current_expiry_schedule_id;
 IF i.current_expiry_schedule_id IS NOT NULL AND (s.generation<>(SELECT max(generation) FROM certificate_expiry_schedule WHERE certificate_identity_id=i.id)
 OR jsonb_build_object('state',s.state,'fileObjectId',s.file_object_id,'fileVersionId',s.file_version_id,'expiresOn',s.expires_on)<>quarterly_certificate_snapshot(i.id))
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='certificate_current_schedule_required'; END IF;
 RETURN NULL; END $$;
CREATE CONSTRAINT TRIGGER quarterly_schedule_consistency AFTER INSERT OR UPDATE ON certificate_identity DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION quarterly_schedule_consistency();
-- Revoking native table mutations applies to the application role, not the migration owner.
-- Accepted DB-only0037 precedes this actual journaled0038 candidate; Root production assembly remains separate.
-- Before SMTP, a committed compare-and-set owns exactly one physical attempt. A lost/unknown SMTP ACK never makes this reusable.
CREATE FUNCTION quarterly_start_attempt(p_attempt uuid,p_token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 BEGIN UPDATE quarterly_mail_attempt SET disposition='started',dispatch_token=p_token WHERE id=p_attempt AND disposition='reserved' AND local_day=quarterly_today(); RETURN FOUND; END $$;
CREATE FUNCTION quarterly_finish_attempt(p_attempt uuid,p_token uuid,p_outcome text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 BEGIN IF p_outcome NOT IN('rejected','uncertain','cancelled') THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_attempt_outcome'; END IF;
 UPDATE quarterly_mail_attempt SET disposition=p_outcome WHERE id=p_attempt AND dispatch_token=p_token AND disposition='started'; END $$;
CREATE FUNCTION quarterly_reserve(p_outbox uuid) RETURNS SETOF quarterly_mail_attempt
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE n quarterly_notice_outbox; needed integer; used integer; key text; existing quarterly_mail_attempt; day_on date:=quarterly_today(); BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('freshness-mail:'||day_on::text,0));
 IF day_on<>quarterly_today() THEN RETURN QUERY SELECT * FROM quarterly_reserve(p_outbox); RETURN; END IF;
 SELECT * INTO n FROM quarterly_notice_outbox WHERE id=p_outbox;
 IF n.id IS NULL THEN RETURN; END IF; PERFORM 1 FROM manufacturer_profile WHERE id=n.profile_id FOR NO KEY UPDATE;
 -- A clock boundary during a profile-lock wait retries in a fresh transaction/day mutex, never reorders locks.
 IF day_on<>quarterly_today() THEN RETURN; END IF;
 SELECT * INTO n FROM quarterly_notice_outbox WHERE id=p_outbox FOR UPDATE;
 IF NOT coalesce(quarterly_notice_current(p_outbox),false) THEN UPDATE quarterly_notice_outbox SET state='obsolete' WHERE id=p_outbox AND state='pending'; RETURN; END IF;
 PERFORM 1 FROM notification_rule WHERE code=quarterly_rule(n.kind) AND enabled AND recipient_rule='manufacturer_account+focal_point' FOR SHARE; IF NOT FOUND THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM quarterly_notice_outbox earlier WHERE earlier.state='pending' AND (earlier.due_on,earlier.created_at,earlier.id)<(n.due_on,n.created_at,n.id)
 AND coalesce(quarterly_notice_current(earlier.id),false) AND EXISTS(SELECT 1 FROM quarterly_recipients(earlier.profile_id) r
 WHERE NOT EXISTS(SELECT 1 FROM notification j WHERE j.dedup_key=quarterly_rule(earlier.kind)||E'\n'||'freshness:'||earlier.id::text||E'\n'||r.recipient_key)
 AND NOT EXISTS(SELECT 1 FROM quarterly_mail_attempt m WHERE m.outbox_id=earlier.id AND m.recipient_key=r.recipient_key
 AND (m.disposition IN('started','uncertain') OR (m.disposition='reserved' AND m.local_day=quarterly_today()))))) THEN RETURN; END IF;
 SELECT count(*) INTO needed FROM quarterly_recipients(n.profile_id) r WHERE NOT EXISTS(SELECT 1 FROM notification j
 WHERE j.dedup_key=quarterly_rule(n.kind)||E'\n'||'freshness:'||n.id::text||E'\n'||r.recipient_key)
 AND NOT EXISTS(SELECT 1 FROM quarterly_mail_attempt m WHERE m.outbox_id=n.id AND m.recipient_key=r.recipient_key AND (m.disposition IN('started','uncertain') OR (m.disposition='reserved' AND m.local_day=quarterly_today())));
 SELECT count(*) INTO used FROM quarterly_mail_attempt WHERE disposition<>'cancelled' AND local_day<=quarterly_today()
 AND (local_day=quarterly_today() OR disposition IN('started','uncertain') OR (accepted_at AT TIME ZONE 'Asia/Almaty')::date>=quarterly_today());
 IF used+needed>50 THEN RETURN; END IF;
 FOR key IN SELECT r.recipient_key FROM quarterly_recipients(n.profile_id) r WHERE NOT EXISTS(SELECT 1 FROM notification j
 WHERE j.dedup_key=quarterly_rule(n.kind)||E'\n'||'freshness:'||n.id::text||E'\n'||r.recipient_key) ORDER BY r.recipient_key LOOP
 SELECT * INTO existing FROM quarterly_mail_attempt m WHERE m.outbox_id=n.id AND m.recipient_key=key AND m.disposition IN('reserved','started','uncertain') ORDER BY attempted_at DESC LIMIT 1;
 IF existing.id IS NOT NULL THEN
 IF existing.disposition='reserved' AND existing.local_day=quarterly_today() THEN RETURN NEXT existing; END IF;
 -- A never-started expired reservation is a provable no-send; do not let it block a future day forever.
 IF existing.disposition='reserved' AND existing.local_day<quarterly_today() THEN UPDATE quarterly_mail_attempt SET disposition='cancelled' WHERE id=existing.id;
 ELSE CONTINUE; END IF;
 END IF;
 RETURN QUERY INSERT INTO quarterly_mail_attempt(id,outbox_id,recipient_key,attempted_at,local_day)
 VALUES(gen_random_uuid(),n.id,key,quarterly_clock(),quarterly_today()) RETURNING *;
 END LOOP; END $$;
CREATE FUNCTION quarterly_delivery_guard(p_attempt uuid,p_token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE m quarterly_mail_attempt; n quarterly_notice_outbox; BEGIN
 SELECT * INTO m FROM quarterly_mail_attempt WHERE id=p_attempt;
 IF m.id IS NULL OR m.local_day<>quarterly_today() OR m.disposition<>'started' OR m.dispatch_token<>p_token THEN RETURN false; END IF;
 SELECT * INTO n FROM quarterly_notice_outbox WHERE id=m.outbox_id;
 PERFORM quarterly_lock_recipient(m.recipient_key,ARRAY[n.organization_id]);
 PERFORM 1 FROM manufacturer_profile WHERE id=n.profile_id FOR NO KEY UPDATE; PERFORM 1 FROM profile_update_status WHERE profile_id=n.profile_id FOR UPDATE;
 PERFORM 1 FROM notification_rule WHERE code=quarterly_rule(n.kind) AND enabled AND recipient_rule='manufacturer_account+focal_point' FOR SHARE; IF NOT FOUND THEN RETURN false; END IF;
 RETURN coalesce(quarterly_notice_current(n.id),false) AND EXISTS(SELECT 1 FROM quarterly_recipients(n.profile_id) WHERE recipient_key=m.recipient_key);
 END $$;
CREATE FUNCTION quarterly_accept_delivery(p_attempt uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE m quarterly_mail_attempt; n quarterly_notice_outbox; before_value jsonb; aid uuid; sent_time timestamptz;
 BEGIN SELECT * INTO m FROM quarterly_mail_attempt WHERE id=p_attempt FOR UPDATE; SELECT * INTO n FROM quarterly_notice_outbox WHERE id=m.outbox_id;
 IF n.id IS NULL THEN RETURN false; END IF; PERFORM 1 FROM manufacturer_profile WHERE id=n.profile_id FOR NO KEY UPDATE;
 SELECT sent_at INTO sent_time FROM notification WHERE dedup_key=quarterly_rule(n.kind)||E'\n'||'freshness:'||n.id::text||E'\n'||m.recipient_key;
 IF sent_time IS NULL THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_delivery_unproved'; END IF;
 UPDATE quarterly_mail_attempt SET accepted_at=sent_time,disposition='accepted' WHERE id=m.id;
 IF NOT coalesce(quarterly_notice_current(n.id),false) THEN RETURN true; END IF;
 -- Complete logical notice: every required currently deduplicated recipient has an accepted durable journal.
 -- Completion day, not first-part/enqueue/due day, anchors the common seven-day grace (NOT31).
 IF EXISTS(SELECT 1 FROM quarterly_recipients(n.profile_id) r WHERE NOT EXISTS(SELECT 1 FROM notification j
 WHERE j.dedup_key=quarterly_rule(n.kind)||E'\n'||'freshness:'||n.id::text||E'\n'||r.recipient_key)) THEN RETURN true; END IF;
 SELECT max(j.sent_at) INTO sent_time FROM quarterly_recipients(n.profile_id) r JOIN notification j
 ON j.dedup_key=quarterly_rule(n.kind)||E'\n'||'freshness:'||n.id::text||E'\n'||r.recipient_key;
 before_value:=quarterly_view(n.profile_id);
 IF NOT EXISTS(SELECT 1 FROM update_status_event WHERE profile_id=n.profile_id AND quarter_on=n.quarter_on AND kind=n.kind) THEN
 IF n.kind<>'unresponsive_notice' THEN UPDATE profile_update_status SET response_due_on=(sent_time AT TIME ZONE 'Asia/Almaty')::date+7,
 response_kind=n.kind,response_quarter_on=n.quarter_on,version=version+1,updated_at=quarterly_clock() WHERE profile_id=n.profile_id; END IF;
 PERFORM quarterly_mirror(n.profile_id);
 aid:=quarterly_audit(n.profile_id,NULL,'profile.freshness.notice_sent',before_value,quarterly_view(n.profile_id)||jsonb_build_object('kind',n.kind,'sentAt',sent_time));
 INSERT INTO update_status_event(id,profile_id,organization_id,quarter_on,kind,occurred_at,generation,audit_entry_id)
 VALUES(gen_random_uuid(),n.profile_id,n.organization_id,n.quarter_on,n.kind,sent_time,n.generation,aid); END IF;
 UPDATE quarterly_notice_outbox SET state='sent' WHERE id=n.id; RETURN true; END $$;
CREATE FUNCTION quarterly_certificate_start(p_batch uuid,p_token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE b certificate_expiry_batch; BEGIN SELECT * INTO STRICT b FROM certificate_expiry_batch WHERE id=p_batch;
 IF b.local_day<>quarterly_today() THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('certificate-mail:'||b.recipient_key,0));
 IF b.local_day<>quarterly_today() OR EXISTS(SELECT 1 FROM certificate_expiry_attempt WHERE recipient_key=b.recipient_key AND disposition IN('started','uncertain'))
 OR EXISTS(SELECT 1 FROM notification WHERE rule_code='NOT-06' AND lower(btrim(recipient_email))=b.recipient_key AND (sent_at AT TIME ZONE 'Asia/Almaty')::date>=quarterly_today()) THEN RETURN false; END IF;
 INSERT INTO certificate_expiry_attempt VALUES(gen_random_uuid(),b.id,b.local_day,b.recipient_key,p_token,'started',quarterly_clock())
 ON CONFLICT(local_day,recipient_key) WHERE disposition IN('started','accepted','uncertain') DO NOTHING; RETURN FOUND; END $$;
CREATE FUNCTION quarterly_certificate_finish(p_batch uuid,p_token uuid,p_outcome text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 BEGIN IF p_outcome NOT IN('accepted','rejected','uncertain','cancelled') THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='certificate_attempt_outcome'; END IF;
 IF p_outcome='accepted' AND NOT EXISTS(SELECT 1 FROM certificate_expiry_batch b JOIN notification j
 ON j.dedup_key='NOT-06'||E'\n'||'certificate-expiry:'||b.local_day::text||E'\n'||b.recipient_key WHERE b.id=p_batch AND j.related_object_id=b.id)
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='certificate_delivery_unproved'; END IF;
 UPDATE certificate_expiry_attempt SET disposition=p_outcome WHERE batch_id=p_batch AND dispatch_token=p_token AND disposition='started'; END $$;
CREATE FUNCTION quarterly_certificate_dispatch_guard(p_batch uuid,p_token uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 BEGIN RETURN EXISTS(SELECT 1 FROM certificate_expiry_attempt WHERE batch_id=p_batch AND dispatch_token=p_token AND disposition='started') AND quarterly_certificate_guard(p_batch); END $$;
-- Deferred native synchronization sees the complete committed candidate, not intermediate COW rows.
CREATE FUNCTION quarterly_candidate_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE row_value jsonb:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END; profile uuid; author uuid;
 BEGIN
 IF TG_TABLE_NAME='profile_section' THEN profile:=(row_value->>'profile_id')::uuid;
 ELSIF TG_TABLE_NAME='profile_section_candidate' THEN SELECT profile_id INTO profile FROM profile_section WHERE id=(row_value->>'profile_section_id')::uuid;
 ELSIF TG_TABLE_NAME='certificate' THEN SELECT profile_id INTO profile FROM certificate_identity WHERE id=(row_value->>'identity_id')::uuid;
 ELSIF TG_TABLE_NAME IN('section_revision','revision_file_version') THEN SELECT s.profile_id INTO profile FROM profile_section s
 JOIN section_revision r ON r.profile_section_id=s.id WHERE r.id=CASE WHEN TG_TABLE_NAME='section_revision' THEN(row_value->>'id')::uuid ELSE(row_value->>'section_revision_id')::uuid END;
 ELSIF TG_TABLE_NAME='file_version' THEN
 FOR profile IN SELECT DISTINCT i.profile_id FROM certificate c JOIN certificate_identity i ON i.id=c.identity_id WHERE c.file_object_id=(row_value->>'file_object_id')::uuid ORDER BY i.profile_id LOOP
 PERFORM quarterly_sync_certificates(profile,NULL); PERFORM quarterly_expiry_state(profile); END LOOP; RETURN NULL;
 END IF;
 IF profile IS NOT NULL THEN
 SELECT r.author_id INTO author FROM profile_section s LEFT JOIN profile_section_candidate cursor ON cursor.profile_section_id=s.id
 JOIN section_revision r ON r.id=coalesce(s.working_revision_id,s.pending_revision_id,cursor.section_revision_id,s.verified_revision_id) WHERE s.profile_id=profile AND s.kind='certificates';
 PERFORM quarterly_sync_certificates(profile,author); PERFORM quarterly_expiry_state(profile); END IF;
 RETURN NULL; END $$;
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['profile_section','profile_section_candidate','certificate','section_revision','revision_file_version','file_version'] LOOP
 EXECUTE format('CREATE CONSTRAINT TRIGGER quarterly_candidate_changed_%I AFTER INSERT OR UPDATE OR DELETE ON %I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION quarterly_candidate_changed()',t,t);
 END LOOP; END $$;
CREATE TRIGGER activity_snapshot_immutable BEFORE UPDATE OR DELETE ON activity_snapshot FOR EACH ROW EXECUTE FUNCTION quarterly_receipt_guard();
CREATE TRIGGER activity_snapshot_count_immutable BEFORE UPDATE OR DELETE ON activity_snapshot_count FOR EACH ROW EXECUTE FUNCTION quarterly_receipt_guard();
CREATE FUNCTION quarterly_activity_snapshot(p_period snapshot_period) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE begin_on date; end_on date; sid uuid:=gen_random_uuid(); aid uuid:=gen_random_uuid(); captured jsonb; taken timestamptz:=quarterly_clock(); BEGIN
 begin_on:=CASE WHEN p_period='week' THEN date_trunc('week',quarterly_today()::timestamp)::date-7 ELSE(date_trunc('month',quarterly_today()::timestamp)-interval '1 month')::date END;
 end_on:=CASE WHEN p_period='week' THEN begin_on+6 ELSE(begin_on+interval '1 month'-interval '1 day')::date END;
 PERFORM pg_advisory_xact_lock(hashtextextended('activity:'||p_period::text||':'||begin_on::text,0));
 SELECT id INTO sid FROM activity_snapshot WHERE period=p_period AND period_start=begin_on; IF FOUND THEN RETURN sid; END IF;
 sid:=gen_random_uuid();
 -- One statement snapshot includes all profiles, candidate dimensions and dictionary parents coherently.
 WITH profiles AS MATERIALIZED(SELECT * FROM manufacturer_profile),candidate AS MATERIALIZED(
 SELECT p.id profile_id,s.kind,coalesce(s.working_revision_id,s.pending_revision_id,c.section_revision_id,s.verified_revision_id) revision_id
 FROM profiles p JOIN profile_section s ON s.profile_id=p.id LEFT JOIN profile_section_candidate c ON c.profile_section_id=s.id),counts AS(
 SELECT 'profile_status' dimension,status::text dimension_key,count(*) manufacturer_count FROM profiles GROUP BY status
 UNION ALL SELECT 'update_status',coalesce(update_status,'active')::text,count(*) FROM profiles GROUP BY coalesce(update_status,'active')
 UNION ALL SELECT 'region',r.code,count(DISTINCT x.profile_id) FROM candidate x JOIN main_information m ON m.section_revision_id=x.revision_id
 JOIN production_site site ON site.main_information_id=m.id JOIN dictionary_entry r ON r.id=site.region_id WHERE x.kind='main_information' GROUP BY r.code
 UNION ALL SELECT 'commodity_group',g.code,count(DISTINCT x.profile_id) FROM candidate x JOIN product_line l ON l.section_revision_id=x.revision_id
 JOIN dictionary_entry t ON t.id=l.commodity_type_id JOIN dictionary_entry g ON g.id=t.parent_entry_id WHERE x.kind='products' GROUP BY g.code)
 SELECT jsonb_build_object('newRegistrations',(SELECT count(*) FROM profiles WHERE (registered_at AT TIME ZONE 'Asia/Almaty')::date BETWEEN begin_on AND end_on),
 'counts',coalesce((SELECT jsonb_agg(to_jsonb(counts) ORDER BY dimension,dimension_key) FROM counts),'[]'::jsonb)) INTO captured;
 INSERT INTO audit_entries(id,at,action,object_type,object_id,outcome,diff) VALUES(aid,taken,'activity.snapshot.created','activity_snapshot',sid::text,'ok',
 jsonb_build_object('period',p_period,'periodStart',begin_on,'periodEnd',end_on,'after',captured));
 INSERT INTO activity_snapshot VALUES(sid,p_period,begin_on,end_on,(captured->>'newRegistrations')::integer,taken,aid);
 INSERT INTO activity_snapshot_count SELECT gen_random_uuid(),sid,dimension,dimension_key,manufacturer_count
 FROM jsonb_to_recordset(captured->'counts') AS c(dimension text,dimension_key text,manufacturer_count integer);
 RETURN sid; END $$;
-- Coordinate an address with account insertion/role/email changes without locking every platform account.
CREATE FUNCTION quarterly_recipient_identity_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE key text; BEGIN
 FOR key IN SELECT DISTINCT v FROM unnest(ARRAY[lower(btrim(NEW.email)),CASE WHEN TG_OP='UPDATE' THEN lower(btrim(OLD.email)) ELSE NULL END]) v WHERE v IS NOT NULL ORDER BY v LOOP
 PERFORM pg_advisory_xact_lock(hashtextextended('notification-recipient:'||key,0)); END LOOP; RETURN NEW; END $$;
CREATE TRIGGER quarterly_recipient_identity_changed BEFORE INSERT OR UPDATE OF email,role,organization_id,state,locale ON user_accounts FOR EACH ROW EXECUTE FUNCTION quarterly_recipient_identity_changed();
CREATE FUNCTION quarterly_lock_recipient(p_key text,p_orgs uuid[]) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 BEGIN
 PERFORM id FROM user_accounts WHERE organization_id=ANY(p_orgs) OR lower(btrim(email))=p_key ORDER BY id FOR NO KEY UPDATE;
 PERFORM pg_advisory_xact_lock(hashtextextended('notification-recipient:'||p_key,0));
 -- A matching newly inserted account, after the address lock wait, also participates in the current decision.
 PERFORM id FROM user_accounts WHERE lower(btrim(email))=p_key ORDER BY id FOR NO KEY UPDATE;
 PERFORM id FROM organizations WHERE id=ANY(p_orgs) ORDER BY id FOR SHARE;
 PERFORM site_survey_lock_notification_policy();
 END $$;
-- Reconciliation accepts immutable accepted-journal proof only. Absence is explicitly unresolved,
-- never an assertion that SMTP did not send, and does not release a quota reservation.
CREATE FUNCTION quarterly_reconcile_mail(p_kind text,p_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 DECLARE n quarterly_notice_outbox; m quarterly_mail_attempt; b certificate_expiry_batch; proved boolean; BEGIN
 IF p_kind='quarterly' THEN
 SELECT * INTO m FROM quarterly_mail_attempt WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_reconciliation_missing'; END IF;
 SELECT * INTO STRICT n FROM quarterly_notice_outbox WHERE id=m.outbox_id;
 SELECT EXISTS(SELECT 1 FROM notification WHERE dedup_key=CASE n.kind WHEN 'quarter_notice' THEN 'NOT-12' WHEN 'second_notice' THEN 'NOT-15' ELSE 'NOT-16' END||E'\n'||'freshness:'||n.id::text||E'\n'||m.recipient_key
 AND related_object_type='quarterly_notice' AND related_object_id=n.id) INTO proved;
 IF proved THEN PERFORM quarterly_accept_delivery(m.id); END IF;
 ELSIF p_kind='certificate' THEN
 SELECT * INTO b FROM certificate_expiry_batch WHERE id=p_id;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_reconciliation_missing'; END IF;
 SELECT EXISTS(SELECT 1 FROM notification WHERE dedup_key='NOT-06'||E'\n'||'certificate-expiry:'||b.local_day::text||E'\n'||b.recipient_key
 AND related_object_type='certificate_expiry_batch' AND related_object_id=b.id) INTO proved;
 IF proved THEN PERFORM quarterly_certificate_accept(b.id); UPDATE certificate_expiry_attempt SET disposition='accepted' WHERE batch_id=b.id AND disposition in('started','uncertain'); END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='quarterly_reconciliation_kind'; END IF;
 RETURN proved;
 END $$;
