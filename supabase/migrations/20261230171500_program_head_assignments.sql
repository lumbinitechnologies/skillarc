-- Program oversight is explicit. Existing department, campus and teaching
-- memberships do not create oversight assignments. Never backfill by guess.
CREATE TABLE public.program_head_assignments (
  head_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  program_id uuid NOT NULL REFERENCES public.programs(id) ON DELETE CASCADE,
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (head_id, program_id)
);
CREATE INDEX program_head_assignments_program ON public.program_head_assignments(program_id);
CREATE INDEX program_head_assignments_campus ON public.program_head_assignments(institution_id);
ALTER TABLE public.program_head_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.program_head_assignments FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.program_head_assignments TO authenticated;
GRANT INSERT (head_id,program_id,institution_id) ON public.program_head_assignments TO authenticated;
GRANT ALL ON public.program_head_assignments TO service_role;

CREATE FUNCTION skillarc_private.head_admin(campus uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM public.users u WHERE u.id = auth.uid()
    AND u.is_active AND u.role = 'INSTITUTION_ADMIN' AND u.institution_id = campus)
$$;
CREATE FUNCTION skillarc_private.head_program(program uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.program_head_assignments a
    JOIN public.users u ON u.id = a.head_id AND u.institution_id = a.institution_id
    JOIN public.programs p ON p.id = a.program_id AND p.institution_id = a.institution_id
    WHERE u.id = auth.uid() AND u.role = 'PROGRAM_HEAD' AND u.is_active AND p.id = program
  )
$$;

-- Check even privileged fixture writes. Role changes, transfers and deactivation
-- revoke the relationship instead of reviving it on a later return.
CREATE FUNCTION skillarc_private.check_head_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM 1 FROM public.users u JOIN public.programs p ON p.institution_id = u.institution_id
    WHERE u.id = NEW.head_id AND u.role = 'PROGRAM_HEAD' AND u.is_active
      AND u.institution_id = NEW.institution_id AND p.id = NEW.program_id
    FOR SHARE OF u,p;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid program assignment' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_head_assignment BEFORE INSERT OR UPDATE ON public.program_head_assignments
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.check_head_assignment();
CREATE FUNCTION skillarc_private.revoke_head_assignments() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    DELETE FROM public.program_head_assignments WHERE head_id = OLD.id;
  ELSE
    DELETE FROM public.program_head_assignments WHERE program_id = OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER revoke_head_on_change AFTER UPDATE OF role, institution_id, is_active ON public.users
  FOR EACH ROW WHEN (OLD.role = 'PROGRAM_HEAD' AND (NEW.role IS DISTINCT FROM OLD.role
    OR NEW.institution_id IS DISTINCT FROM OLD.institution_id OR NEW.is_active IS NOT TRUE))
  EXECUTE FUNCTION skillarc_private.revoke_head_assignments();
CREATE TRIGGER revoke_head_on_move AFTER UPDATE OF institution_id ON public.programs
  FOR EACH ROW WHEN (NEW.institution_id IS DISTINCT FROM OLD.institution_id)
  EXECUTE FUNCTION skillarc_private.revoke_head_assignments();

CREATE POLICY head_assignment_read ON public.program_head_assignments FOR SELECT TO authenticated
  USING (skillarc_private.head_admin(institution_id) OR
    (head_id = (SELECT auth.uid()) AND skillarc_private.head_program(program_id)));
CREATE POLICY head_assignment_add ON public.program_head_assignments FOR INSERT TO authenticated
  WITH CHECK (skillarc_private.head_admin(institution_id));
CREATE POLICY head_assignment_remove ON public.program_head_assignments FOR DELETE TO authenticated
  USING (skillarc_private.head_admin(institution_id));

-- Private lookups avoid recursive RLS. The instructor exception is limited to
-- an actual subject/section assignment. It never returns another program roster.
CREATE FUNCTION skillarc_private.head_subject(subject uuid, target_section uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users u
    JOIN public.subjects s ON s.institution_id = u.institution_id
    WHERE u.id = auth.uid() AND u.role = 'PROGRAM_HEAD' AND u.is_active AND s.id = subject
      AND (target_section IS NULL OR EXISTS (
        SELECT FROM public.sections c WHERE c.id = target_section
          AND c.institution_id = s.institution_id AND c.program_id = s.program_id))
      AND (skillarc_private.head_program(s.program_id) OR EXISTS (
        SELECT FROM public.faculty_subjects f WHERE f.faculty_id = u.id AND f.subject_id = s.id
          AND f.institution_id = u.institution_id
          AND (target_section IS NULL OR f.section_id IS NULL OR f.section_id = target_section)))
  )
$$;
CREATE FUNCTION skillarc_private.head_section(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM public.sections c JOIN public.users u ON u.institution_id = c.institution_id
    WHERE u.id = auth.uid() AND u.role = 'PROGRAM_HEAD' AND u.is_active AND c.id = target
      AND (skillarc_private.head_program(c.program_id) OR c.faculty_advisor_id = u.id
        OR EXISTS (SELECT FROM public.faculty_subjects f WHERE f.faculty_id = u.id
          AND f.institution_id = c.institution_id AND f.section_id = c.id)))
$$;
CREATE FUNCTION skillarc_private.head_student(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM public.students s
    WHERE s.id = target AND s.institution_id = public.current_user_institution_id()
      AND (s.section_id IS NULL OR EXISTS (SELECT FROM public.sections c
        WHERE c.id = s.section_id AND c.program_id = s.program_id AND c.institution_id = s.institution_id))
      AND (skillarc_private.head_program(s.program_id) OR skillarc_private.head_section(s.section_id)))
