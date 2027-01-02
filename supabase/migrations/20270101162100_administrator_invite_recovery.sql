-- Recover only a reservation made by the current, still authorized actor.
-- The original provider marker, not an email match alone, identifies the account.
CREATE FUNCTION public.pending_directory_recoveries(p_actor uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('request',d.request_id,'name',d.target_name,
    'email',d.email,'role',d.target_role,'organization',o.name,'campus',i.name)
    ORDER BY d.reserved_at),'[]'::jsonb)
  FROM public.users a JOIN skillarc_private.directory_invites d ON d.actor=a.id
  JOIN skillarc_private.directory_changes c ON c.actor=d.actor AND c.request_id=d.request_id
  JOIN public.organizations o ON o.id=d.organization_id
  LEFT JOIN public.institutions i ON i.id=d.institution_id AND i.organization_id=o.id
  WHERE a.id=p_actor AND a.is_active AND d.target_id IS NULL
    AND ((d.status='RESERVED' AND c.result->>'status'='102')
      OR (d.status='ABORTED' AND c.result->>'status'='409'))
    AND c.payload->>'action'='invite' AND d.reserved_at<=clock_timestamp()-interval '5 minutes'
    AND ((a.role='SUPER_ADMIN' AND d.target_role='ORG_ADMIN' AND d.institution_id IS NULL)
      OR (a.role='ORG_ADMIN' AND a.organization_id=d.organization_id
        AND d.target_role='INSTITUTION_ADMIN' AND i.id IS NOT NULL))
    AND NOT EXISTS(SELECT FROM public.users u WHERE lower(btrim(u.email))=d.email)
    AND 1=(SELECT count(*) FROM auth.users u WHERE u.raw_user_meta_data->>'directory_reservation'=d.binding::text)
    AND EXISTS(SELECT FROM auth.users u WHERE u.raw_user_meta_data->>'directory_reservation'=d.binding::text
      AND lower(u.email)=d.email AND u.invited_at IS NOT NULL AND u.created_at>=d.reserved_at-interval '1 second'
      AND u.last_sign_in_at IS NULL AND u.email_confirmed_at IS NULL
      AND NOT EXISTS(SELECT FROM public.users p WHERE p.id=u.id))
