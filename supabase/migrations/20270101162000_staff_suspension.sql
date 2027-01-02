-- Staff directory review versions must advance on changes to the identity and scope.
CREATE FUNCTION skillarc_private.bump_staff_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (OLD.role IN ('FACULTY','HOD','PROGRAM_HEAD') OR NEW.role IN ('FACULTY','HOD','PROGRAM_HEAD'))
    AND ROW(NEW.name,NEW.email,NEW.institution_id,NEW.organization_id,NEW.department_id,NEW.role,NEW.is_active)
      IS DISTINCT FROM ROW(OLD.name,OLD.email,OLD.institution_id,OLD.organization_id,OLD.department_id,OLD.role,OLD.is_active)
    AND NEW.membership_revision = OLD.membership_revision THEN
    NEW.membership_revision:=OLD.membership_revision+1;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.bump_staff_revision() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER update_staff_revision BEFORE UPDATE OF name,email,institution_id,organization_id,department_id,role,is_active
  ON public.users FOR EACH ROW EXECUTE FUNCTION skillarc_private.bump_staff_revision();

-- Serialize timetable grant changes with restoration through the staff row
-- revision. Do not invalidate reviews for other permissions or no-op updates.
CREATE FUNCTION skillarc_private.bump_timetable_staff_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE before_staff uuid;
DECLARE after_staff uuid;
BEGIN
  IF TG_OP='UPDATE' AND ROW(OLD.user_id,OLD.permission_id)
      IS NOT DISTINCT FROM ROW(NEW.user_id,NEW.permission_id) THEN RETURN NULL; END IF;
  IF TG_OP IN ('UPDATE','DELETE') AND EXISTS (
    SELECT 1 FROM public.permissions p WHERE p.id=OLD.permission_id AND p.name='timetable_builder'
  ) THEN before_staff:=OLD.user_id; END IF;
  IF TG_OP IN ('UPDATE','INSERT') AND EXISTS (
    SELECT 1 FROM public.permissions p WHERE p.id=NEW.permission_id AND p.name='timetable_builder'
  ) THEN after_staff:=NEW.user_id; END IF;
  UPDATE public.users SET membership_revision=membership_revision+1
    WHERE id IN (before_staff,after_staff) AND role IN ('FACULTY','HOD','PROGRAM_HEAD');
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.bump_timetable_staff_revision() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER timetable_staff_permission_revision AFTER INSERT OR UPDATE OR DELETE ON public.user_permissions
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.bump_timetable_staff_revision();

-- The service passes the direct session actor; repeat authorization under lock.
-- A stale review cannot suspend a changed or already inactive account.
CREATE FUNCTION public.suspend_staff(p_actor uuid, p_target uuid, p_revision integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor public.users%ROWTYPE;
  staff_member public.users%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM public.users WHERE id=p_actor AND is_active
    AND role='INSTITUTION_ADMIN' AND institution_id IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO staff_member FROM public.users WHERE id=p_target
    AND institution_id=actor.institution_id AND role IN ('FACULTY','HOD','PROGRAM_HEAD') FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  IF p_revision IS NULL OR staff_member.is_active IS NOT TRUE
      OR staff_member.membership_revision IS DISTINCT FROM p_revision THEN
    RAISE unique_violation;
  END IF;
  UPDATE public.users SET is_active=false, updated_at=clock_timestamp() AT TIME ZONE 'UTC'
    WHERE id=p_target AND institution_id=actor.institution_id AND is_active
      AND role IN ('FACULTY','HOD','PROGRAM_HEAD') AND membership_revision=p_revision;
  IF NOT FOUND THEN RAISE unique_violation; END IF;
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
    VALUES(p_actor,'staff_suspended','user',p_target,
      jsonb_build_object('institution_id',actor.institution_id,'previous_role',staff_member.role,
        'previous_active',staff_member.is_active,'previous_revision',p_revision),clock_timestamp());
END $$;
REVOKE ALL ON FUNCTION public.suspend_staff(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.suspend_staff(uuid,uuid,integer) TO service_role;

CREATE FUNCTION public.restore_staff(p_actor uuid, p_target uuid, p_revision integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor public.users%ROWTYPE;
  staff_member public.users%ROWTYPE;
BEGIN
  SELECT * INTO actor FROM public.users WHERE id=p_actor AND is_active
    AND role='INSTITUTION_ADMIN' AND institution_id IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO staff_member FROM public.users WHERE id=p_target
    AND institution_id=actor.institution_id AND role IN ('FACULTY','HOD','PROGRAM_HEAD') FOR UPDATE;
  IF NOT FOUND THEN RAISE no_data_found; END IF;
  IF p_revision IS NULL OR staff_member.is_active IS TRUE
      OR staff_member.membership_revision IS DISTINCT FROM p_revision THEN RAISE unique_violation; END IF;
  UPDATE public.users SET is_active=true,updated_at=clock_timestamp() AT TIME ZONE 'UTC'
    WHERE id=p_target AND institution_id=actor.institution_id AND is_active IS NOT TRUE
      AND role IN ('FACULTY','HOD','PROGRAM_HEAD') AND membership_revision=p_revision;
  IF NOT FOUND THEN RAISE unique_violation; END IF;
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
    VALUES(p_actor,'staff_restored','user',p_target,
      jsonb_build_object('institution_id',actor.institution_id,'previous_role',staff_member.role,
        'previous_active',staff_member.is_active,'previous_revision',p_revision),clock_timestamp());
END $$;
REVOKE ALL ON FUNCTION public.restore_staff(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.restore_staff(uuid,uuid,integer) TO service_role;
