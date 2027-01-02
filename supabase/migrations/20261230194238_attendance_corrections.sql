-- An atomic, actor-bound register replaces the separate table mutations.
-- Old slots are not renumbered or deduplicated. Ambiguity requires review.
ALTER TABLE public.attendance_sessions ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
CREATE TABLE public.attendance_revisions (
  session_id uuid NOT NULL REFERENCES public.attendance_sessions(id),
  revision integer NOT NULL CHECK (revision > 0),
  institution_id uuid NOT NULL REFERENCES public.institutions(id),
  actor_id uuid NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason text,
  previous_state jsonb,
  resulting_state jsonb NOT NULL,
  PRIMARY KEY (session_id,revision),
  CHECK ((revision=1 AND previous_state IS NULL) OR
    (revision>1 AND previous_state IS NOT NULL AND reason IS NOT NULL AND reason ~ '[^[:space:]]'))
);
CREATE INDEX attendance_revision_campus ON public.attendance_revisions(institution_id,created_at DESC);
CREATE INDEX attendance_revision_actor ON public.attendance_revisions(actor_id);
CREATE INDEX attendance_slot_lookup ON public.attendance_sessions(section_id,attendance_date,period);
CREATE INDEX attendance_register_learner ON public.attendance_records(session_id,student_id);
ALTER TABLE public.attendance_revisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.attendance_revisions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.attendance_revisions TO service_role;

REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.attendance_sessions,public.attendance_records,
  public.warning_letters,public.attendance_warning_letters FROM PUBLIC,anon,authenticated;
DROP POLICY IF EXISTS attendance_sessions_manage_scoped ON public.attendance_sessions;
DROP POLICY IF EXISTS attendance_records_manage_scoped ON public.attendance_records;

-- Access to the shared class does not confer access to classmates' marks.
CREATE POLICY personal_or_linked_attendance ON public.attendance_records AS RESTRICTIVE FOR SELECT TO authenticated
  USING (CASE public.current_user_role()
    WHEN 'STUDENT' THEN student_id=(SELECT auth.uid())
    WHEN 'PARENT' THEN public.user_is_linked_student(student_id)
    ELSE public.current_user_role() IN ('FACULTY','HOD','PROGRAM_HEAD','INSTITUTION_ADMIN','ORG_ADMIN','SUPER_ADMIN')
  END);

