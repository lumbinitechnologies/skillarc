-- Validate new appointments only. Existing incompatible appointments remain
-- visible and can be changed explicitly; other edits do not remove them.
CREATE FUNCTION skillarc_private.check_section_advisor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.faculty_advisor_id IS NOT NULL AND
     (TG_OP = 'INSERT' OR NEW.faculty_advisor_id IS DISTINCT FROM OLD.faculty_advisor_id
       OR NEW.institution_id IS DISTINCT FROM OLD.institution_id) THEN
    -- Recheck eligibility if the candidate is concurrently suspended or changes role.
    PERFORM 1 FROM public.users u WHERE u.id = NEW.faculty_advisor_id
      AND u.institution_id = NEW.institution_id AND u.role = 'FACULTY' AND u.is_active IS TRUE
      FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Advisor must be active Faculty at this campus' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.check_section_advisor() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER check_section_advisor BEFORE INSERT OR UPDATE OF faculty_advisor_id, institution_id
  ON public.sections FOR EACH ROW EXECUTE FUNCTION skillarc_private.check_section_advisor();

-- For pending leave, resolve the current placement; the original section and
-- advisor remain the submission context. An enrollment, when present, must
-- still be active in that placement. A withdrawn student never gains access.
CREATE FUNCTION skillarc_private.current_leave_advisor(student uuid, campus uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students s
    JOIN public.users learner ON learner.id = s.id AND learner.institution_id = s.institution_id
    JOIN public.institutions i ON i.id = s.institution_id
    JOIN public.sections c ON c.id = s.section_id AND c.institution_id = s.institution_id
    JOIN public.users a ON a.id = c.faculty_advisor_id AND a.institution_id = c.institution_id
    WHERE s.id = student AND s.institution_id = campus AND s.withdrawn_on IS NULL
      AND learner.is_active IS TRUE AND learner.role = 'STUDENT'
      AND a.id = auth.uid() AND a.role = 'FACULTY' AND a.is_active IS TRUE AND a.id <> s.id
      AND (NOT EXISTS (SELECT 1 FROM public.enrolments e WHERE e.student_id = s.id)
        OR EXISTS (SELECT 1 FROM public.enrolments e WHERE e.student_id = s.id
          AND e.institution_id = s.institution_id AND e.program_id = s.program_id
          AND e.section_id = s.section_id AND e.status IN ('ENROLLED','ACTIVE')
          AND (now() AT TIME ZONE coalesce(i.academic_time_zone, 'UTC'))::date
            BETWEEN e.started_at AND coalesce(e.ended_at, 'infinity'::date)))
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.current_leave_advisor(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.current_leave_advisor(uuid,uuid) TO authenticated;

-- The original appointment is history. Administrative oversight and present
-- faculty authority are evaluated separately.
DROP POLICY faculty_leave_inbox ON public.leave_applications;
DROP POLICY leave_applications_read_scoped ON public.leave_applications;
CREATE POLICY leave_applications_read_scoped ON public.leave_applications FOR SELECT TO authenticated
  USING (
    (student_id=(SELECT auth.uid()) AND public.current_user_role()='STUDENT')
    OR public.current_user_role()='SUPER_ADMIN'
    OR (public.current_user_role()='ORG_ADMIN' AND EXISTS (
      SELECT 1 FROM public.institutions i WHERE i.id=leave_applications.institution_id
        AND i.organization_id=public.current_user_organization_id()
    ))
    OR (public.current_user_role() IN ('INSTITUTION_ADMIN','HOD')
      AND institution_id=public.current_user_institution_id())
    OR (public.current_user_role()='FACULTY'
      AND skillarc_private.current_leave_advisor(student_id, institution_id)
      AND (status='PENDING' OR approved_by=(SELECT auth.uid())))
  );
DROP POLICY advisor_decision ON public.leave_applications;
CREATE POLICY advisor_decision ON public.leave_applications FOR UPDATE TO authenticated
  USING (status = 'PENDING' AND skillarc_private.current_leave_advisor(student_id, institution_id))
  WITH CHECK (status IN ('APPROVED','REJECTED') AND approved_by = (SELECT auth.uid())
    AND skillarc_private.current_leave_advisor(student_id, institution_id));

-- Placement changes lock student and learner user, then sections, then enrolments.
-- Take compatible locks in the same order. Each PL/pgSQL statement runs after
-- any lock wait, so validation reads the committed state that won the race.
CREATE FUNCTION skillarc_private.lock_leave_placement(p_student uuid, p_campus uuid, p_decision boolean)
RETURNS TABLE(section_id uuid, advisor_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE placement public.students%ROWTYPE;
DECLARE advisor uuid;
BEGIN
  SELECT s.* INTO placement FROM public.students s
    JOIN public.users u ON u.id=s.id
    WHERE s.id=p_student FOR SHARE OF s,u;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active placement required' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.sections c WHERE c.id=placement.section_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active placement required' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.enrolments e WHERE e.student_id=p_student ORDER BY e.id FOR SHARE;
  SELECT c.faculty_advisor_id INTO advisor FROM public.sections c WHERE c.id=placement.section_id;
  IF advisor IS NOT NULL THEN
    PERFORM 1 FROM public.users a WHERE a.id=advisor FOR SHARE;
  END IF;
  -- Re-read after all waits; reject stale pre-lock RLS authorization.
  IF NOT EXISTS (
    SELECT 1 FROM public.students s JOIN public.users u ON u.id=s.id AND u.institution_id=s.institution_id
      JOIN public.institutions i ON i.id=s.institution_id
      JOIN public.sections c ON c.id=s.section_id AND c.institution_id=s.institution_id
    WHERE s.id=p_student AND s.institution_id=p_campus AND s.withdrawn_on IS NULL
      AND u.is_active IS TRUE AND u.role='STUDENT'
      AND (NOT p_decision OR EXISTS (SELECT 1 FROM public.users a
        WHERE a.id=c.faculty_advisor_id AND a.id=auth.uid() AND a.id<>s.id
          AND a.institution_id=s.institution_id AND a.is_active IS TRUE AND a.role='FACULTY'))
      AND (NOT EXISTS (SELECT 1 FROM public.enrolments e WHERE e.student_id=s.id)
        OR EXISTS (SELECT 1 FROM public.enrolments e WHERE e.student_id=s.id
          AND e.institution_id=s.institution_id AND e.program_id=s.program_id AND e.section_id=s.section_id
          AND e.status IN ('ENROLLED','ACTIVE')
          AND (now() AT TIME ZONE coalesce(i.academic_time_zone,'UTC'))::date
            BETWEEN e.started_at AND coalesce(e.ended_at,'infinity'::date)))
  ) THEN RAISE EXCEPTION 'Active placement or advisor changed' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT c.id,c.faculty_advisor_id FROM public.sections c WHERE c.id=placement.section_id;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.lock_leave_placement(uuid,uuid,boolean) FROM PUBLIC, anon, authenticated;

-- The existing column grants and RLS still constrain direct updates; this
-- trigger also rejects a decision authorized by an obsolete statement snapshot.
CREATE FUNCTION skillarc_private.guard_leave_decision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF current_setting('role', true) = 'authenticated' THEN
    IF OLD.status <> 'PENDING' OR NEW.status NOT IN ('APPROVED','REJECTED') THEN
      RAISE EXCEPTION 'Invalid decision' USING ERRCODE='42501';
    END IF;
    PERFORM * FROM skillarc_private.lock_leave_placement(OLD.student_id, OLD.institution_id, true);
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.guard_leave_decision() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER guard_leave_decision BEFORE UPDATE OF status ON public.leave_applications
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.guard_leave_decision();

-- Derive submission context under the same placement and appointment locks.
CREATE FUNCTION skillarc_private.leave_submission_context() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE placement record;
BEGIN
  IF current_setting('role', true) = 'authenticated' THEN
    IF NEW.student_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Active placement required' USING ERRCODE='42501';
    END IF;
    SELECT * INTO placement FROM skillarc_private.lock_leave_placement(NEW.student_id, NEW.institution_id, false);
    NEW.section_id := placement.section_id;
    NEW.advisor_id := placement.advisor_id;
    NEW.status := 'PENDING';
    NEW.approved_by := NULL;
    NEW.approved_at := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.leave_submission_context() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER leave_submission_context BEFORE INSERT ON public.leave_applications
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.leave_submission_context();
