-- The journal can identify an inquiry by its public number without reading its subject, author or correspondence.
CREATE FUNCTION public.admin_audit_inquiry_number(reader uuid, event_id uuid) RETURNS text
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT CASE WHEN i.origin='manufacturer' THEN 'MFR-REQ-' ELSE 'REQ-' END ||
    CASE WHEN i.number<10000 THEN lpad(i.number::text,4,'0') ELSE i.number::text END
  FROM public.user_accounts u JOIN public.organizations o ON o.id=u.organization_id
  JOIN public.audit_entries e ON e.id=event_id AND e.object_type='inquiry' AND e.outcome IN ('ok','success')
    AND e.action IN ('inquiry.created','inquiry.message_added','inquiry.read_marked')
  JOIN public.portal_inquiry i ON i.id=CASE WHEN e.object_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN e.object_id::uuid END
  WHERE u.id=reader AND u.role='administrator' AND u.state='active' AND o.type='imbc'
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_audit_inquiry_number(uuid,uuid) FROM PUBLIC;
