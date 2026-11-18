-- Stage 8 NOT25/MIG15. Additive to immutable import 41; no fabricated holes 38–40.

-- Take this before examining current identity, mailbox, or rule facts. The
-- joined installation uses 39's fence, not a second competing writer trigger.
-- The separately exercised 0–37 + 41/42 cohort uses a bounded relation lock.
CREATE FUNCTION migration_invite_identity_fence(writes_account boolean) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp SET lock_timeout='2s' AS $$
BEGIN
 IF to_regprocedure('public.request_identity_snapshot_lock()') IS NOT NULL THEN
  IF writes_account THEN
   -- Provisioning must take the same writer lock before it calls the IdP,
   -- not upgrade a shared lock after making an external side effect.
   PERFORM pg_catalog.pg_advisory_xact_lock(7390039,1);
  ELSE
   PERFORM public.request_identity_snapshot_lock();
  END IF;
 ELSE
  IF writes_account THEN LOCK TABLE public.user_accounts IN SHARE ROW EXCLUSIVE MODE;
  ELSE LOCK TABLE public.user_accounts IN SHARE MODE;
  END IF;
  LOCK TABLE public.organizations,public.notification_rule IN SHARE MODE;
 END IF;
END$$;

-- Hold current authority throughout each external side effect, not only an HTTP/process policy cache.
CREATE FUNCTION migration_invite_authority(actor uuid) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE organization uuid;
BEGIN
 LOCK TABLE policy_rule IN SHARE MODE;
 SELECT a.organization_id INTO organization FROM user_accounts a JOIN organizations o ON o.id=a.organization_id
 WHERE a.id=actor AND a.state='active' AND a.role='administrator' AND o.type='imbc';
 IF organization IS NULL THEN RAISE EXCEPTION 'Migration invitation authority denied' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM policy_rule WHERE role='administrator' AND data_class='e_administration'
 AND action='migration.invite' AND condition='none' AND effect='allow' FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM policy_rule WHERE role='administrator' AND data_class='e_administration'
 AND action='migration.invite' AND effect='deny') THEN
 RAISE EXCEPTION 'Migration invitation authority denied' USING ERRCODE='42501';END IF;
 RETURN organization;
END$$;

CREATE FUNCTION migration_invite_current_batch(actor uuid) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM migration_invite_authority(actor);
 RETURN (
   SELECT a.batch_id FROM import_apply_run a
   JOIN import_attestation i ON i.id=a.acceptance_id AND i.batch_id=a.batch_id AND i.kind='imbc_acceptance'
   JOIN import_attestation s ON s.id=a.sme_seal_id AND s.batch_id=a.batch_id AND s.kind='sme_seal'
   WHERE a.source_kind='manufacturer' AND a.manifest_sha256=i.manifest_sha256
   AND a.manifest_sha256=s.manifest_sha256 AND i.manifest=s.manifest
 );
END$$;

