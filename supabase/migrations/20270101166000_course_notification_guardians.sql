-- Resolve guardian recipients from the persisted assignment's current class and tenant.
CREATE FUNCTION public.course_notification_guardians(p_assignment uuid)
RETURNS TABLE(id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT DISTINCT parent.id
  FROM public.assignments assignment
  JOIN public.subjects subject ON subject.id=assignment.subject_id
  JOIN public.institutions campus ON campus.id=subject.institution_id
  JOIN LATERAL public.course_notification_recipients(subject.id,assignment.section_ids) recipient ON true
  JOIN public.users learner ON learner.id=recipient.id AND learner.organization_id=campus.organization_id
  JOIN public.parent_student_relations relation ON relation.student_id=recipient.id
  JOIN public.users parent ON parent.id=relation.parent_id AND parent.role='PARENT' AND parent.is_active IS TRUE
    AND parent.institution_id=campus.id AND parent.organization_id=campus.organization_id
  WHERE assignment.id=p_assignment
$$;
REVOKE ALL ON FUNCTION public.course_notification_guardians(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.course_notification_guardians(uuid) TO service_role;