CREATE FUNCTION skillarc_private.register_snapshot(p_session uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT to_jsonb(s) || jsonb_build_object('records',coalesce((
    SELECT jsonb_agg(to_jsonb(r) ORDER BY r.student_id,r.id)
    FROM public.attendance_records r WHERE r.session_id=s.id
  ),'[]'::jsonb)) FROM public.attendance_sessions s WHERE s.id=p_session
$$;
REVOKE ALL ON FUNCTION skillarc_private.register_snapshot(uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.save_attendance_register(
  p_section uuid, p_subject uuid, p_date date, p_period integer,
  p_session uuid, p_revision integer, p_reason text, p_notes text, p_records jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
  campus uuid;
  role_name text;
  zone_name text;
  entry public.attendance_sessions%ROWTYPE;
  previous jsonb;
  resulting jsonb;
  matching_sessions integer;
  participants uuid[];
  mark record;
  correction_reason text := nullif(btrim(p_reason),'');
BEGIN
  IF actor IS NULL OR p_section IS NULL OR p_subject IS NULL OR p_date IS NULL OR NOT isfinite(p_date)
    OR p_period IS NULL OR p_period < 1 OR p_revision IS NULL OR p_revision<0
    OR (p_session IS NULL)<>(p_revision=0)
    OR length(p_notes)>4000 OR length(p_reason)>1000 OR jsonb_typeof(p_records) IS DISTINCT FROM 'array' THEN
    RAISE invalid_parameter_value;
  END IF;
  IF jsonb_array_length(p_records) NOT BETWEEN 1 AND 2000 THEN RAISE invalid_parameter_value; END IF;

  -- Stabilize the actor and assignment before deciding who can sign.
  SELECT u.institution_id,u.role,i.academic_time_zone INTO campus,role_name,zone_name
    FROM public.users u JOIN public.institutions i ON i.id=u.institution_id AND i.organization_id=u.organization_id
    WHERE u.id=actor AND u.is_active FOR SHARE OF u,i;
  IF campus IS NULL THEN RAISE insufficient_privilege; END IF;
  PERFORM 1 FROM public.faculty_subjects f WHERE f.faculty_id=actor AND f.subject_id=p_subject
    AND f.institution_id=campus AND (f.section_id=p_section OR f.section_id IS NULL) ORDER BY id FOR SHARE;
  IF NOT skillarc_private.attendance_access(actor,p_section,p_subject,true) THEN
    RAISE insufficient_privilege;
  END IF;
  IF p_date>(clock_timestamp() AT TIME ZONE coalesce(zone_name,'UTC'))::date THEN
    RAISE EXCEPTION 'Future register' USING ERRCODE='22008';
  END IF;

  -- Serialize even when there is no session row to lock. The date component
  -- uses calendar days so that DateStyle cannot change the lock key.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    p_section::text || '/' || (p_date-date '2000-01-01')::text || '/' || p_period::text,0));
  SELECT count(*) INTO matching_sessions FROM public.attendance_sessions s
    WHERE s.section_id=p_section AND s.attendance_date=p_date AND s.period=p_period;
  IF matching_sessions>1 OR (matching_sessions=0)<>(p_session IS NULL) THEN
    RAISE EXCEPTION 'Register changed' USING ERRCODE='40001';
  END IF;
  IF matching_sessions=1 THEN
    SELECT * INTO entry FROM public.attendance_sessions s
      WHERE s.section_id=p_section AND s.attendance_date=p_date AND s.period=p_period FOR UPDATE;
    IF NOT FOUND OR entry.id IS DISTINCT FROM p_session OR entry.revision<>p_revision
      OR entry.subject_id IS DISTINCT FROM p_subject THEN
      RAISE EXCEPTION 'Register changed' USING ERRCODE='40001';
    END IF;
    IF role_name<>'INSTITUTION_ADMIN' AND entry.faculty_id IS DISTINCT FROM actor THEN
      RAISE insufficient_privilege;
    END IF;
    IF correction_reason IS NULL OR correction_reason !~ '[^[:space:]]' THEN
      RAISE EXCEPTION 'Reason required' USING ERRCODE='22023';
    END IF;
    PERFORM 1 FROM public.attendance_records r WHERE r.session_id=entry.id ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT FROM public.attendance_records r WHERE r.session_id=entry.id
      GROUP BY student_id HAVING count(*)>1) THEN
      RAISE EXCEPTION 'Duplicate marks need review' USING ERRCODE='23514';
    END IF;
    previous := skillarc_private.register_snapshot(entry.id);
  END IF;
  SELECT array_agg(DISTINCT m.student_id) INTO participants
    FROM jsonb_to_recordset(p_records) m(student_id uuid,status text,notes text)
    WHERE m.student_id IS NOT NULL AND m.status IN ('PRESENT','LATE','ABSENT','APPROVED_ABSENCE')
      AND coalesce(length(m.notes),0)<=2000;
  IF coalesce(cardinality(participants),0)<>jsonb_array_length(p_records) THEN
    RAISE invalid_parameter_value;
  END IF;
  -- Placement changes lock the learner before the enrolment and its units.
  PERFORM 1 FROM public.students s WHERE s.id=ANY(participants) AND s.institution_id=campus ORDER BY id FOR SHARE;
  PERFORM 1 FROM public.enrolments e WHERE e.student_id=ANY(participants) AND e.institution_id=campus ORDER BY id FOR SHARE;
  PERFORM 1 FROM public.enrolment_units u JOIN public.enrolments e ON e.id=u.enrolment_id
    WHERE e.student_id=ANY(participants) AND e.institution_id=campus ORDER BY u.id FOR SHARE OF u;
  IF EXISTS (
    SELECT FROM unnest(participants) target WHERE NOT EXISTS (
      SELECT FROM public.users u JOIN public.institutions i ON u.institution_id=i.id AND u.organization_id=i.organization_id
      WHERE u.id=target AND i.id=campus AND u.role='STUDENT'
        AND skillarc_private.in_class_on(u.id,p_section,p_subject,p_date)
    )
  ) THEN
    RAISE EXCEPTION 'Roster changed' USING ERRCODE='23514';
  END IF;
  IF entry.id IS NULL THEN
    INSERT INTO public.attendance_sessions(section_id,subject_id,faculty_id,attendance_date,period,session_notes)
      VALUES(p_section,p_subject,actor,p_date,p_period,nullif(p_notes,'')) RETURNING * INTO entry;
  ELSE
    UPDATE public.attendance_sessions s SET revision=s.revision+1,session_notes=nullif(p_notes,'')
      WHERE s.id=entry.id RETURNING * INTO entry;
  END IF;
  -- Absence from the submitted set is not deletion. Preserve the record ID
  -- for every changed mark, including corrections to pre-migration sheets.
  FOR mark IN SELECT * FROM jsonb_to_recordset(p_records) m(student_id uuid,status text,notes text) LOOP
    UPDATE public.attendance_records r SET status=CASE
        WHEN r.status='EXCUSED' AND mark.status='APPROVED_ABSENCE' THEN r.status ELSE mark.status END,
      notes=nullif(mark.notes,'')
      WHERE r.session_id=entry.id AND r.student_id=mark.student_id;
    IF NOT FOUND THEN
      INSERT INTO public.attendance_records(session_id,student_id,status,notes)
        VALUES(entry.id,mark.student_id,mark.status,nullif(mark.notes,''));
    END IF;
  END LOOP;
  resulting := skillarc_private.register_snapshot(entry.id);
  IF previous IS NOT NULL AND (previous-'revision')=(resulting-'revision') THEN
    RAISE EXCEPTION 'No change to record' USING ERRCODE='P0002';
  END IF;
  INSERT INTO public.attendance_revisions(session_id,revision,institution_id,actor_id,reason,previous_state,resulting_state)
    VALUES(entry.id,entry.revision,campus,actor,correction_reason,previous,resulting);
  RETURN jsonb_build_object('id',entry.id,'revision',entry.revision);
