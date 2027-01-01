-- Section-level teaching is distinct from subject directory, oversight and
-- timetable-builder rights. A subject-only assignment needs a matching duty.
CREATE FUNCTION skillarc_private.teaches_class(p_actor uuid,p_subject uuid,p_section uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users actor
    JOIN public.institutions i ON i.id=actor.institution_id AND i.organization_id=actor.organization_id
    JOIN public.subjects sub ON sub.id=p_subject AND sub.institution_id=i.id
    JOIN public.sections s ON s.id=p_section AND s.institution_id=i.id
      AND (sub.program_id IS NULL OR sub.program_id=s.program_id) AND sub.semester=s.semester
    JOIN public.programs p ON p.id=s.program_id AND p.institution_id=i.id
    JOIN public.faculty_subjects f ON f.faculty_id=actor.id AND f.subject_id=sub.id AND f.institution_id=i.id
    WHERE actor.id=p_actor AND actor.is_active AND actor.role IN ('FACULTY','HOD','PROGRAM_HEAD')
      -- For a shared subject, the section still determines the department.
      AND (actor.role<>'HOD' OR EXISTS (
        SELECT FROM public.departments d
        WHERE d.id=actor.department_id AND d.id=p.department_id AND d.institution_id=i.id
      ))
      AND (f.section_id=s.id OR (f.section_id IS NULL AND EXISTS (
        SELECT FROM public.timetable_slots t
        WHERE t.institution_id=i.id AND t.subject_id=sub.id AND t.section_id=s.id AND t.faculty_id=actor.id
      )))
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.teaches_class(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION skillarc_private.teaches_sections(p_subject uuid,p_sections uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT coalesce(cardinality(p_sections),0)>0 AND NOT EXISTS (
    SELECT FROM unnest(p_sections) destination(id)
    WHERE NOT skillarc_private.teaches_class(auth.uid(),p_subject,destination.id)
  )
$$;

CREATE OR REPLACE FUNCTION skillarc_private.course_oversight(p_subject uuid,p_sections uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users u JOIN public.subjects sub ON sub.id=p_subject
    JOIN public.institutions i ON i.id=sub.institution_id
    WHERE u.id=auth.uid() AND u.is_active AND (
      u.role='SUPER_ADMIN' OR (u.role='ORG_ADMIN' AND u.organization_id=i.organization_id)
      OR (u.institution_id=i.id AND (
        u.role IN ('INSTITUTION_ADMIN','TEACHER')
        OR ((
          (u.role='HOD' AND skillarc_private.hod_program(sub.program_id,i.id))
          OR (u.role='PROGRAM_HEAD' AND skillarc_private.head_program(sub.program_id))
        ) AND NOT EXISTS (
          SELECT FROM unnest(p_sections) destination(id)
          WHERE NOT EXISTS (
            SELECT FROM public.sections s
            WHERE s.id=destination.id AND s.institution_id=i.id AND s.program_id=sub.program_id
          )
        ))
      ))
    )
  ) OR skillarc_private.teaches_sections(p_subject,p_sections)
$$;

CREATE OR REPLACE FUNCTION skillarc_private.stream_access(
  p_actor uuid,p_subject uuid,p_sections uuid[],p_write boolean
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT cardinality(p_sections)>0 AND EXISTS (
    SELECT FROM public.users u
    JOIN public.subjects sub ON sub.id=p_subject AND sub.institution_id=u.institution_id
    JOIN public.programs p ON p.id=sub.program_id AND p.institution_id=sub.institution_id
    WHERE u.id=p_actor AND u.is_active AND (
      (NOT p_write AND (
        (u.role='STUDENT' AND skillarc_private.course_member(u.id,sub.id,p_sections))
        OR ((
          (u.role='HOD' AND p.department_id=u.department_id)
          OR (u.role='PROGRAM_HEAD' AND EXISTS (
            SELECT FROM public.program_head_assignments ph WHERE ph.program_id=p.id
              AND ph.institution_id=p.institution_id AND ph.head_id=u.id
          ))
        ) AND NOT EXISTS (
          SELECT FROM unnest(p_sections) dest(id)
          WHERE NOT EXISTS (
            SELECT FROM public.sections s
            WHERE s.id=dest.id AND s.institution_id=p.institution_id AND s.program_id=p.id
          )
        ))
      ))
      OR (u.role IN ('FACULTY','HOD','PROGRAM_HEAD')
        AND (u.role<>'HOD' OR p.department_id=u.department_id)
        AND NOT EXISTS (
          SELECT FROM unnest(p_sections) dest(id)
          WHERE NOT skillarc_private.teaches_class(u.id,sub.id,dest.id)
        )
      )
    )
  )
$$;

CREATE OR REPLACE FUNCTION skillarc_private.attendance_access(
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
      skillarc_private.teaches_class(a.id,c.id,s.id) OR
      (NOT p_write AND a.role='HOD' AND a.department_id=p.department_id) OR
      (NOT p_write AND a.role='PROGRAM_HEAD' AND EXISTS (
        SELECT FROM public.program_head_assignments h WHERE h.program_id=p.id
          AND h.institution_id=i.id AND h.head_id=a.id
      ))
    )
  )
$$;

CREATE OR REPLACE FUNCTION skillarc_private.classroom_access(
  campus uuid, course uuid, cohort uuid, teacher uuid, live boolean
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users actor
    JOIN public.institutions i ON i.id = actor.institution_id AND i.organization_id = actor.organization_id
    JOIN public.organizations org ON org.id = i.organization_id
    JOIN public.users host ON host.id = teacher AND host.institution_id = i.id
      AND host.organization_id = i.organization_id AND host.is_active
      AND host.role IN ('FACULTY','HOD','PROGRAM_HEAD')
    JOIN public.subjects s ON s.id = course AND s.institution_id = i.id
    JOIN public.sections c ON c.id = cohort AND c.institution_id = i.id
      AND (s.program_id IS NULL OR s.program_id = c.program_id)
    WHERE actor.id = auth.uid() AND actor.is_active AND i.id = campus
      AND 'video_call' = ANY(org.features)
      AND skillarc_private.teaches_class(host.id,s.id,c.id)
      AND (actor.id = host.id OR (live AND actor.role = 'STUDENT' AND EXISTS (
        SELECT 1 FROM public.enrolments e
        JOIN public.enrolment_units u ON u.enrolment_id = e.id AND u.subject_id = s.id
        WHERE e.student_id = actor.id AND e.institution_id = campus AND e.section_id = c.id
          AND e.program_id = c.program_id AND e.status IN ('ENROLLED','ACTIVE') AND u.status = 'ACTIVE'
          AND (now() AT TIME ZONE coalesce(i.academic_time_zone, 'UTC'))::date
            BETWEEN e.started_at AND coalesce(e.ended_at,'infinity'::date)
          AND (now() AT TIME ZONE coalesce(i.academic_time_zone, 'UTC'))::date
            BETWEEN u.planned_start AND u.planned_end
      )))
  )
$$;

-- Heads can oversee records in scope. Coursework authorship and mutation
-- require the actor's own current teaching assignment to every destination.
CREATE POLICY coursework_teaching_insert ON public.assignments AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (
    public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD','FACULTY')
    OR (faculty_id=auth.uid() AND skillarc_private.teaches_sections(subject_id,section_ids))
  );
CREATE POLICY coursework_teaching_update ON public.assignments AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (
    public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD','FACULTY')
    OR (faculty_id=auth.uid() AND skillarc_private.teaches_sections(subject_id,section_ids))
  ) WITH CHECK (
    public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD','FACULTY')
    OR (faculty_id=auth.uid() AND skillarc_private.teaches_sections(subject_id,section_ids))
  );
CREATE POLICY coursework_teaching_delete ON public.assignments AS RESTRICTIVE
  FOR DELETE TO authenticated USING (
    public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD','FACULTY')
    OR (faculty_id=auth.uid() AND skillarc_private.teaches_sections(subject_id,section_ids))
  );

-- Grade column metadata belongs to its author. A head with oversight alone
-- can still see the columns but cannot create, overwrite or delete them.
CREATE FUNCTION skillarc_private.teaches_grade_column(p_subject uuid,p_author uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT p_author=auth.uid() AND EXISTS (
    SELECT FROM public.sections s JOIN public.subjects sub ON sub.id=p_subject
      AND sub.institution_id=s.institution_id
      AND (sub.program_id IS NULL OR sub.program_id=s.program_id)
      AND sub.semester=s.semester
    WHERE skillarc_private.teaches_sections(sub.id,ARRAY[s.id])
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.teaches_grade_column(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.teaches_grade_column(uuid,uuid) TO authenticated;

CREATE POLICY grade_column_teaching_insert ON public.grade_columns AS RESTRICTIVE
  FOR INSERT TO authenticated WITH CHECK (
    public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD','FACULTY')
    OR skillarc_private.teaches_grade_column(subject_id,created_by)
  );
CREATE POLICY grade_column_teaching_update ON public.grade_columns AS RESTRICTIVE
  FOR UPDATE TO authenticated USING (
    public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD','FACULTY')
    OR skillarc_private.teaches_grade_column(subject_id,created_by)
  ) WITH CHECK (
    public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD','FACULTY')
    OR skillarc_private.teaches_grade_column(subject_id,created_by)
  );
CREATE POLICY grade_column_teaching_delete ON public.grade_columns AS RESTRICTIVE
  FOR DELETE TO authenticated USING (
    public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD','FACULTY')
    OR skillarc_private.teaches_grade_column(subject_id,created_by)
  );

CREATE OR REPLACE FUNCTION skillarc_private.head_subject(subject uuid, target_section uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users u
    JOIN public.subjects s ON s.institution_id = u.institution_id
    WHERE u.id = auth.uid() AND u.role = 'PROGRAM_HEAD' AND u.is_active AND s.id = subject
      AND (target_section IS NULL OR EXISTS (
        SELECT FROM public.sections c WHERE c.id = target_section
          AND c.institution_id = s.institution_id AND c.program_id = s.program_id))
      AND (skillarc_private.head_program(s.program_id)
        OR (target_section IS NOT NULL AND skillarc_private.teaches_class(u.id,s.id,target_section))
        OR (target_section IS NULL AND EXISTS (
          SELECT FROM public.faculty_subjects f WHERE f.faculty_id=u.id AND f.subject_id=s.id
            AND f.institution_id=u.institution_id
        )))
  )
$$;
CREATE OR REPLACE FUNCTION skillarc_private.head_section(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (SELECT FROM public.sections c JOIN public.users u ON u.institution_id = c.institution_id
    WHERE u.id = auth.uid() AND u.role = 'PROGRAM_HEAD' AND u.is_active AND c.id = target
      AND (skillarc_private.head_program(c.program_id) OR EXISTS (
        SELECT FROM public.faculty_subjects f WHERE f.faculty_id=u.id AND f.institution_id=c.institution_id
          AND skillarc_private.teaches_class(u.id,f.subject_id,c.id)
      )))
$$;

CREATE OR REPLACE FUNCTION public.current_user_can_read_attendance_session(p_session_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.attendance_sessions AS session
    WHERE session.id = p_session_id
      AND (
        CASE WHEN public.current_user_role()='FACULTY' THEN
          skillarc_private.teaches_class(auth.uid(),session.subject_id,session.section_id)
        ELSE public.current_user_can_manage_subject(session.subject_id,session.section_id) END
        OR public.current_user_can_access_student_subject(
          (SELECT auth.uid()), session.subject_id, ARRAY[session.section_id]
        )
        OR EXISTS (
          SELECT 1 FROM public.parent_student_relations AS relation
          WHERE relation.parent_id = (SELECT auth.uid())
            AND public.current_user_can_access_student_subject(
              relation.student_id, session.subject_id, ARRAY[session.section_id]
            )
        )
        OR EXISTS (
          SELECT 1 FROM public.attendance_records AS record
          WHERE record.session_id = session.id
            AND (record.student_id = (SELECT auth.uid())
              OR public.user_is_linked_student(record.student_id))
        )
      )
  );
$$;

-- Keep permitted roster reads in sync with teaching for sectionless mappings.
CREATE OR REPLACE FUNCTION skillarc_private.current_faculty_learner(p_student uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users a JOIN public.institutions i ON i.id=a.institution_id
    JOIN public.faculty_subjects f ON f.faculty_id=a.id AND f.institution_id=i.id
    JOIN public.students s ON s.id=p_student AND s.institution_id=i.id
    WHERE a.id=auth.uid() AND a.role='FACULTY' AND a.is_active AND a.organization_id=i.organization_id
      AND skillarc_private.teaches_class(a.id,f.subject_id,s.section_id)
      AND skillarc_private.in_class_on(s.id,s.section_id,f.subject_id,
        (now() AT TIME ZONE coalesce(i.academic_time_zone,'UTC'))::date)
  )
$$;
CREATE POLICY faculty_current_class_roster ON public.students FOR SELECT TO authenticated
  USING (skillarc_private.current_faculty_learner(id));
CREATE POLICY faculty_current_class_profiles ON public.users FOR SELECT TO authenticated
  USING (role='STUDENT' AND skillarc_private.current_faculty_learner(id));

CREATE OR REPLACE FUNCTION skillarc_private.may_assess(p_student uuid,p_subject uuid,p_sections uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT NOT EXISTS (
    SELECT FROM unnest(p_sections) destination(id)
    WHERE NOT EXISTS (
      SELECT FROM public.subjects sub JOIN public.sections target ON target.id=destination.id
        AND target.institution_id=sub.institution_id
        AND (sub.program_id IS NULL OR sub.program_id=target.program_id) AND target.semester=sub.semester
      WHERE sub.id=p_subject
    )
  ) AND EXISTS (
    SELECT FROM public.users a
    JOIN public.sections s ON s.institution_id=a.institution_id
    WHERE a.id=auth.uid() AND a.role IN ('FACULTY','HOD','PROGRAM_HEAD') AND a.is_active
      AND (coalesce(cardinality(p_sections),0)=0 OR s.id=ANY(p_sections))
      AND skillarc_private.teaches_sections(p_subject,ARRAY[s.id])
      AND skillarc_private.course_member(p_student,p_subject,ARRAY[s.id])
  )
$$;
