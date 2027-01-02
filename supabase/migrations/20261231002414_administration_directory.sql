-- Administration is performed through an active, direct administrator.
-- Existing campuses have no reliable creation date. Do not infer one.
ALTER TABLE public.organizations ADD COLUMN revision integer NOT NULL DEFAULT 1;
ALTER TABLE public.institutions ADD COLUMN revision integer NOT NULL DEFAULT 1,
  ADD COLUMN created_at timestamptz;
ALTER TABLE public.institutions ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE public.users ADD COLUMN membership_revision integer NOT NULL DEFAULT 1;

-- A display name correction is a normal account edit. A manager who
-- was reading the old name must reconfirm before changing this membership.
CREATE FUNCTION skillarc_private.bump_directory_revision()
RETURNS trigger LANGUAGE plpgsql SET search_path=''
AS $$
BEGIN
  IF (OLD.role IN ('ORG_ADMIN','INSTITUTION_ADMIN') OR NEW.role IN ('ORG_ADMIN','INSTITUTION_ADMIN'))
    AND ROW(NEW.name,NEW.email,NEW.institution_id,NEW.organization_id,NEW.role,NEW.is_active)
      IS DISTINCT FROM ROW(OLD.name,OLD.email,OLD.institution_id,OLD.organization_id,OLD.role,OLD.is_active) THEN
    NEW.membership_revision:=OLD.membership_revision+1;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.bump_directory_revision() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER update_directory_revision BEFORE UPDATE OF name,email,institution_id,organization_id,role,is_active
  ON public.users FOR EACH ROW EXECUTE FUNCTION skillarc_private.bump_directory_revision();

-- Keep profile edits distinct from authority. A direct Data API update must
-- not move identities, alter a role, change sign-in status or edit an officer.
REVOKE INSERT,DELETE,TRUNCATE,UPDATE ON public.users,public.organizations,public.institutions
  FROM PUBLIC,anon,authenticated;