END
$$;
REVOKE ALL ON FUNCTION public.save_attendance_register(uuid,uuid,date,integer,uuid,integer,text,text,jsonb)
  FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.save_attendance_register(uuid,uuid,date,integer,uuid,integer,text,text,jsonb)
  TO authenticated;
-- The selected slot, marks, authority and roster share one read snapshot.
CREATE FUNCTION public.attendance_sheet(
  p_actor uuid,p_section uuid,p_subject uuid,p_date date,p_period integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  register jsonb := public.attendance_roster(p_actor,p_section,p_subject,p_date);
  can_write boolean := skillarc_private.attendance_access(p_actor,p_section,p_subject,true);
  entry public.attendance_sessions%ROWTYPE;
  marks jsonb;
  rates jsonb;
BEGIN
  IF p_period IS NULL THEN RETURN jsonb_build_object('roster',register); END IF;
  IF p_period<1 THEN RAISE invalid_parameter_value; END IF;
  IF (SELECT count(*) FROM public.attendance_sessions s
    WHERE s.section_id=p_section AND s.attendance_date=p_date AND s.period=p_period)>1 THEN
    RAISE EXCEPTION 'Duplicate sessions require review' USING ERRCODE='23514';
  END IF;
  SELECT * INTO entry FROM public.attendance_sessions s
    WHERE s.section_id=p_section AND s.attendance_date=p_date AND s.period=p_period;
  IF FOUND AND entry.subject_id IS DISTINCT FROM p_subject THEN
    RAISE EXCEPTION 'Another subject occupies this period' USING ERRCODE='23505';
  END IF;
  IF entry.id IS NOT NULL AND entry.faculty_id IS DISTINCT FROM p_actor THEN
    can_write := can_write AND EXISTS (SELECT FROM public.users a WHERE a.id=p_actor AND a.role='INSTITUTION_ADMIN');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('student_id',r.student_id,'status',r.status,'notes',r.notes)),'[]'::jsonb)
    INTO marks FROM public.attendance_records r JOIN jsonb_to_recordset(register) s(id uuid) ON s.id=r.student_id
    WHERE r.session_id=entry.id AND r.status<>'NOT_MARKED';
  -- The instructor sees the selected subject and section only.
  SELECT coalesce(jsonb_object_agg(m.student_id,jsonb_build_object('total',m.total,'missed',m.missed)),'{}'::jsonb)
    INTO rates FROM (
      SELECT r.student_id,count(*) total,count(*) FILTER (WHERE r.status='ABSENT') missed
        FROM public.attendance_records r JOIN public.attendance_sessions a ON a.id=r.session_id
        JOIN jsonb_to_recordset(register) s(id uuid) ON s.id=r.student_id
        WHERE a.section_id=p_section AND a.subject_id=p_subject
          AND r.status IN ('PRESENT','LATE','ABSENT','APPROVED_ABSENCE','EXCUSED')
        GROUP BY r.student_id
    ) m;
  RETURN jsonb_build_object('advisories',EXISTS (
      SELECT FROM public.users u JOIN public.organizations o ON o.id=u.organization_id
        WHERE u.id=p_actor AND 'interventions'=ANY(o.features)
    ),'roster',register,'marks',marks,'counts',rates,'canEdit',can_write,
    'sessionId',entry.id,'revision',coalesce(entry.revision,0),'sessionNotes',entry.session_notes,
    'facultyName',(SELECT u.name FROM public.users u JOIN public.sections s ON s.institution_id=u.institution_id
      WHERE s.id=p_section AND u.id=entry.faculty_id));