$$;
REVOKE ALL ON FUNCTION public.pending_directory_recoveries(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pending_directory_recoveries(uuid) TO service_role;

CREATE FUNCTION public.recover_directory_invite(p_actor uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a public.users%ROWTYPE;
  d skillarc_private.directory_invites%ROWTYPE;
  identity_id uuid;
  outcome jsonb;
BEGIN
  SELECT * INTO a FROM public.users WHERE id=p_actor AND is_active
    AND role IN ('SUPER_ADMIN','ORG_ADMIN') FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO d FROM skillarc_private.directory_invites WHERE actor=p_actor AND request_id=p_request FOR UPDATE;
  IF NOT FOUND OR NOT ((a.role='SUPER_ADMIN' AND d.target_role='ORG_ADMIN' AND d.institution_id IS NULL)
    OR (a.role='ORG_ADMIN' AND a.organization_id=d.organization_id AND d.target_role='INSTITUTION_ADMIN'
      AND EXISTS(SELECT FROM public.institutions WHERE id=d.institution_id AND organization_id=d.organization_id)))
    OR NOT EXISTS(SELECT FROM public.organizations WHERE id=d.organization_id) THEN RAISE insufficient_privilege; END IF;
  IF d.target_id IS NOT NULL OR d.reserved_at>clock_timestamp()-interval '5 minutes'
    OR NOT EXISTS(SELECT FROM skillarc_private.directory_changes WHERE actor=p_actor AND request_id=p_request
      AND payload->>'action'='invite'
      AND ((d.status='RESERVED' AND result->>'status'='102')
        OR (d.status='ABORTED' AND result->>'status'='409'))) THEN RAISE unique_violation; END IF;
  PERFORM pg_advisory_xact_lock(88457,hashtext(d.email));
  IF EXISTS(SELECT FROM public.users WHERE lower(btrim(email))=d.email) THEN RAISE unique_violation; END IF;
  -- Count all marker-bearing identities, not just those matching the remaining checks.
  IF (SELECT count(*) FROM auth.users WHERE raw_user_meta_data->>'directory_reservation'=d.binding::text)<>1
    THEN RAISE unique_violation; END IF;
  SELECT id INTO identity_id FROM auth.users WHERE raw_user_meta_data->>'directory_reservation'=d.binding::text
    AND lower(email)=d.email AND invited_at IS NOT NULL AND created_at>=d.reserved_at-interval '1 second'
    AND last_sign_in_at IS NULL AND email_confirmed_at IS NULL FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT FROM public.users WHERE id=identity_id) THEN RAISE unique_violation; END IF;
  INSERT INTO public.users(id,organization_id,institution_id,role,name,email,is_active)
    VALUES(identity_id,d.organization_id,d.institution_id,d.target_role,d.target_name,d.email,true);
  UPDATE skillarc_private.directory_invites SET target_id=identity_id,status='FAILED',completed_at=clock_timestamp()
    WHERE actor=p_actor AND request_id=p_request;
  outcome:=jsonb_build_object('id',identity_id,'delivery','failed','status',202);
  UPDATE skillarc_private.directory_changes SET result=outcome WHERE actor=p_actor AND request_id=p_request;
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
    VALUES(p_actor,'ADMINISTRATOR_INVITED','ADMINISTRATOR',identity_id,jsonb_build_object(
      'role',d.target_role,'organization_id',d.organization_id,'institution_id',d.institution_id,
      'recovered',true),clock_timestamp() AT TIME ZONE 'UTC');
  RETURN outcome;
END $$;
REVOKE ALL ON FUNCTION public.recover_directory_invite(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.recover_directory_invite(uuid,uuid) TO service_role;

-- A resend already has a target. If it stops before binding, display its
-- reservation as pending and then retryable using the usual resend control.
CREATE OR REPLACE FUNCTION public.administration_directory()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  WITH actor AS MATERIALIZED (
    SELECT id,organization_id,role FROM public.users
    WHERE id=auth.uid() AND is_active AND (role='SUPER_ADMIN'
      OR (role='ORG_ADMIN' AND organization_id IS NOT NULL))
  ), organizations AS MATERIALIZED (
    SELECT o.id,o.name,o.org_type,o.features,o.revision,o.created_at FROM public.organizations o
    JOIN actor a ON a.role='SUPER_ADMIN' OR o.id=a.organization_id
  ), campuses AS MATERIALIZED (
    SELECT i.id,i.name,i.domain,i.organization_id,i.academic_time_zone,i.revision,i.created_at,
      (SELECT count(*) FROM public.users u WHERE u.institution_id=i.id AND u.organization_id=i.organization_id) AS user_count
    FROM public.institutions i JOIN organizations o ON i.organization_id=o.id
  ), administrators AS MATERIALIZED (
    SELECT u.id,u.name,u.email,u.institution_id,u.organization_id,u.role,u.is_active,
      u.membership_revision AS revision,u.created_at,
      CASE WHEN NOT u.is_active THEN 'revoked'
           WHEN identity.last_sign_in_at IS NOT NULL THEN 'active'
           WHEN d.status='FAILED'
             OR (d.status IN ('RESERVED','SENDING') AND d.reserved_at<=now()-interval '5 minutes') THEN 'failed'
           WHEN d.status='RESERVED' THEN 'sending'
           WHEN d.status='SENT' THEN 'sent'
           WHEN d.status='SENDING' THEN 'sending'
           ELSE 'assigned' END AS delivery
    FROM public.users u JOIN actor a ON
      (a.role='SUPER_ADMIN' AND u.role='ORG_ADMIN')
      OR (a.role='ORG_ADMIN' AND u.role='INSTITUTION_ADMIN' AND u.organization_id=a.organization_id
          AND EXISTS(SELECT FROM campuses c WHERE c.id=u.institution_id))
    LEFT JOIN auth.users identity ON identity.id=u.id
    LEFT JOIN LATERAL (
      SELECT status,reserved_at FROM skillarc_private.directory_invites
      WHERE target_id=u.id AND target_role=u.role AND organization_id=u.organization_id
      AND institution_id IS NOT DISTINCT FROM u.institution_id AND status<>'ABORTED'
      ORDER BY reserved_at DESC LIMIT 1
    ) d ON true
  )
  SELECT jsonb_build_object(
    'role',a.role,
    'totals',(SELECT jsonb_build_object(
      'faculty',count(*) FILTER (WHERE m.role IN ('FACULTY','HOD','PROGRAM_HEAD')),
      'students',count(*) FILTER (WHERE m.role='STUDENT'),
      'active',count(*) FILTER (WHERE m.is_active),
      'users',count(*)) FROM public.users m
      WHERE a.role='SUPER_ADMIN' OR m.organization_id=a.organization_id),
    'organizations',coalesce((SELECT jsonb_agg(to_jsonb(o) ORDER BY o.name,o.id) FROM organizations o),'[]'::jsonb),
    'campuses',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.name,c.id) FROM campuses c),'[]'::jsonb),
    'administrators',coalesce((SELECT jsonb_agg(to_jsonb(u) ORDER BY u.name,u.id) FROM administrators u),'[]'::jsonb)
  ) FROM actor a
$$;
