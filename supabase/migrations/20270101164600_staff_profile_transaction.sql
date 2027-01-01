-- One server-authorized transaction for staff profile, employee ID and timetable access.
CREATE FUNCTION public.update_staff_profile(p_actor uuid, p_target uuid, p_revision integer, p_changes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE actor public.users%ROWTYPE; member public.users%ROWTYPE; permission uuid; dep uuid;
BEGIN
  SELECT * INTO actor FROM public.users WHERE id=p_actor AND is_active AND role='INSTITUTION_ADMIN'
    AND institution_id IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO member FROM public.users WHERE id=p_target AND institution_id=actor.institution_id
    AND role IN ('FACULTY','HOD','PROGRAM_HEAD') FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  IF p_revision IS NULL OR member.membership_revision IS DISTINCT FROM p_revision THEN
    RAISE unique_violation USING MESSAGE='Staff profile changed';
  END IF;
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid staff changes' USING ERRCODE='22023'; END IF;
  IF nullif(p_changes->>'role','') IS NOT NULL AND p_changes->>'role' NOT IN ('FACULTY','HOD','PROGRAM_HEAD') THEN
    RAISE EXCEPTION 'Unsupported staff role' USING ERRCODE='22023'; END IF;
  IF p_changes ? 'department_id' AND nullif(p_changes->>'department_id','') IS NOT NULL THEN
    dep := (p_changes->>'department_id')::uuid;
    IF NOT EXISTS(SELECT FROM public.departments WHERE id=dep AND institution_id=actor.institution_id) THEN
      RAISE EXCEPTION 'Unknown department' USING ERRCODE='22023'; END IF;
  END IF;
  IF p_changes ? 'is_timetable_builder' AND jsonb_typeof(p_changes->'is_timetable_builder') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'Invalid timetable permission' USING ERRCODE='22023'; END IF;
  -- Every accepted edit consumes its reviewed revision, including changes to
  -- staff.employee_id or phone, which the membership trigger does not cover.
  UPDATE public.users SET
    membership_revision=membership_revision+1,
    name=COALESCE(NULLIF(p_changes->>'name',''),name),
    role=COALESCE(NULLIF(p_changes->>'role',''),role),
    department_id=CASE WHEN p_changes ? 'department_id' THEN dep ELSE department_id END,
    phone=CASE WHEN p_changes ? 'phone' THEN NULLIF(p_changes->>'phone','') ELSE phone END
    WHERE id=p_target;
  IF p_changes ? 'employee_id' THEN
    IF NULLIF(btrim(p_changes->>'employee_id'),'') IS NULL THEN
      UPDATE public.staff SET employee_id=NULL WHERE id=p_target;
    ELSE
      INSERT INTO public.staff(id,institution_id,employee_id) VALUES(p_target,actor.institution_id,btrim(p_changes->>'employee_id'))
        ON CONFLICT(id) DO UPDATE SET employee_id=EXCLUDED.employee_id;
    END IF;
  END IF;
  IF p_changes ? 'is_timetable_builder' THEN
    -- Serialize with legacy writers too: this table has no unique user/permission constraint.
    LOCK TABLE public.user_permissions IN SHARE ROW EXCLUSIVE MODE;
    INSERT INTO public.permissions(name) VALUES('timetable_builder') ON CONFLICT(name) DO NOTHING;
    SELECT id INTO permission FROM public.permissions WHERE name='timetable_builder';
    IF (p_changes->>'is_timetable_builder')::boolean THEN
      INSERT INTO public.user_permissions(user_id,permission_id)
        SELECT p_target,permission WHERE NOT EXISTS (SELECT FROM public.user_permissions WHERE user_id=p_target AND permission_id=permission);
    ELSE
      DELETE FROM public.user_permissions WHERE user_id=p_target AND permission_id=permission;
    END IF;
  END IF;
  SELECT * INTO member FROM public.users WHERE id=p_target;
  RETURN to_jsonb(member) || jsonb_build_object('department',
    (SELECT jsonb_build_object('id',d.id,'name',d.name) FROM public.departments d WHERE d.id=member.department_id))
    || CASE WHEN p_changes ? 'employee_id' THEN jsonb_build_object('employee_id',NULLIF(btrim(p_changes->>'employee_id'),'')) ELSE '{}'::jsonb END;
END $$;
REVOKE ALL ON FUNCTION public.update_staff_profile(uuid,uuid,integer,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.update_staff_profile(uuid,uuid,integer,jsonb) TO service_role;