$$;
CREATE FUNCTION skillarc_private.head_profile(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT target = auth.uid() OR skillarc_private.head_student(target)
    OR EXISTS (SELECT FROM public.faculty_subjects f JOIN public.subjects s ON s.id = f.subject_id
      WHERE f.faculty_id = target AND skillarc_private.head_program(s.program_id))
    OR EXISTS (SELECT FROM public.sections c WHERE c.faculty_advisor_id = target
      AND skillarc_private.head_program(c.program_id))
$$;
REVOKE ALL ON FUNCTION skillarc_private.check_head_assignment(), skillarc_private.revoke_head_assignments()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION skillarc_private.head_admin(uuid), skillarc_private.head_program(uuid),
  skillarc_private.head_section(uuid), skillarc_private.head_student(uuid),
  skillarc_private.head_profile(uuid), skillarc_private.head_subject(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.head_admin(uuid), skillarc_private.head_program(uuid),
  skillarc_private.head_section(uuid), skillarc_private.head_student(uuid),
  skillarc_private.head_profile(uuid), skillarc_private.head_subject(uuid,uuid) TO authenticated;

-- Restrictive policies intersect the existing grants. The program pages
-- additionally filter out separately assigned teaching or advising work.
CREATE POLICY head_programs ON public.programs AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_program(id));
CREATE POLICY head_sections ON public.sections AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_section(id));
CREATE POLICY head_roster ON public.students AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_student(id));
CREATE POLICY head_profiles ON public.users AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_profile(id));
CREATE POLICY head_staff ON public.staff AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_profile(id));
CREATE POLICY head_subjects ON public.subjects AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_subject(id));
CREATE POLICY head_teaching ON public.faculty_subjects AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_subject(subject_id, section_id));
CREATE POLICY head_enrolments ON public.enrolments AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_program(program_id)
    OR skillarc_private.head_section(section_id));
CREATE POLICY head_timetable ON public.timetable_slots AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_subject(subject_id, section_id));
CREATE POLICY head_sessions ON public.attendance_sessions AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_subject(subject_id, section_id));
CREATE POLICY head_attendance ON public.attendance_records AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR (skillarc_private.head_student(student_id)
    AND EXISTS (SELECT FROM public.attendance_sessions a WHERE a.id = attendance_records.session_id)));
CREATE POLICY head_meetings ON public.meetings AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_subject(subject_id,section_id));
CREATE POLICY head_relations ON public.parent_student_relations AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_student(student_id));
CREATE POLICY head_grades ON public.grade_columns AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR skillarc_private.head_subject(subject_id));
CREATE POLICY head_marks ON public.grade_entries AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'PROGRAM_HEAD' OR (skillarc_private.head_student(student_id)
    AND EXISTS (SELECT FROM public.grade_columns g WHERE g.id = grade_entries.column_id)));

-- Keep the existing authorization helpers and signatures for non-head actors.
CREATE OR REPLACE FUNCTION public.current_user_can_manage_subject(
  p_subject_id uuid,
  p_section_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS actor
    JOIN public.subjects AS subject ON subject.id = p_subject_id
    WHERE actor.id = (SELECT auth.uid())
      AND actor.is_active IS TRUE
      AND (
        actor.role = 'SUPER_ADMIN'
        OR (actor.role = 'ORG_ADMIN' AND EXISTS (
          SELECT 1 FROM public.institutions AS institution
          WHERE institution.id = subject.institution_id
            AND institution.organization_id = actor.organization_id
        ))
        OR (actor.role IN ('INSTITUTION_ADMIN', 'HOD', 'TEACHER')
          AND actor.institution_id = subject.institution_id)
        OR (actor.role = 'PROGRAM_HEAD' AND skillarc_private.head_subject(subject.id, p_section_id))
        OR (actor.role = 'FACULTY' AND EXISTS (
          SELECT 1 FROM public.faculty_subjects AS assignment
          WHERE assignment.faculty_id = actor.id
            AND assignment.subject_id = subject.id
            AND assignment.institution_id = subject.institution_id
            AND (p_section_id IS NULL OR assignment.section_id IS NULL OR assignment.section_id = p_section_id)
        ))
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.current_user_can_manage_assignment(
  p_subject_id uuid,
  p_section_ids uuid[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN NOT public.current_user_can_manage_subject(p_subject_id) THEN false
    WHEN public.current_user_role() = 'PROGRAM_HEAD' THEN
      NOT EXISTS (SELECT FROM unnest(coalesce(p_section_ids, ARRAY[]::uuid[])) AS target(section_id)
        WHERE target.section_id IS NULL OR NOT skillarc_private.head_subject(p_subject_id, target.section_id))
    WHEN public.current_user_role() <> 'FACULTY' THEN
      NOT EXISTS (
        SELECT 1
        FROM unnest(coalesce(p_section_ids, ARRAY[]::uuid[])) AS target(section_id)
        WHERE NOT EXISTS (
          SELECT 1
          FROM public.sections AS section
          JOIN public.subjects AS subject ON subject.id = p_subject_id
          WHERE section.id = target.section_id
            AND section.institution_id = subject.institution_id
        )
      )
    ELSE
      cardinality(coalesce(p_section_ids, ARRAY[]::uuid[])) > 0
      AND NOT EXISTS (
        SELECT 1
        FROM unnest(p_section_ids) AS target(section_id)
        WHERE NOT EXISTS (
          SELECT 1
          FROM public.faculty_subjects AS assignment
          WHERE assignment.faculty_id = (SELECT auth.uid())
            AND assignment.subject_id = p_subject_id
            AND assignment.institution_id = public.current_user_institution_id()
            AND (assignment.section_id IS NULL OR assignment.section_id = target.section_id)
        )
      )
  END;
$$;
