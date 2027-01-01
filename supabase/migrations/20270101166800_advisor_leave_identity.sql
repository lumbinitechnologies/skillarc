-- A leave-specific identity projection does not grant access to the class roster.
CREATE FUNCTION public.advisor_leave_identities(p_leave_ids uuid[])
RETURNS TABLE(leave_id uuid, student_name text, registration_number text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT l.id, u.name, s.registration_number
  FROM public.leave_applications l
  JOIN public.students s ON s.id = l.student_id AND s.institution_id = l.institution_id
  JOIN public.users u ON u.id = s.id AND u.institution_id = s.institution_id
  WHERE l.id = ANY(p_leave_ids)
    AND l.institution_id = public.current_user_institution_id()
    AND public.current_user_role() = 'FACULTY'
    AND (l.status = 'PENDING' OR l.approved_by = auth.uid())
    AND skillarc_private.current_leave_advisor(l.student_id, l.institution_id)
$$;
REVOKE ALL ON FUNCTION public.advisor_leave_identities(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.advisor_leave_identities(uuid[]) TO authenticated;
