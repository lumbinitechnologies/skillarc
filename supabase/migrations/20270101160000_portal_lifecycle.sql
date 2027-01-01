-- Serialize all portal transitions on the student profile, including the
-- absence of a portal row. Version binds a prepared email to the state observed
-- before the external Auth call; an old request cannot undo a deactivation.
ALTER TABLE public.student_portal_access ADD COLUMN lifecycle_version uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN setup_required boolean NOT NULL DEFAULT false;

CREATE TABLE public.student_portal_setup_proofs (
  student_id uuid PRIMARY KEY REFERENCES public.students(id) ON DELETE CASCADE,
  proof_hash text NOT NULL,
  expires_at timestamptz NOT NULL
);
ALTER TABLE public.student_portal_setup_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_portal_setup_proofs FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.change_student_portal(
  p_student uuid, p_institution uuid, p_actor uuid, p_action text,
  p_expected_version uuid DEFAULT NULL, p_setup_hash text DEFAULT NULL
) RETURNS public.student_portal_access
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  profile public.users%ROWTYPE;
  access public.student_portal_access%ROWTYPE;
  existed boolean;
  action_name text;
BEGIN
  SELECT * INTO profile FROM public.users WHERE id = p_student FOR UPDATE;
  IF NOT FOUND OR profile.role IS DISTINCT FROM 'STUDENT' OR profile.institution_id IS DISTINCT FROM p_institution
    OR NOT EXISTS (SELECT 1 FROM public.students WHERE id = p_student AND institution_id = p_institution) THEN
    RAISE EXCEPTION 'Student profile is outside the institution' USING ERRCODE = '42501';
  END IF;
  IF p_action IN ('invite', 'deactivate') THEN
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_actor AND is_active IS TRUE
      AND institution_id = p_institution AND role IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN')) THEN
      RAISE EXCEPTION 'Portal access action is not authorized' USING ERRCODE = '42501';
    END IF;
  ELSIF p_action IN ('activate', 'bootstrap') THEN
    IF p_actor IS DISTINCT FROM p_student THEN
      RAISE EXCEPTION 'Portal owner mismatch' USING ERRCODE = '42501';
    END IF;
    -- An old dashboard session cannot revive a disabled account. Activation
    -- may do so only after the current invitation proof is verified below.
    IF p_action = 'bootstrap' AND profile.is_active IS DISTINCT FROM true THEN RETURN NULL; END IF;
  ELSE
    RAISE EXCEPTION 'Unknown portal action' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO access FROM public.student_portal_access WHERE student_id = p_student FOR UPDATE;
  existed := FOUND;
  IF existed AND (access.institution_id IS DISTINCT FROM p_institution OR access.auth_user_id IS DISTINCT FROM p_student) THEN
    RAISE EXCEPTION 'Portal owner mismatch' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'invite' THEN
    IF (CASE WHEN existed THEN access.lifecycle_version ELSE NULL END) IS DISTINCT FROM p_expected_version THEN
      RAISE EXCEPTION 'Portal access changed; refresh and retry' USING ERRCODE = '40001';
    END IF;
    IF existed AND access.status NOT IN ('NOT_INVITED','INVITED','DEACTIVATED') THEN
      RAISE EXCEPTION 'Portal access is already active' USING ERRCODE = '22023';
    END IF;
    IF p_setup_hash IS NULL OR p_setup_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'Portal setup proof is required' USING ERRCODE = '22023';
    END IF;
    IF existed THEN
      UPDATE public.student_portal_access SET status = 'INVITED', invited_at = coalesce(invited_at, now()),
        last_invited_at = now(), invited_by = p_actor, activated_at = NULL, activated_by = NULL,
        deactivated_at = NULL, deactivated_by = NULL, lifecycle_version = gen_random_uuid(), setup_required = true
        WHERE id = access.id RETURNING * INTO access;
    ELSE
      INSERT INTO public.student_portal_access(student_id,institution_id,auth_user_id,status,invited_at,last_invited_at,invited_by)
        VALUES (p_student,p_institution,p_student,'INVITED',now(),now(),p_actor) RETURNING * INTO access;
      UPDATE public.student_portal_access SET setup_required = true WHERE id = access.id RETURNING * INTO access;
    END IF;
    INSERT INTO public.student_portal_setup_proofs(student_id,proof_hash,expires_at)
      VALUES (p_student,p_setup_hash,clock_timestamp() + interval '24 hours')
      ON CONFLICT (student_id) DO UPDATE SET proof_hash = EXCLUDED.proof_hash, expires_at = EXCLUDED.expires_at;
    action_name := CASE WHEN existed THEN 'STUDENT_PORTAL_INVITE_RESENT' ELSE 'STUDENT_PORTAL_INVITED' END;
  ELSIF p_action = 'deactivate' THEN
    IF NOT existed THEN RAISE EXCEPTION 'Portal access has not been invited' USING ERRCODE = '22023'; END IF;
    IF access.status = 'DEACTIVATED' THEN
      -- Repair any pre-existing partial deactivation without creating duplicate
      -- audit events on a normal retry.
      IF profile.is_active IS DISTINCT FROM false THEN
        UPDATE public.users SET is_active = false WHERE id = p_student;
        DELETE FROM public.student_portal_setup_proofs WHERE student_id = p_student;
        INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata)
          VALUES (p_actor,'STUDENT_PORTAL_DEACTIVATED','STUDENT_PORTAL_ACCESS',p_student,'{"reconciled":true}'::jsonb);
      END IF;
      RETURN access;
    END IF;
    IF access.status NOT IN ('ACTIVE','INVITED') THEN
      RAISE EXCEPTION 'Portal access cannot be deactivated from its current state' USING ERRCODE = '22023';
    END IF;
    UPDATE public.student_portal_access SET status = 'DEACTIVATED', deactivated_at = now(), deactivated_by = p_actor,
      lifecycle_version = gen_random_uuid(), setup_required = true WHERE id = access.id RETURNING * INTO access;
    DELETE FROM public.student_portal_setup_proofs WHERE student_id = p_student;
    UPDATE public.users SET is_active = false WHERE id = p_student;
    action_name := 'STUDENT_PORTAL_DEACTIVATED';
  ELSIF NOT existed THEN
    IF p_action = 'activate' THEN RETURN NULL; END IF;
    INSERT INTO public.student_portal_access(student_id,institution_id,auth_user_id,status,activated_at,activated_by)
      VALUES (p_student,p_institution,p_student,'ACTIVE',now(),p_student) RETURNING * INTO access;
    action_name := 'STUDENT_PORTAL_ACTIVATED_AUTO';
  ELSIF access.status = 'INVITED' THEN
    IF profile.is_active IS DISTINCT FROM true AND NOT access.setup_required THEN RETURN NULL; END IF;
    IF access.setup_required THEN
      IF p_action = 'bootstrap' THEN RETURN access; END IF;
      IF NOT EXISTS (SELECT 1 FROM public.student_portal_setup_proofs WHERE student_id = p_student
        AND proof_hash = p_setup_hash AND expires_at > clock_timestamp()) THEN
        RAISE EXCEPTION 'Portal setup link is invalid or expired' USING ERRCODE = '42501';
      END IF;
    END IF;
    DELETE FROM public.student_portal_setup_proofs WHERE student_id = p_student;
    UPDATE public.student_portal_access SET status = 'ACTIVE', activated_at = now(), activated_by = p_student,
      deactivated_at = NULL, deactivated_by = NULL, lifecycle_version = gen_random_uuid(), setup_required = false
      WHERE id = access.id RETURNING * INTO access;
    UPDATE public.users SET is_active = true WHERE id = p_student;
    action_name := 'STUDENT_PORTAL_ACTIVATED';
  ELSE
    IF profile.is_active IS DISTINCT FROM true THEN RETURN NULL; END IF;
    RETURN access;
  END IF;
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata)
    VALUES (p_actor,action_name,'STUDENT_PORTAL_ACCESS',p_student, '{}'::jsonb);
  RETURN access;
END $$;
REVOKE ALL ON FUNCTION public.change_student_portal(uuid,uuid,uuid,text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_student_portal(uuid,uuid,uuid,text,uuid,text) TO service_role;
