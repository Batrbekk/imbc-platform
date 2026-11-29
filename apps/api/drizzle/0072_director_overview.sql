-- GEN-08, OPR-31, AUD-01. A session-bound, aggregate-only report; no direct SELECT on conversation identities.
CREATE FUNCTION public.portal_director_overview(a uuid,o uuid,sid uuid,proof text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE result jsonb; sidp text; expires timestamptz; captured timestamptz;
BEGIN
 IF a IS NULL OR o IS NULL OR sid IS NULL OR proof IS NULL OR octet_length(proof)<>43 THEN RETURN NULL; END IF;
 -- A chosen UUID, the cookie digest stored by the BFF, or another user's session are not credentials.
 SELECT s.idp_session_id INTO sidp FROM public.sessions s WHERE s.id=sid AND s.user_id=a
 AND s.token_hash=encode(sha256(convert_to(proof,'UTF8')),'hex');
 IF sidp IS NULL THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('idp-sid:'||sidp,0));
 SELECT least(s.expires_at, s.last_seen_at+interval '30 minutes') INTO expires FROM public.user_accounts u
 JOIN public.organizations org ON org.id=u.organization_id JOIN public.sessions s ON s.user_id=u.id AND s.id=sid
 JOIN public.responsibility_acceptances accept ON accept.user_id=u.id AND accept.text_version='1'
 WHERE u.id=a AND u.organization_id=o AND u.role='director' AND u.state='active' AND org.type='imbc'
 AND s.idp_session_id=sidp AND s.token_hash=encode(sha256(convert_to(proof,'UTF8')),'hex') AND s.idp_auth_time IS NOT NULL
 AND s.mfa_passed AND s.auth_version=u.auth_version
 AND (u.credentials_changed_at IS NULL OR s.idp_auth_time>=date_trunc('second',u.credentials_changed_at))
 AND (u.idp_logged_out_at IS NULL OR s.idp_auth_time>u.idp_logged_out_at)
 AND NOT EXISTS(SELECT 1 FROM public.revoked_idp_sessions revoked WHERE revoked.sid=sidp)
 AND (SELECT bool_and(p.effect='allow' AND p.condition='none') FROM public.policy_rule p
      WHERE p.role='director' AND p.action='dashboard.director_summary' AND p.data_class='c_imbc')
 AND (SELECT bool_and(p.effect='allow' AND p.condition='none') FROM public.policy_rule p
      WHERE p.role='director' AND p.action='dashboard.read' AND p.data_class='a_register')
 FOR SHARE OF u,org,s,accept;
 captured=clock_timestamp();
 IF expires IS NULL OR expires<=captured THEN RETURN NULL; END IF;
 WITH company AS (
  SELECT count(*)::int total,count(*) FILTER(WHERE p.verified_at IS NOT NULL)::int verified
  FROM public.manufacturer_profile p JOIN public.organizations org ON org.id=p.organization_id AND org.type='manufacturer'
 ),inquiry AS (
  SELECT count(*)::int total,count(*) FILTER(WHERE state='replied')::int replied,count(*) FILTER(WHERE state='waiting')::int waiting,count(*) FILTER(WHERE state='closed')::int closed
  FROM (SELECT CASE WHEN old.status='closed' AND old.reply IS NULL THEN 'closed' WHEN t.replied THEN 'replied' ELSE 'waiting' END state
   FROM public.portal_inquiry t LEFT JOIN public.imbc_request old ON old.id=t.old_imbc) counted
 ),surveys AS (
  SELECT count(*) FILTER(WHERE event.at>captured-interval '168 hours')::int current_count,count(*) FILTER(WHERE event.at<=captured-interval '168 hours')::int previous_count
  FROM public.site_survey_operation op JOIN public.audit_entries event ON event.id=op.audit_entry_id AND event.action=op.action AND event.outcome='ok'
  WHERE op.action='site_survey.created' AND event.at>captured-interval '336 hours' AND event.at<=captured
 )
 SELECT jsonb_build_object('verification',jsonb_build_object('total',c.total,'verified',c.verified,'unverified',c.total-c.verified),
  'inquiries',jsonb_build_object('total',i.total,'waiting',i.waiting,'replied',i.replied,'closedWithoutReply',i.closed),
  'surveys',jsonb_build_object('current',s.current_count,'previous',s.previous_count),
  'generatedAt',to_char(captured AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) INTO result FROM company c,inquiry i,surveys s;
 IF expires<=clock_timestamp() THEN RETURN NULL; END IF;
 RETURN result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.portal_director_overview(uuid,uuid,uuid,text) FROM PUBLIC;