-- Only the exact accepted manifest is a source. Never return original raw/business/resolution documents.
CREATE FUNCTION migration_invite_plan(actor uuid,batch uuid,selected_profile uuid DEFAULT NULL) RETURNS SETOF jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE applied import_apply_run%ROWTYPE; approved import_attestation%ROWTYPE; sealed import_attestation%ROWTYPE;
BEGIN
 PERFORM migration_invite_authority(actor);
 SELECT * INTO applied FROM import_apply_run WHERE batch_id=batch AND source_kind='manufacturer' FOR SHARE;
 IF applied.id IS NULL THEN RAISE EXCEPTION 'Accepted applied manufacturer batch required' USING ERRCODE='23514', CONSTRAINT='migration_invite_accepted_batch';END IF;
 SELECT * INTO approved FROM import_attestation WHERE id=applied.acceptance_id AND batch_id=batch AND kind='imbc_acceptance' FOR SHARE;
 SELECT * INTO sealed FROM import_attestation WHERE id=applied.sme_seal_id AND batch_id=batch AND kind='sme_seal' FOR SHARE;
 IF approved.id IS NULL OR sealed.id IS NULL OR approved.manifest_sha256<>applied.manifest_sha256
 OR sealed.manifest_sha256<>applied.manifest_sha256 OR approved.manifest<>sealed.manifest THEN
 RAISE EXCEPTION 'Accepted immutable manifest required' USING ERRCODE='23514', CONSTRAINT='migration_invite_accepted_batch';END IF;
 RETURN QUERY WITH companies AS (
 SELECT DISTINCT s.detail#>'{manufacturer,company}' c FROM jsonb_array_elements(approved.manifest)m
 JOIN import_resolution s ON s.id=(m->>'resolutionId')::uuid AND s.batch_id=batch AND s.row_id=(m->>'rowId')::uuid
 WHERE s.detail->>'outcome'<>'rejected' AND s.detail#>'{manufacturer,company}' IS NOT NULL
 ), scopes AS (
 SELECT t.id import_target_id,t.target_id profile_id,t.organization_id,t.scope_key bin,
 jsonb_agg(DISTINCT jsonb_build_object('name',c->>'legalName','loginEmail',c->>'loginEmail',
 'decision',c->>'loginEmailDecision','companyEmail',c->>'companyEmail','contacts',
 (SELECT coalesce(jsonb_agg(DISTINCT lower(e#>>'{}') ORDER BY lower(e#>>'{}')),'[]'::jsonb)
 FROM jsonb_array_elements(coalesce(c->'contacts','[]')) contact
 CROSS JOIN LATERAL jsonb_array_elements(coalesce(contact->'emails','[]')) e))) choices
 FROM import_target t JOIN manufacturer_profile p ON p.id=t.target_id AND p.organization_id=t.organization_id
 JOIN organizations o ON o.id=p.organization_id JOIN companies ON c->>'bin'=t.scope_key
 WHERE t.batch_id=batch AND t.target_kind='manufacturer_profile' AND o.type='manufacturer' AND o.bin=t.scope_key
 AND (selected_profile IS NULL OR p.id=selected_profile)
 AND p.migrated AND p.source='migration' AND p.migration_flags->>'sourceBatchId'=batch::text
 GROUP BY t.id,t.target_id,t.organization_id,t.scope_key
 ) SELECT jsonb_build_object('batchId',batch,'applyRunId',applied.id,'acceptanceId',approved.id,'smeSealId',sealed.id,
 'manifestSha256',applied.manifest_sha256,'importTargetId',import_target_id,'profileId',profile_id,'organizationId',organization_id,'bin',bin,
 'companyName',CASE WHEN jsonb_array_length(choices)=1 THEN choices->0->>'name' END,
 'loginEmail',CASE WHEN jsonb_array_length(choices)=1 THEN choices->0->>'loginEmail' END,
 'companyEmail',CASE WHEN jsonb_array_length(choices)=1 THEN choices->0->>'companyEmail' END,
 'contacts',CASE WHEN jsonb_array_length(choices)=1 THEN choices->0->'contacts' ELSE '[]'::jsonb END,
 'loginEmailDecisionSha256',CASE WHEN jsonb_array_length(choices)=1 AND choices->0->>'decision' IS NOT NULL
 THEN encode(sha256(convert_to(choices->0->>'decision','UTF8')),'hex') ELSE NULL END,
 'planSha256',encode(sha256(convert_to(choices::text,'UTF8')),'hex'),
 'eligible',jsonb_array_length(choices)=1 AND nullif(choices->0->>'loginEmail','') IS NOT NULL
 AND nullif(choices->0->>'decision','') IS NOT NULL AND coalesce(((choices->0->>'loginEmail'=choices->0->>'companyEmail')
 OR choices->0->'contacts' ? (choices->0->>'loginEmail')),false),
 'reason',CASE WHEN jsonb_array_length(choices)<>1 THEN 'ambiguous_approved_company'
 WHEN nullif(choices->0->>'loginEmail','') IS NULL THEN 'missing_approved_login_email'
 WHEN nullif(choices->0->>'decision','') IS NULL THEN 'missing_approved_login_decision'
 WHEN NOT coalesce((choices->0->>'loginEmail'=choices->0->>'companyEmail')
  OR choices->0->'contacts' ? (choices->0->>'loginEmail'),false) THEN 'invalid_approved_login' ELSE NULL END)
 FROM scopes ORDER BY bin;
END$$;

CREATE TABLE migration_invitation_run(
 id uuid PRIMARY KEY,batch_id uuid NOT NULL REFERENCES import_batch(id),apply_run_id uuid NOT NULL REFERENCES import_apply_run(id),
 acceptance_id uuid NOT NULL REFERENCES import_attestation(id),sme_seal_id uuid NOT NULL REFERENCES import_attestation(id),
 manifest_sha256 text NOT NULL,import_target_id uuid NOT NULL REFERENCES import_target(id),profile_id uuid NOT NULL,
 organization_id uuid NOT NULL,login_email text NOT NULL,company_name text NOT NULL,locale locale NOT NULL DEFAULT 'kk',
 plan_sha256 text NOT NULL,requested_by uuid NOT NULL REFERENCES user_accounts(id),created_at timestamptz NOT NULL DEFAULT now(),
 audit_entry_id uuid NOT NULL REFERENCES audit_entries(id),
 FOREIGN KEY(profile_id,organization_id) REFERENCES manufacturer_profile(id,organization_id),
 UNIQUE(batch_id,profile_id),CHECK(manifest_sha256~'^[0-9a-f]{64}$'AND plan_sha256~'^[0-9a-f]{64}$'),
 CHECK(login_email=lower(login_email))
);
CREATE TABLE migration_invitation_recipient(
 id uuid PRIMARY KEY,run_id uuid NOT NULL REFERENCES migration_invitation_run(id),email text NOT NULL,
 kind text NOT NULL CHECK(kind IN('password','notice')),UNIQUE(run_id,email),CHECK(email=lower(email))
);
CREATE TABLE migration_invitation_event(
 id uuid PRIMARY KEY,run_id uuid NOT NULL REFERENCES migration_invitation_run(id),kind text NOT NULL CHECK(kind IN('provisioned','delivered')),
 recipient_id uuid REFERENCES migration_invitation_recipient(id),account_id uuid NOT NULL REFERENCES user_accounts(id),
 audit_entry_id uuid NOT NULL REFERENCES audit_entries(id),created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((kind='provisioned' AND recipient_id IS NULL)OR(kind='delivered'AND recipient_id IS NOT NULL))
);
CREATE UNIQUE INDEX migration_invitation_provision_once ON migration_invitation_event(run_id)WHERE kind='provisioned';
CREATE UNIQUE INDEX migration_invitation_delivery_once ON migration_invitation_event(recipient_id)WHERE kind='delivered';

CREATE FUNCTION migration_invite_receipt_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE expected_kind text;run migration_invitation_run%ROWTYPE;plan jsonb;entry audit_entries%ROWTYPE;account user_accounts%ROWTYPE;recipient migration_invitation_recipient%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='migration_invitation_run' THEN run=NEW;ELSE SELECT * INTO run FROM migration_invitation_run WHERE id=NEW.run_id;END IF;
 SELECT p INTO plan FROM migration_invite_plan(run.requested_by,run.batch_id,run.profile_id)p;
 IF plan IS NULL OR NOT coalesce((plan->>'eligible')::boolean,false)
 OR plan->>'applyRunId'<>run.apply_run_id::text OR plan->>'acceptanceId'<>run.acceptance_id::text
 OR plan->>'smeSealId'<>run.sme_seal_id::text OR plan->>'manifestSha256'<>run.manifest_sha256
 OR plan->>'importTargetId'<>run.import_target_id::text OR plan->>'organizationId'<>run.organization_id::text
 OR plan->>'planSha256'<>run.plan_sha256 OR plan->>'loginEmail'<>run.login_email OR plan->>'companyName'<>run.company_name THEN
 RAISE EXCEPTION 'Exact accepted invitation plan required' USING ERRCODE='23514';END IF;
 IF TG_TABLE_NAME='migration_invitation_recipient' THEN
 IF (NEW.kind='password'AND NEW.email<>run.login_email)OR(NEW.kind='notice'AND
 (NEW.email=run.login_email OR NOT coalesce(plan->'contacts'?NEW.email OR plan->>'companyEmail'=NEW.email,false))) THEN
 RAISE EXCEPTION 'Sealed invitation recipient required' USING ERRCODE='23514';END IF;RETURN NEW;END IF;
 IF TG_TABLE_NAME='migration_invitation_run' THEN expected_kind='requested';ELSE expected_kind=NEW.kind;END IF;
 SELECT * INTO entry FROM audit_entries WHERE id=NEW.audit_entry_id;
 IF entry.id IS NULL OR entry.user_id IS DISTINCT FROM run.requested_by OR entry.organization_id IS DISTINCT FROM migration_invite_authority(run.requested_by)
 OR entry.action<>'migration.invite'OR entry.object_type<>'migration_invitation'OR entry.object_id<>run.id::text OR entry.outcome<>'ok'
 OR entry.diff->>'kind' IS DISTINCT FROM expected_kind
 OR NOT EXISTS(SELECT 1 FROM audit_entries WHERE id=entry.id AND xmin::text::numeric=mod(pg_current_xact_id()::text::numeric,4294967296)) THEN
 RAISE EXCEPTION 'Current causal invitation audit required' USING ERRCODE='23514';END IF;
 IF TG_TABLE_NAME='migration_invitation_event'THEN
 SELECT * INTO account FROM user_accounts WHERE id=NEW.account_id;
 IF account.id IS NULL OR account.organization_id<>run.organization_id OR account.role<>'manufacturer' OR account.email<>run.login_email
 OR account.state NOT IN ('active','invited') OR account.idp_subject IS NULL THEN
 RAISE EXCEPTION 'Current manufacturer identity required' USING ERRCODE='23514';END IF;
 IF NEW.kind='delivered'THEN SELECT * INTO recipient FROM migration_invitation_recipient WHERE id=NEW.recipient_id AND run_id=run.id;
 IF recipient.id IS NULL OR NOT EXISTS(SELECT 1 FROM migration_invitation_event WHERE run_id=run.id AND kind='provisioned'AND account_id=account.id)THEN
 RAISE EXCEPTION 'Provisioned recipient required' USING ERRCODE='23514';END IF;
 IF EXISTS(SELECT 1 FROM user_accounts WHERE lower(email)=recipient.email AND role='observer') OR
 NOT EXISTS(SELECT 1 FROM notification_rule WHERE code='NOT-01' AND enabled AND recipient_rule='person') THEN
 RAISE EXCEPTION 'Current invitation recipient and rule required' USING ERRCODE='23514';END IF;
 END IF;
 IF (NEW.kind='provisioned' OR recipient.kind='password')
 AND (account.state<>'invited' OR account.last_sign_in_at IS NOT NULL OR account.credentials_changed_at IS NOT NULL OR account.inactive_since IS NOT NULL) THEN
 RAISE EXCEPTION 'Initial manufacturer identity required' USING ERRCODE='23514';END IF;
 END IF;RETURN NEW;
END$$;
CREATE TRIGGER migration_invitation_run_guard BEFORE INSERT ON migration_invitation_run FOR EACH ROW EXECUTE FUNCTION migration_invite_receipt_guard();
CREATE TRIGGER migration_invitation_recipient_guard BEFORE INSERT ON migration_invitation_recipient FOR EACH ROW EXECUTE FUNCTION migration_invite_receipt_guard();
CREATE TRIGGER migration_invitation_event_guard BEFORE INSERT ON migration_invitation_event FOR EACH ROW EXECUTE FUNCTION migration_invite_receipt_guard();
CREATE FUNCTION migration_invite_immutable() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'Immutable invitation evidence' USING ERRCODE='23514';END$$;
CREATE TRIGGER migration_invitation_run_immutable BEFORE UPDATE OR DELETE ON migration_invitation_run FOR EACH ROW EXECUTE FUNCTION migration_invite_immutable();
CREATE TRIGGER migration_invitation_recipient_immutable BEFORE UPDATE OR DELETE ON migration_invitation_recipient FOR EACH ROW EXECUTE FUNCTION migration_invite_immutable();
CREATE TRIGGER migration_invitation_event_immutable BEFORE UPDATE OR DELETE ON migration_invitation_event FOR EACH ROW EXECUTE FUNCTION migration_invite_immutable();
REVOKE ALL ON FUNCTION migration_invite_identity_fence(boolean),migration_invite_authority(uuid),migration_invite_current_batch(uuid),migration_invite_plan(uuid,uuid,uuid),migration_invite_receipt_guard(),migration_invite_immutable() FROM PUBLIC;
