-- One date-aware roster for the faculty sheet, subject screen and campus
-- corrections. Only the selected register receives the historical identity.
CREATE FUNCTION skillarc_private.attendance_access(
  p_actor uuid, p_section uuid, p_subject uuid, p_write boolean
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users a
    JOIN public.institutions i ON i.id=a.institution_id AND i.organization_id=a.organization_id
    JOIN public.sections s ON s.institution_id=i.id AND s.id=p_section
    JOIN public.programs p ON p.id=s.program_id AND p.institution_id=i.id
    JOIN public.subjects c ON c.id=p_subject AND c.institution_id=i.id
      AND (c.program_id=p.id OR c.program_id IS NULL) AND c.semester=s.semester
    WHERE a.id=p_actor AND a.is_active AND (a.role<>'HOD' OR a.department_id=p.department_id) AND (
      a.role='INSTITUTION_ADMIN' OR
      (a.role IN ('FACULTY','HOD','PROGRAM_HEAD') AND EXISTS (
        SELECT FROM public.faculty_subjects f WHERE f.institution_id=i.id AND f.faculty_id=a.id
          AND f.subject_id=c.id AND (f.section_id=s.id OR (f.section_id IS NULL AND EXISTS (
            SELECT FROM public.timetable_slots t WHERE t.section_id=s.id AND t.subject_id=c.id
              AND t.institution_id=i.id AND t.faculty_id=a.id
          )))
      )) OR
      (NOT p_write AND a.role='HOD' AND a.department_id=p.department_id) OR
      (NOT p_write AND a.role='PROGRAM_HEAD' AND EXISTS (
        SELECT FROM public.program_head_assignments h WHERE h.program_id=p.id
          AND h.institution_id=i.id AND h.head_id=a.id
      ))
    )
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.attendance_access(uuid,uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.in_class_on(
  p_student uuid, p_section uuid, p_subject uuid, p_date date
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.students s JOIN public.sections c ON c.id=p_section AND c.institution_id=s.institution_id
    LEFT JOIN LATERAL (
      -- Look at the state immediately before the next transition. Multiple
      -- changes on the same day have one final placement for that date.
      SELECT h.previous_state AS prior FROM public.student_placement_events h
        WHERE h.student_id=s.id AND h.institution_id=s.institution_id AND h.effective_on>p_date
        ORDER BY h.effective_on,h.revision LIMIT 1
    ) later ON true
    WHERE s.id=p_student AND p_date IS NOT NULL AND (
      (later.prior IS NOT NULL AND (later.prior->>'section_id')::uuid=c.id
        AND (later.prior->>'program_id')::uuid=c.program_id AND (
          later.prior->>'status'='PLACED' OR (
            later.prior->>'status' IN ('ENROLLED','ACTIVE')
            AND (later.prior->>'started_at')::date<=p_date
            AND coalesce((later.prior->>'ended_at')::date,p_date)>=p_date
            AND EXISTS (
              SELECT FROM jsonb_array_elements(later.prior->'units') u
              WHERE (u->>'subject_id')::uuid=p_subject AND u->>'status'='ACTIVE'
                AND (u->>'planned_start')::date<=p_date AND (u->>'planned_end')::date>=p_date
            )
          )
        )
      ) OR
      (later.prior IS NULL AND (
        (s.section_id=c.id AND s.program_id=c.program_id AND s.withdrawn_on IS NULL
          AND NOT EXISTS (SELECT FROM public.enrolments e WHERE e.student_id=s.id))
        OR EXISTS (
          SELECT FROM public.enrolments e JOIN public.enrolment_units u ON u.enrolment_id=e.id
          WHERE e.student_id=s.id AND e.institution_id=c.institution_id AND e.program_id=c.program_id
            AND e.section_id=c.id AND e.status IN ('ACTIVE','ENROLLED')
            AND e.started_at<=p_date AND coalesce(e.ended_at,p_date)>=p_date
            AND u.subject_id=p_subject AND u.status='ACTIVE'
            AND p_date BETWEEN u.planned_start AND u.planned_end
        )
      ))
    )
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.in_class_on(uuid,uuid,uuid,date) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.current_faculty_learner(p_student uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users a JOIN public.institutions i ON i.id=a.institution_id
    JOIN public.faculty_subjects f ON f.faculty_id=a.id AND f.institution_id=i.id
    JOIN public.students s ON s.id=p_student AND s.institution_id=i.id AND s.section_id=f.section_id
    WHERE a.id=auth.uid() AND a.role='FACULTY' AND a.is_active AND a.organization_id=i.organization_id
      AND skillarc_private.in_class_on(s.id,f.section_id,f.subject_id,
        (now() AT TIME ZONE coalesce(i.academic_time_zone,'UTC'))::date)
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.current_faculty_learner(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.current_faculty_learner(uuid) TO authenticated;
CREATE POLICY current_faculty_student ON public.students AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.current_user_role()<>'FACULTY' OR skillarc_private.current_faculty_learner(id));
CREATE POLICY current_faculty_student_profile ON public.users AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.current_user_role()<>'FACULTY' OR role<>'STUDENT' OR skillarc_private.current_faculty_learner(id));

CREATE FUNCTION public.attendance_roster(p_actor uuid,p_section uuid,p_subject uuid,p_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  roster jsonb;
BEGIN
  IF NOT skillarc_private.attendance_access(p_actor,p_section,p_subject,false) OR p_date IS NULL THEN
    RAISE insufficient_privilege;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'name',coalesce(a.name,'Student'),
    'registration_number',s.registration_number,'section_id',c.id,'program_id',c.program_id,'semester',c.semester)
    ORDER BY s.registration_number,s.id),'[]'::jsonb) INTO roster
  FROM public.sections c
    JOIN public.students s ON s.institution_id=c.institution_id
    JOIN public.users a ON a.id=s.id AND a.role='STUDENT' AND a.institution_id=c.institution_id
    JOIN public.institutions i ON i.id=c.institution_id AND a.organization_id=i.organization_id
    WHERE c.id=p_section AND (s.section_id=c.id OR EXISTS (
      SELECT FROM public.enrolments e WHERE e.student_id=s.id AND e.section_id=c.id
    ) OR EXISTS (
      SELECT FROM public.student_placement_events h WHERE h.student_id=s.id AND h.effective_on>p_date
        AND (h.previous_state->>'section_id')::uuid=c.id
    )) AND skillarc_private.in_class_on(s.id,c.id,p_subject,p_date);
  RETURN roster;
END
$$;
REVOKE ALL ON FUNCTION public.attendance_roster(uuid,uuid,uuid,date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_roster(uuid,uuid,uuid,date) TO service_role;
