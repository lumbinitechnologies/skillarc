-- Additional restrictions intersect existing permissions. No new roster grants.
CREATE SCHEMA IF NOT EXISTS skillarc_private;
REVOKE ALL ON SCHEMA skillarc_private FROM PUBLIC, anon;
GRANT USAGE ON SCHEMA skillarc_private TO authenticated;

-- Read the actor without re-entering the users policy. Missing assignments deny access.
CREATE FUNCTION skillarc_private.hod_department() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT d.id FROM public.users u JOIN public.departments d
    ON d.id = u.department_id AND d.institution_id = u.institution_id
  WHERE u.id = auth.uid() AND u.role = 'HOD' AND u.is_active IS TRUE
$$;
REVOKE ALL ON FUNCTION skillarc_private.hod_department() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.hod_department() TO authenticated;

CREATE POLICY hod_profiles ON public.users AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR id = (SELECT auth.uid())
    OR (institution_id = public.current_user_institution_id()
        AND department_id = (SELECT skillarc_private.hod_department())));
CREATE POLICY hod_departments ON public.departments AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR id = (SELECT skillarc_private.hod_department()));
CREATE POLICY hod_programs ON public.programs AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR (institution_id = public.current_user_institution_id()
    AND department_id = (SELECT skillarc_private.hod_department())));
-- programs already refers to students in its read policy. Resolve the
-- relationship without a circular policy dependency.
CREATE FUNCTION skillarc_private.hod_program(program uuid, campus uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.programs p
    WHERE p.id = program AND p.institution_id = campus
      AND p.department_id = skillarc_private.hod_department())
$$;
REVOKE ALL ON FUNCTION skillarc_private.hod_program(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.hod_program(uuid,uuid) TO authenticated;
CREATE POLICY hod_sections ON public.sections AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_program(program_id, institution_id));
CREATE POLICY hod_students ON public.students AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_program(program_id, institution_id));

CREATE POLICY hod_subjects ON public.subjects AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_program(program_id, institution_id));
CREATE POLICY hod_enrolments ON public.enrolments AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_program(program_id, institution_id));

-- Use private lookups to avoid recursive joins through the academic policies.
CREATE FUNCTION skillarc_private.hod_section(section uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.sections c WHERE c.id = section
    AND skillarc_private.hod_program(c.program_id, c.institution_id))
$$;
REVOKE ALL ON FUNCTION skillarc_private.hod_section(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.hod_section(uuid) TO authenticated;
CREATE POLICY hod_attendance ON public.attendance_sessions AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_section(section_id));
CREATE POLICY hod_faculty_assignments ON public.faculty_subjects AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_section(section_id));
CREATE POLICY hod_leave ON public.leave_applications AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_section(section_id));
CREATE POLICY hod_attendance_records ON public.attendance_records AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR EXISTS (
    SELECT 1 FROM public.attendance_sessions a WHERE a.id = attendance_records.session_id
      AND skillarc_private.hod_section(a.section_id)));

-- An organization administrator must own the campus even if a profile also
-- carries an institution ID. This excludes unassigned companies as well.
CREATE POLICY organization_events ON public.events AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'ORG_ADMIN' OR public.current_user_can_access_institution(institution_id));
CREATE POLICY organization_drives ON public.job_posts AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'ORG_ADMIN' OR public.current_user_can_access_institution(institution_id));
CREATE POLICY organization_companies ON public.companies AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() <> 'ORG_ADMIN' OR public.current_user_can_access_institution(institution_id));

-- Never trust the advisor_id supplied with a request. Resolve current enrollment
-- and the current faculty assignment even when the advisor has no teaching units.
CREATE FUNCTION skillarc_private.is_section_advisor(student uuid, section uuid, campus uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.students s
    JOIN public.sections c ON c.id = s.section_id AND c.institution_id = s.institution_id
    JOIN public.users a ON a.id = c.faculty_advisor_id AND a.institution_id = c.institution_id
    WHERE s.id = student AND c.id = section AND c.institution_id = campus
      AND a.id = auth.uid() AND a.role = 'FACULTY' AND a.is_active IS TRUE AND a.id <> s.id
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.is_section_advisor(uuid,uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.is_section_advisor(uuid,uuid,uuid) TO authenticated;

CREATE POLICY faculty_leave_inbox ON public.leave_applications AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.current_user_role() <> 'FACULTY'
    OR skillarc_private.is_section_advisor(student_id, section_id, institution_id));

CREATE POLICY advisor_decision ON public.leave_applications FOR UPDATE TO authenticated
  USING (status = 'PENDING' AND skillarc_private.is_section_advisor(student_id, section_id, institution_id))
  WITH CHECK (status IN ('APPROVED','REJECTED') AND approved_by = (SELECT auth.uid())
    AND skillarc_private.is_section_advisor(student_id, section_id, institution_id));

-- PostgREST clients can only supply the decision. Stamp both outcomes in the DB.
CREATE FUNCTION skillarc_private.stamp_leave_decision() RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.approved_by := auth.uid();
  NEW.approved_at := statement_timestamp();
  NEW.updated_at := NEW.approved_at;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.stamp_leave_decision() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER stamp_leave_decision BEFORE UPDATE OF status ON public.leave_applications
  FOR EACH ROW WHEN (current_user = 'authenticated')
  EXECUTE FUNCTION skillarc_private.stamp_leave_decision();
REVOKE UPDATE ON public.leave_applications FROM authenticated;
GRANT UPDATE (status) ON public.leave_applications TO authenticated;