GRANT UPDATE(name,phone,profile_image_url,updated_at) ON public.users TO authenticated;
CREATE POLICY directory_profile_only ON public.users AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (role NOT IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN'))
  WITH CHECK (role NOT IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN'));

CREATE TABLE skillarc_private.directory_changes (
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  payload jsonb NOT NULL,
  result jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(actor,request_id)
);
CREATE TABLE skillarc_private.directory_invites (
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  institution_id uuid,
  target_role text NOT NULL CHECK (target_role IN ('ORG_ADMIN','INSTITUTION_ADMIN')),
  target_name text NOT NULL,
  email text NOT NULL,
  target_id uuid,
  binding uuid NOT NULL DEFAULT gen_random_uuid(),
  status text NOT NULL CHECK (status IN ('RESERVED','SENDING','SENT','FAILED','ABORTED')),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  PRIMARY KEY(actor,request_id)
);
CREATE INDEX directory_delivery_by_target ON skillarc_private.directory_invites(target_id,reserved_at DESC);
CREATE INDEX directory_delivery_by_address ON skillarc_private.directory_invites(email,reserved_at DESC);
ALTER TABLE skillarc_private.directory_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE skillarc_private.directory_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.directory_changes,skillarc_private.directory_invites
  FROM PUBLIC,anon,authenticated,service_role;


-- Authenticated users have no access to the request or delivery ledger.
-- Do not expose reasons to an administrator at a different level.
REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.audit_logs FROM PUBLIC,anon,authenticated;
CREATE POLICY directory_audit ON public.audit_logs AS RESTRICTIVE FOR SELECT TO authenticated
  USING (action NOT IN ('ORGANIZATION_CREATED','ORGANIZATION_UPDATED','INSTITUTION_CREATED','INSTITUTION_UPDATED',
      'ADMINISTRATOR_REVOKED','ADMINISTRATOR_INVITED','INVITATION_REISSUED')
    OR public.current_user_role()='SUPER_ADMIN'
    OR (user_id=(SELECT auth.uid()) AND public.current_user_role()='ORG_ADMIN'));

CREATE FUNCTION public.administration_directory()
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
           WHEN d.status='FAILED' OR (d.status='SENDING' AND d.reserved_at<now()-interval '5 minutes') THEN 'failed'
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
REVOKE ALL ON FUNCTION public.administration_directory() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.administration_directory() TO authenticated;

-- Only the website service may pass an actor ID. It uses the current direct
-- session. Take the actor row lock before rechecking access and idempotency.
CREATE FUNCTION public.change_directory(p_actor uuid,p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  a public.users%ROWTYPE;
  officer public.users%ROWTYPE;
  prior skillarc_private.directory_changes%ROWTYPE;
  original public.organizations%ROWTYPE;
  site public.institutions%ROWTYPE;
  request_key uuid:=(p->>'request')::uuid;
  operation text:=p->>'action';
  target uuid:=(p->>'id')::uuid;
  version integer:=(p->>'version')::integer;
  owner_id uuid:=(p->>'organization')::uuid;
  campus_id uuid:=(p->>'campus')::uuid;
  perm text:=p->>'role';
  label text:=btrim(p->>'name');
  address text:=lower(btrim(p->>'email'));
  domain_name text:=nullif(lower(btrim(p->>'domain')),'');
  can_choose text[]:=ARRAY['plagiarism','billing','placements','video_call','ai_evaluation',
    'report_cards','intake_cohorts','interventions','multi_week_timetable','admissions_workflow','direct_onboarding'];
  selected text[];
  action_name text;
  entity text;
  details jsonb:='{}';
  outcome jsonb;
  receipt uuid;
  was_create boolean:=target IS NULL;
BEGIN
  SELECT * INTO a FROM public.users WHERE id=p_actor AND is_active
    AND (role='SUPER_ADMIN' OR (role='ORG_ADMIN' AND organization_id IS NOT NULL)) FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF request_key IS NULL OR operation IS NULL OR operation NOT IN ('organization','campus','invite','resend','revoke') THEN
    RAISE invalid_parameter_value;
  END IF;
  IF operation='organization' AND a.role<>'SUPER_ADMIN' OR
     operation='campus' AND a.role='ORG_ADMIN' AND owner_id IS DISTINCT FROM a.organization_id THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT * INTO prior FROM skillarc_private.directory_changes WHERE actor=p_actor AND request_id=request_key;
  IF FOUND THEN
    IF prior.payload<>p OR (a.role='ORG_ADMIN' AND prior.organization_id<>a.organization_id) THEN
      RAISE unique_violation;
    END IF;
    IF prior.result->>'status'='102' AND prior.recorded_at<=clock_timestamp()-interval '5 minutes' THEN
      -- No automatic resend if an earlier connection was interrupted while sending.
      RAISE unique_violation;
    END IF;
    RETURN prior.result;
  END IF;

  IF operation IN ('campus','organization') THEN
    IF label IS NULL OR length(label) NOT BETWEEN 1 AND 160 OR label ~ '[[:cntrl:]]'
       OR ((target IS NULL)<>(version IS NULL)) THEN RAISE invalid_parameter_value; END IF;
    -- Serialize uniqueness checks without guessing which legacy duplicates to merge.
    PERFORM pg_advisory_xact_lock(88456,1);
    IF operation='organization' THEN
      IF (p->>'org_type') IS NULL OR (p->>'org_type') NOT IN ('college','school')
          OR jsonb_typeof(p->'features') IS DISTINCT FROM 'array' THEN RAISE invalid_parameter_value; END IF;
      selected:=ARRAY(SELECT DISTINCT feature FROM jsonb_array_elements_text(p->'features') feature ORDER BY feature);
      IF NOT selected <@ can_choose OR cardinality(selected)<>jsonb_array_length(p->'features')
        OR (p->>'org_type'='school' AND 'placements'=ANY(selected)) THEN RAISE invalid_parameter_value; END IF;
      IF NOT was_create THEN
        SELECT * INTO original FROM public.organizations WHERE id=target FOR UPDATE;
        IF NOT FOUND THEN RAISE no_data_found; END IF;
        IF original.revision<>version THEN RAISE unique_violation; END IF;
        selected:=selected||ARRAY(SELECT DISTINCT v FROM unnest(original.features) v
          WHERE v<>ALL(can_choose) ORDER BY v);
        details:=jsonb_build_object('previous_type',original.org_type,'previous_features',original.features);
      END IF;
      IF EXISTS(SELECT FROM public.organizations WHERE lower(btrim(name))=lower(label) AND id IS DISTINCT FROM target)
        AND (was_create OR lower(btrim(original.name))<>lower(label)) THEN RAISE unique_violation; END IF;
      IF was_create THEN
        INSERT INTO public.organizations(name,org_type,features) VALUES(label,p->>'org_type',selected)
          RETURNING id,revision INTO target,version;
      ELSE
        UPDATE public.organizations SET name=label,org_type=p->>'org_type',features=selected,revision=revision+1
          WHERE id=target RETURNING revision INTO version;
      END IF;
      owner_id:=target;
      entity:='ORGANIZATION';
      details:=details||jsonb_build_object('org_type',p->>'org_type','features',selected);
    ELSE
      IF domain_name IS NOT NULL AND (length(domain_name)>253 OR domain_name !~
         '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?([.][a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$') THEN
        RAISE invalid_parameter_value;
      END IF;
      PERFORM FROM public.organizations WHERE id=owner_id FOR KEY SHARE;
      IF NOT FOUND THEN RAISE no_data_found; END IF;
      IF NOT was_create THEN
        SELECT * INTO site FROM public.institutions WHERE id=target AND organization_id=owner_id FOR UPDATE;
        IF NOT FOUND THEN RAISE no_data_found; END IF;
        IF site.revision<>version THEN RAISE unique_violation; END IF;
      END IF;
      IF (domain_name IS NOT NULL AND lower(btrim(site.domain)) IS DISTINCT FROM domain_name
          AND EXISTS(SELECT FROM public.institutions WHERE lower(btrim(domain))=domain_name AND id IS DISTINCT FROM target))
        OR (lower(btrim(site.name)) IS DISTINCT FROM lower(label) AND EXISTS(
          SELECT FROM public.institutions WHERE organization_id=owner_id AND lower(btrim(name))=lower(label)
          AND id IS DISTINCT FROM target)) THEN RAISE unique_violation; END IF;
      IF was_create THEN
        INSERT INTO public.institutions(name,domain,organization_id) VALUES(label,domain_name,owner_id)
          RETURNING id,revision INTO target,version;
      ELSE
        UPDATE public.institutions SET name=label,domain=domain_name,revision=revision+1
          WHERE id=target AND organization_id=owner_id RETURNING revision INTO version;
      END IF;
      entity:='INSTITUTION';
      campus_id:=target;
    END IF;
    action_name:=entity||CASE WHEN was_create THEN '_CREATED' ELSE '_UPDATED' END;
    outcome:=jsonb_build_object('id',target,'revision',version,'status',CASE WHEN was_create THEN 201 ELSE 200 END);

  ELSE
    IF operation='invite' THEN
      IF NOT ((a.role='SUPER_ADMIN' AND perm='ORG_ADMIN' AND campus_id IS NULL)
        OR (a.role='ORG_ADMIN' AND perm='INSTITUTION_ADMIN' AND owner_id IS NULL)) OR perm IS NULL THEN
        RAISE insufficient_privilege;
      END IF;
      IF a.role='ORG_ADMIN' THEN
        SELECT * INTO site FROM public.institutions
          WHERE id=campus_id AND organization_id=a.organization_id FOR KEY SHARE;
        IF NOT FOUND THEN RAISE no_data_found; END IF;
        owner_id:=site.organization_id;
      ELSE
        PERFORM FROM public.organizations WHERE id=owner_id FOR KEY SHARE;
        IF NOT FOUND THEN RAISE no_data_found; END IF;
      END IF;
      IF label IS NULL OR length(label) NOT BETWEEN 1 AND 160 OR label ~ '[[:cntrl:]]'
        OR address IS NULL OR address !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
        OR length(address)>254 THEN RAISE invalid_parameter_value; END IF;
    ELSE
      SELECT u.* INTO officer FROM public.users u WHERE u.id=target AND u.id<>a.id AND (
        (a.role='SUPER_ADMIN' AND u.role='ORG_ADMIN' AND u.organization_id IS NOT NULL)
        OR (a.role='ORG_ADMIN' AND u.role='INSTITUTION_ADMIN' AND u.organization_id=a.organization_id AND EXISTS(
          SELECT FROM public.institutions i WHERE i.id=u.institution_id AND i.organization_id=a.organization_id
        ))) FOR UPDATE;
      IF NOT FOUND THEN RAISE no_data_found; END IF;
      IF officer.is_active IS NOT TRUE OR version IS DISTINCT FROM officer.membership_revision THEN
        RAISE unique_violation;
      END IF;
      owner_id:=officer.organization_id;
      campus_id:=officer.institution_id;
      address:=lower(btrim(officer.email));
      perm:=officer.role;
      label:=officer.name;
    END IF;
    entity:='ADMINISTRATOR';
    details:=jsonb_build_object('role',perm);
    IF operation='revoke' THEN
      IF nullif(btrim(p->>'reason'),'') IS NULL OR length(p->>'reason')>500 THEN RAISE invalid_parameter_value; END IF;
      UPDATE public.users SET is_active=false,membership_revision=membership_revision+1,
        updated_at=clock_timestamp() AT TIME ZONE 'UTC' WHERE id=target RETURNING membership_revision INTO version;
      details:=details||jsonb_build_object('from_active',true,'to_active',false,'reason',btrim(p->>'reason'));
      action_name:='ADMINISTRATOR_REVOKED';
      outcome:=jsonb_build_object('id',target,'revision',version,'status',200);
    ELSE
      -- Serialize reservations for the same address, including distinct organizations.
      PERFORM pg_advisory_xact_lock(88457,hashtext(address));
      IF EXISTS (SELECT FROM skillarc_private.directory_invites WHERE email=address
          AND status IN ('SENDING','RESERVED') AND reserved_at>clock_timestamp()-interval '5 minutes') THEN
        RAISE unique_violation;
      END IF;
      IF operation='invite' THEN
        IF EXISTS(SELECT FROM public.users WHERE lower(btrim(email))=address)
          OR EXISTS(SELECT FROM auth.users WHERE lower(email)=address) THEN RAISE unique_violation; END IF;
      ELSE
        -- Only the recorded invitation for this membership can be resent.
        IF NOT EXISTS(SELECT FROM skillarc_private.directory_invites
          WHERE target_id=target AND target_role=perm AND organization_id=owner_id AND email=address
            AND institution_id IS NOT DISTINCT FROM campus_id AND status IN ('SENT','FAILED','SENDING'))
          OR NOT EXISTS(SELECT FROM auth.users WHERE id=target AND lower(email)=address
            AND last_sign_in_at IS NULL AND email_confirmed_at IS NULL) THEN RAISE unique_violation; END IF;
        IF EXISTS(SELECT FROM skillarc_private.directory_invites WHERE target_id=target
          AND status='SENT' AND completed_at>clock_timestamp()-interval '60 seconds')
          OR (SELECT count(*) FROM skillarc_private.directory_invites WHERE target_id=target
            AND reserved_at>clock_timestamp()-interval '1 hour')>=5 THEN
          RAISE EXCEPTION 'Wait before another delivery' USING ERRCODE='P0429';
        END IF;
      END IF;
      INSERT INTO skillarc_private.directory_invites(actor,request_id,organization_id,institution_id,
        target_role,target_name,email,target_id,status)
      VALUES (p_actor,request_key,owner_id,campus_id,perm,label,address,target,'RESERVED') RETURNING binding INTO receipt;
      outcome:=jsonb_build_object('status',102);
    END IF;
  END IF;
  IF action_name IS NOT NULL THEN
    INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
    VALUES (p_actor,action_name,entity,target,details||jsonb_build_object(
      'organization_id',owner_id,'institution_id',campus_id,'revision',version),clock_timestamp() AT TIME ZONE 'UTC');
  END IF;
  INSERT INTO skillarc_private.directory_changes(actor,request_id,organization_id,payload,result)
    VALUES (p_actor,request_key,owner_id,p,outcome);
  IF receipt IS NOT NULL THEN
    -- Only one caller receives delivery instructions. Matching retries see pending or the saved result.
    RETURN jsonb_build_object('status',100,'email',address,'binding',receipt,'id',target);
  END IF;
  RETURN outcome;
END
$$;
REVOKE ALL ON FUNCTION public.change_directory(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.change_directory(uuid,jsonb) TO service_role;

-- The server never returns Auth's setup URL to a caller or records it in a table.
-- Verify the pending membership before writing a profile or delivering any mail.
CREATE FUNCTION public.complete_directory_invite(
  p_actor uuid,p_request uuid,p_binding uuid,p_target uuid,p_step text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  a public.users%ROWTYPE;
  pending skillarc_private.directory_invites%ROWTYPE;
  existing public.users%ROWTYPE;
  outcome jsonb;
  display_name text;
  is_new boolean;
  confirmed boolean;
  recorded text;
BEGIN
  SELECT * INTO a FROM public.users WHERE id=p_actor AND is_active
    AND role IN ('SUPER_ADMIN','ORG_ADMIN') FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO pending FROM skillarc_private.directory_invites
    WHERE actor=p_actor AND request_id=p_request AND binding=p_binding FOR UPDATE;
  IF NOT FOUND OR NOT (
      (a.role='SUPER_ADMIN' AND pending.target_role='ORG_ADMIN')
      OR (a.role='ORG_ADMIN' AND pending.target_role='INSTITUTION_ADMIN'
        AND a.organization_id IS NOT NULL AND a.organization_id=pending.organization_id)
    ) THEN RAISE insufficient_privilege; END IF;
  SELECT coalesce(i.name,o.name) INTO display_name
    FROM public.organizations o LEFT JOIN public.institutions i
    ON i.organization_id=o.id AND i.id=pending.institution_id
    WHERE o.id=pending.organization_id AND (pending.institution_id IS NULL OR i.id IS NOT NULL);
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT payload->>'action'='invite' INTO is_new FROM skillarc_private.directory_changes
    WHERE actor=p_actor AND request_id=p_request;
  IF p_step='abort' AND pending.status='RESERVED' THEN
    outcome:=jsonb_build_object('status',409);
    recorded:='ABORTED';
  ELSIF p_step='bind' AND pending.status='RESERVED' AND p_target IS NOT NULL
     AND pending.reserved_at>clock_timestamp()-interval '5 minutes' THEN
    IF NOT is_new THEN
      SELECT * INTO existing FROM public.users WHERE id=pending.target_id AND id=p_target AND is_active
        AND role=pending.target_role AND organization_id=pending.organization_id
        AND institution_id IS NOT DISTINCT FROM pending.institution_id AND lower(email)=pending.email FOR UPDATE;
      IF NOT FOUND THEN RAISE unique_violation; END IF;
    END IF;
    PERFORM pg_advisory_xact_lock(88457,hashtext(pending.email));
    PERFORM FROM auth.users WHERE id=p_target AND lower(email)=pending.email
      AND last_sign_in_at IS NULL AND email_confirmed_at IS NULL
      AND (NOT is_new OR (invited_at IS NOT NULL AND created_at>=pending.reserved_at-interval '1 second'
        AND raw_user_meta_data->>'directory_reservation'=p_binding::text)) FOR UPDATE;
    IF NOT FOUND THEN RAISE unique_violation; END IF;
    IF is_new THEN
      IF EXISTS(SELECT FROM public.users WHERE lower(btrim(email))=pending.email OR id=p_target) THEN
        RAISE unique_violation;
      END IF;
      INSERT INTO public.users(id,organization_id,institution_id,role,name,email,is_active)
        VALUES(p_target,pending.organization_id,pending.institution_id,pending.target_role,
          pending.target_name,pending.email,true);
    END IF;
    UPDATE skillarc_private.directory_invites SET target_id=p_target,status='SENDING'
      WHERE actor=p_actor AND request_id=p_request;
    INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
      VALUES(p_actor,CASE WHEN is_new THEN 'ADMINISTRATOR_INVITED' ELSE 'INVITATION_REISSUED' END,
        'ADMINISTRATOR',p_target,jsonb_build_object('role',pending.target_role,'organization_id',pending.organization_id,
          'institution_id',pending.institution_id),clock_timestamp() AT TIME ZONE 'UTC');
    RETURN jsonb_build_object('role',pending.target_role,'name',display_name,'email',pending.email);
  ELSIF p_step IN ('sent','failed') AND pending.status='SENDING' AND pending.target_id=p_target THEN
    confirmed:=p_step='sent';
    recorded:=CASE WHEN confirmed THEN 'SENT' ELSE 'FAILED' END;
    outcome:=jsonb_build_object('id',p_target,'delivery',p_step,
      'status',CASE WHEN NOT confirmed THEN 202 WHEN is_new THEN 201 ELSE 200 END);
  ELSE
    RAISE unique_violation;
  END IF;
  UPDATE skillarc_private.directory_invites SET status=recorded,completed_at=clock_timestamp()
    WHERE actor=p_actor AND request_id=p_request;
  UPDATE skillarc_private.directory_changes SET result=outcome
    WHERE actor=p_actor AND request_id=p_request;
  RETURN outcome;
END
$$;
REVOKE ALL ON FUNCTION public.complete_directory_invite(uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.complete_directory_invite(uuid,uuid,uuid,uuid,text) TO service_role;