END
$$;
REVOKE ALL ON FUNCTION public.attendance_sheet(uuid,uuid,uuid,date,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.attendance_sheet(uuid,uuid,uuid,date,integer) TO service_role;

-- A private advisory is computed on demand. No letters, flags on the student
-- record, background work or messages are created when a threshold is crossed.
CREATE FUNCTION public.campus_attendance_summary(p_actor uuid,p_advisories boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  campus uuid;
  result jsonb;
BEGIN
  SELECT i.id INTO campus FROM public.users a JOIN public.institutions i
    ON i.id=a.institution_id AND i.organization_id=a.organization_id
    WHERE a.id=p_actor AND a.is_active AND a.role='INSTITUTION_ADMIN';
  IF campus IS NULL THEN RAISE insufficient_privilege; END IF;

  IF p_advisories THEN
    IF NOT EXISTS (SELECT FROM public.institutions i JOIN public.organizations o ON o.id=i.organization_id
      WHERE i.id=campus AND 'interventions'=ANY(o.features)) THEN
      RAISE insufficient_privilege;
    END IF;
    SELECT jsonb_agg(to_jsonb(m) ORDER BY m.name,m.id) INTO result FROM (
      SELECT l.id,u.name,l.registration_number,count(*) AS total,
        count(*) FILTER (WHERE r.status<>'ABSENT') AS attended
      FROM public.attendance_records r
      JOIN public.attendance_sessions a ON a.id=r.session_id
      JOIN public.sections s ON s.id=a.section_id AND s.institution_id=campus
      JOIN public.subjects c ON c.id=a.subject_id AND c.institution_id=campus
      JOIN public.students l ON l.id=r.student_id AND l.institution_id=campus
      JOIN public.users u ON u.id=l.id AND u.institution_id=campus
        AND u.is_active AND u.role='STUDENT'
      WHERE l.withdrawn_on IS NULL AND l.section_id IS NOT NULL
        AND r.status IN ('PRESENT','LATE','ABSENT','APPROVED_ABSENCE','EXCUSED')
      GROUP BY l.id,u.name,l.registration_number
      HAVING 5 * count(*) FILTER (WHERE r.status<>'ABSENT') < 4 * count(*)
    ) m;
  ELSE
    SELECT jsonb_agg(to_jsonb(m) ORDER BY m.attendance_date,m.period,m.session_id) INTO result FROM (
      SELECT a.id AS session_id,a.subject_id,a.section_id,a.attendance_date,a.period,count(*) AS total_count,
        count(*) FILTER (WHERE r.status='PRESENT') AS present_count,
        count(*) FILTER (WHERE r.status='LATE') AS late_count,
        count(*) FILTER (WHERE r.status='ABSENT') AS absent_count,
        count(*) FILTER (WHERE r.status IN ('APPROVED_ABSENCE','EXCUSED')) AS approved_count
      FROM public.attendance_records r
      JOIN public.attendance_sessions a ON a.id=r.session_id
      JOIN public.sections s ON s.id=a.section_id AND s.institution_id=campus
      JOIN public.subjects c ON c.id=a.subject_id AND c.institution_id=campus
      JOIN public.students l ON l.id=r.student_id AND l.institution_id=campus
      WHERE r.status IN ('PRESENT','LATE','ABSENT','APPROVED_ABSENCE','EXCUSED')
      GROUP BY a.id
    ) m;
  END IF;
  RETURN coalesce(result,'[]'::jsonb);
END
$$;
REVOKE ALL ON FUNCTION public.campus_attendance_summary(uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.campus_attendance_summary(uuid,boolean) TO service_role;
