-- Share the course membership rule with private-file downloads. The dated
-- primitive also permits deterministic tests around campus midnight.
CREATE FUNCTION skillarc_private.course_member_on(
  p_student uuid, p_subject uuid, p_sections uuid[], p_date date
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.students st
    JOIN public.users u ON u.id=st.id AND u.is_active AND u.role='STUDENT'
      AND u.institution_id=st.institution_id
    JOIN public.institutions i ON i.id=st.institution_id
    JOIN public.subjects sub ON sub.id=p_subject AND sub.institution_id=i.id
    JOIN public.sections s ON s.institution_id=i.id AND (sub.program_id IS NULL OR sub.program_id=s.program_id)
    WHERE st.id=p_student AND st.withdrawn_on IS NULL
      AND (coalesce(cardinality(p_sections),0)=0 OR s.id=ANY(p_sections))
      AND skillarc_private.in_class_on(p_student,s.id,p_subject,p_date)
      AND (EXISTS (SELECT FROM public.enrolments e WHERE e.student_id=st.id)
        OR EXISTS (SELECT FROM public.faculty_subjects f WHERE f.subject_id=sub.id
          AND f.institution_id=i.id AND f.section_id=s.id)
        OR EXISTS (SELECT FROM public.timetable_slots t WHERE t.subject_id=sub.id
          AND t.institution_id=i.id AND t.section_id=s.id)
        OR EXISTS (SELECT FROM public.assignments a WHERE a.subject_id=sub.id AND s.id=ANY(a.section_ids)))
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.course_member_on(uuid,uuid,uuid[],date) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION skillarc_private.course_member(
  p_student uuid, p_subject uuid, p_sections uuid[]
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT coalesce((SELECT skillarc_private.course_member_on(p_student,p_subject,p_sections,
    (now() AT TIME ZONE coalesce(i.academic_time_zone,'UTC'))::date)
    FROM public.students st JOIN public.institutions i ON i.id=st.institution_id
    WHERE st.id=p_student),false)
$$;

-- This returns section identities, not merely a boolean, because faculty
-- reviewing a submission must teach the eligible learner's section.
CREATE FUNCTION public.private_file_student_sections(
  p_student uuid, p_institution uuid, p_subject uuid, p_sections uuid[]
) RETURNS TABLE(section_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT s.id FROM public.sections s
  JOIN public.subjects sub ON sub.id=p_subject AND sub.institution_id=p_institution
  WHERE s.institution_id=p_institution
    AND (coalesce(cardinality(p_sections),0)=0 OR s.id=ANY(p_sections))
    AND skillarc_private.course_member(p_student,p_subject,ARRAY[s.id])
$$;
REVOKE ALL ON FUNCTION public.private_file_student_sections(uuid,uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.private_file_student_sections(uuid,uuid,uuid,uuid[]) TO service_role;
