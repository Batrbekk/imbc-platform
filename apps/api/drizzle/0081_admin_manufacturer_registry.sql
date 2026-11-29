CREATE TABLE "admin_registry_change" (
	"actor_id" uuid NOT NULL,
	"operation_key" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"archived" boolean NOT NULL,
	"previous_version" integer NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_registry_change_actor_id_operation_key_pk" PRIMARY KEY("actor_id","operation_key"),
	CONSTRAINT "admin_registry_previous_version_ck" CHECK ("admin_registry_change"."previous_version">=0)
);
--> statement-breakpoint
CREATE TABLE "admin_registry_state" (
	"profile_id" uuid PRIMARY KEY NOT NULL,
	"archived" boolean NOT NULL,
	"version" integer NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"changed_by" uuid NOT NULL,
	CONSTRAINT "admin_registry_version_ck" CHECK ("admin_registry_state"."version">0)
);
--> statement-breakpoint
ALTER TABLE "admin_registry_change" ADD CONSTRAINT "admin_registry_change_actor_id_user_accounts_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_registry_change" ADD CONSTRAINT "admin_registry_change_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_registry_state" ADD CONSTRAINT "admin_registry_state_profile_id_manufacturer_profile_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."manufacturer_profile"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_registry_state" ADD CONSTRAINT "admin_registry_state_changed_by_user_accounts_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."user_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- ADM-03 administrative archival is independent of a profile's review, inactivity and retained publication pins.
CREATE OR REPLACE FUNCTION public.catalog_projection_current(p_profile uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT NOT EXISTS(SELECT FROM public.admin_registry_state a WHERE a.profile_id=p_profile AND a.archived) AND
 EXISTS(SELECT 1 FROM public.manufacturer_profile p JOIN public.due_diligence_record d ON d.profile_id=p.id AND d.organization_id=p.organization_id
 WHERE p.id=p_profile AND p.status='verified' AND p.verified_at IS NOT NULL AND d.result IN('green','amber') AND public.catalog_projection_graph_valid(p.id))
$$;
--> statement-breakpoint
CREATE FUNCTION public.admin_registry_set(a uuid,o uuid,sid uuid,proof text,subject uuid,wanted boolean,expected int,op uuid,client_ip inet)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_version integer; was_archived boolean; remembered public.admin_registry_change%rowtype; stamp timestamptz;org uuid;
BEGIN
 IF public.portal_notice_actor(a,o,sid,proof) IS DISTINCT FROM 'administrator'::public.role THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(19761118,40);
 IF NOT EXISTS(SELECT FROM public.policy_rule r WHERE r.role='administrator' AND r.action='accounts.manage' AND r.data_class='e_administration' AND r.condition='none' AND r.effect='allow')
 OR EXISTS(SELECT FROM public.policy_rule r WHERE r.role='administrator' AND r.action='accounts.manage' AND r.data_class='e_administration' AND (r.condition<>'none' OR r.effect<>'allow')) THEN RETURN NULL; END IF;
 IF op IS NULL OR subject IS NULL OR wanted IS NULL OR expected IS NULL OR expected<0 THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('admin-registry:'||a::text||':'||op::text,0));
 SELECT p.organization_id INTO org FROM public.manufacturer_profile p JOIN public.organizations g ON g.id=p.organization_id AND g.type='manufacturer'
 WHERE p.id=subject FOR NO KEY UPDATE OF p;
 IF NOT FOUND THEN RETURN jsonb_build_object('error','not_found'); END IF;
 SELECT * INTO remembered FROM public.admin_registry_change WHERE actor_id=a AND operation_key=op;
 IF FOUND THEN
  IF remembered.profile_id<>subject OR remembered.archived<>wanted OR remembered.previous_version<>expected THEN RETURN jsonb_build_object('error','conflict'); END IF;
  RETURN jsonb_build_object('id',subject,'archived',wanted,'version',expected+1);
 END IF;
 SELECT s.version,s.archived INTO current_version,was_archived FROM public.admin_registry_state s WHERE s.profile_id=subject FOR UPDATE;
 IF coalesce(current_version,0)<>expected OR coalesce(was_archived,false)=wanted THEN RETURN jsonb_build_object('error','conflict'); END IF;
 stamp=clock_timestamp();
 INSERT INTO public.admin_registry_state(profile_id,archived,version,changed_at,changed_by) VALUES(subject,wanted,expected+1,stamp,a)
 ON CONFLICT(profile_id) DO UPDATE SET archived=excluded.archived,version=excluded.version,changed_at=excluded.changed_at,changed_by=excluded.changed_by;
 INSERT INTO public.admin_registry_change(actor_id,operation_key,profile_id,archived,previous_version,at) VALUES(a,op,subject,wanted,expected,stamp);
 INSERT INTO public.audit_entries(at,user_id,organization_id,action,object_type,object_id,outcome,diff,ip)
 VALUES(stamp,a,o,CASE WHEN wanted THEN 'manufacturer.archived' ELSE 'manufacturer.restored' END,'manufacturer_profile',subject::text,'ok',
 jsonb_build_object('before',jsonb_build_object('archived',coalesce(was_archived,false),'version',expected),'after',jsonb_build_object('archived',wanted,'version',expected+1)),client_ip);
 IF public.portal_notice_actor(a,o,sid,proof) IS DISTINCT FROM 'administrator'::public.role THEN RAISE EXCEPTION 'expired administrative session' USING ERRCODE='42501'; END IF;
 RETURN jsonb_build_object('id',subject,'archived',wanted,'version',expected+1);
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_registry_set(uuid,uuid,uuid,text,uuid,boolean,int,uuid,inet) FROM PUBLIC;
