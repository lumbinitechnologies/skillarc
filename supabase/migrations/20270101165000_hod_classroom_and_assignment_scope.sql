-- The subject page needs the head's own sectionless mapping to pair with the
-- timetable. Keep the existing section restriction on assignment writes.
-- Run the subject lookup outside row policies: assignment write policies
-- already look up subjects and would otherwise re-enter assignment policies.
CREATE FUNCTION skillarc_private.hod_subject_in_department(p_subject uuid,p_institution uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM public.subjects s WHERE s.id = p_subject
    AND s.institution_id = p_institution
    AND skillarc_private.hod_program(s.program_id, s.institution_id))
$$;
REVOKE ALL ON FUNCTION skillarc_private.hod_subject_in_department(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.hod_subject_in_department(uuid,uuid) TO authenticated;

DROP POLICY hod_faculty_assignments ON public.faculty_subjects;
CREATE POLICY hod_faculty_assignments ON public.faculty_subjects AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_section(section_id)
    OR (section_id IS NULL AND faculty_id = (SELECT auth.uid())
      AND institution_id = public.current_user_institution_id()
      AND skillarc_private.hod_subject_in_department(subject_id, institution_id)));
CREATE POLICY hod_faculty_assignments_insert ON public.faculty_subjects AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.current_user_role() <> 'HOD' OR skillarc_private.hod_section(section_id));
CREATE POLICY hod_faculty_assignments_update ON public.faculty_subjects AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_section(section_id))
  WITH CHECK (public.current_user_role() <> 'HOD' OR skillarc_private.hod_section(section_id));
CREATE POLICY hod_faculty_assignments_delete ON public.faculty_subjects AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.current_user_role() <> 'HOD' OR skillarc_private.hod_section(section_id));

-- The established write policy also read subjects through row policies.
-- Keep its campus and active Faculty checks without re-entering this table.
CREATE FUNCTION skillarc_private.faculty_subject_write_target(p_campus uuid,p_subject uuid,p_faculty uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT FROM public.institutions campus
    JOIN public.subjects subject ON subject.id=p_subject AND subject.institution_id=campus.id
    JOIN public.users faculty ON faculty.id=p_faculty AND faculty.institution_id=campus.id
      AND faculty.organization_id=campus.organization_id AND faculty.role='FACULTY' AND faculty.is_active IS TRUE
    WHERE campus.id=p_campus AND CASE public.current_user_role()
      WHEN 'SUPER_ADMIN' THEN true
      WHEN 'ORG_ADMIN' THEN public.current_user_can_access_institution(campus.id)
      WHEN 'INSTITUTION_ADMIN' THEN campus.id=public.current_user_institution_id()
      WHEN 'HOD' THEN campus.id=public.current_user_institution_id()
        AND skillarc_private.hod_program(subject.program_id,campus.id)
        AND faculty.department_id=skillarc_private.hod_department()
      ELSE false
    END
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.faculty_subject_write_target(uuid,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.faculty_subject_write_target(uuid,uuid,uuid) TO authenticated;
ALTER POLICY faculty_subjects_manage_scoped ON public.faculty_subjects
  WITH CHECK (skillarc_private.faculty_subject_write_target(institution_id,subject_id,faculty_id));
