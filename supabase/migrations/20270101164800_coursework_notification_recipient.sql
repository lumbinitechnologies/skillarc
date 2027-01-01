-- The saved submission establishes the learner and course. Resolve the
-- recipient from a current teaching duty, never from a staff-directory field.
CREATE FUNCTION public.coursework_notification_recipient(p_learner uuid,p_submission uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT teacher.id FROM public.submissions work
  JOIN public.assignments a ON a.id=work.assignment_id
  JOIN public.students learner ON learner.id=work.student_id
  JOIN public.users account ON account.id=learner.id AND account.role='STUDENT' AND account.is_active
    AND account.institution_id=learner.institution_id
  JOIN public.users teacher ON teacher.id=a.faculty_id
    AND teacher.institution_id=learner.institution_id
  JOIN public.sections c ON c.id=learner.section_id AND c.institution_id=learner.institution_id
  JOIN public.programs p ON p.id=c.program_id AND p.institution_id=c.institution_id
  WHERE work.id=p_submission AND learner.id=p_learner AND learner.withdrawn_on IS NULL
    AND c.id=ANY(a.section_ids)
    AND skillarc_private.course_member(learner.id,a.subject_id,ARRAY[c.id])
    AND skillarc_private.teaches_class(teacher.id,a.subject_id,c.id)
    AND (teacher.role<>'HOD' OR teacher.department_id=p.department_id)
$$;
REVOKE ALL ON FUNCTION public.coursework_notification_recipient(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.coursework_notification_recipient(uuid,uuid) TO service_role;
