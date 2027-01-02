-- End or move a student's current placement without deleting an identity,
-- historical assessment, payment obligation, attendance mark or submission.
ALTER TABLE public.students
  ADD COLUMN placement_revision integer NOT NULL DEFAULT 0 CHECK (placement_revision >= 0),
  ADD COLUMN withdrawn_on date;
ALTER TABLE public.enrolment_timetable_slots ADD COLUMN retired_at timestamptz;

-- Profile edits may not move a learner or remove an enrolment. The workflow
-- below is reachable only via the authenticated, non-impersonating server.
REVOKE UPDATE, DELETE ON public.students FROM PUBLIC, anon, authenticated;
GRANT UPDATE (registration_number, admission_year, dob, gender) ON public.students TO authenticated;
REVOKE DELETE ON public.users FROM PUBLIC, anon, authenticated;

CREATE TABLE public.student_placement_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  institution_id uuid NOT NULL REFERENCES public.institutions(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  enrolment_id uuid REFERENCES public.enrolments(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('TRANSFER','WITHDRAW')),
  revision integer NOT NULL CHECK (revision > 0),
  request_id uuid NOT NULL,
  reason text,
  effective_on date NOT NULL,
  created_at timestamptz NOT NULL,
  previous_state jsonb NOT NULL,
  resulting_state jsonb NOT NULL,
  UNIQUE(student_id, revision),
  UNIQUE(student_id, request_id),
  CHECK (action <> 'WITHDRAW' OR (reason IS NOT NULL AND length(btrim(reason)) BETWEEN 1 AND 1000))
);
CREATE INDEX student_placement_by_campus ON public.student_placement_events(institution_id, effective_on);
CREATE INDEX student_placement_by_actor ON public.student_placement_events(actor_id);
CREATE INDEX student_placement_by_enrolment ON public.student_placement_events(enrolment_id);
CREATE INDEX student_placement_by_date ON public.student_placement_events(student_id, effective_on, revision);
ALTER TABLE public.student_placement_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.student_placement_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.student_placement_events TO service_role;
CREATE POLICY placement_events_server_read ON public.student_placement_events FOR SELECT TO service_role USING (true);

-- Department joins must agree with the program that was actually saved by
-- direct onboarding, import or admission. Do not infer an oversight role.
CREATE FUNCTION skillarc_private.sync_student_department() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  UPDATE public.users u SET department_id=p.department_id
    FROM public.programs p
    WHERE u.id=NEW.id AND u.role='STUDENT' AND u.institution_id=NEW.institution_id
      AND p.id=NEW.program_id AND p.institution_id=u.institution_id
      AND u.department_id IS DISTINCT FROM p.department_id;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.sync_student_department() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER sync_student_department AFTER INSERT OR UPDATE OF program_id, section_id ON public.students
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.sync_student_department();

CREATE FUNCTION public.change_student_placement(
  p_actor uuid, p_student uuid, p_action text, p_request uuid, p_revision integer,
  p_section uuid, p_enrolment uuid, p_target uuid, p_confirmed boolean, p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  learner public.students%ROWTYPE;
  existing public.student_placement_events%ROWTYPE;
  qualification public.enrolments%ROWTYPE;
  target public.sections%ROWTYPE;
  campus uuid;
  zone text;
  moment timestamptz;
  effective date;
  prior jsonb;
  result jsonb;
  reason_text text := nullif(btrim(p_reason), '');
  active_count integer;
BEGIN
  SELECT i.id, i.academic_time_zone INTO campus, zone
  FROM public.users a JOIN public.institutions i ON i.id=a.institution_id AND i.organization_id=a.organization_id
  WHERE a.id=p_actor AND a.role='INSTITUTION_ADMIN' AND a.is_active
  FOR SHARE OF a,i;
  IF campus IS NULL THEN RAISE insufficient_privilege; END IF;
  SELECT s.* INTO learner FROM public.students s
    JOIN public.users u ON u.id=s.id AND u.institution_id=s.institution_id AND u.role='STUDENT'
    JOIN public.institutions i ON i.id=s.institution_id AND i.organization_id=u.organization_id
    WHERE s.id=p_student AND s.institution_id=campus FOR UPDATE OF s,u;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  IF p_request IS NULL OR p_revision IS NULL OR p_section IS NULL OR p_action IS NULL
    OR p_action NOT IN ('TRANSFER','WITHDRAW')
    OR (p_action='WITHDRAW' AND (p_confirmed IS NOT TRUE OR reason_text IS NULL
      OR reason_text !~ '[^[:space:]]' OR length(reason_text)>1000 OR p_target IS NOT NULL))
    OR (p_action='TRANSFER' AND (p_target IS NULL OR p_target=p_section OR p_reason IS NOT NULL))
  THEN RAISE EXCEPTION 'Invalid placement request' USING ERRCODE='22023'; END IF;

  SELECT * INTO existing FROM public.student_placement_events
    WHERE student_id=p_student AND request_id=p_request;
  IF FOUND THEN
    IF existing.institution_id=campus AND existing.actor_id=p_actor AND existing.action=p_action
      AND existing.revision=p_revision+1 AND existing.enrolment_id IS NOT DISTINCT FROM p_enrolment
      AND (existing.previous_state->>'section_id')::uuid=p_section
      AND (existing.resulting_state->>'section_id')::uuid IS NOT DISTINCT FROM p_target
      AND existing.reason IS NOT DISTINCT FROM reason_text
    THEN RETURN jsonb_build_object('revision',existing.revision,'effective_on',existing.effective_on,'replayed',true);
    END IF;
    RAISE EXCEPTION 'Request already used' USING ERRCODE='23505';
  END IF;

  IF zone IS NULL OR NOT EXISTS (SELECT FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN
    RAISE EXCEPTION 'Configure the campus time zone first' USING ERRCODE='23514';
  END IF;
  IF learner.placement_revision<>p_revision OR learner.withdrawn_on IS NOT NULL
    OR learner.section_id IS DISTINCT FROM p_section OR learner.program_id IS NULL OR NOT EXISTS (
      SELECT FROM public.sections s JOIN public.programs p ON p.id=s.program_id
      WHERE s.id=p_section AND s.institution_id=campus AND s.program_id=learner.program_id
        AND p.institution_id=campus FOR SHARE OF s,p
    )
  THEN RAISE EXCEPTION 'Placement changed' USING ERRCODE='23514'; END IF;
  IF p_action='TRANSFER' THEN
    SELECT * INTO target FROM public.sections WHERE id=p_target
      AND institution_id=campus AND program_id=learner.program_id FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid section' USING ERRCODE='23514'; END IF;
  END IF;

  PERFORM 1 FROM public.enrolments e WHERE e.student_id=p_student ORDER BY e.id FOR UPDATE;
  moment := clock_timestamp();
  effective := (moment AT TIME ZONE zone)::date;
  IF EXISTS (SELECT FROM public.enrolments WHERE student_id=p_student) THEN
    SELECT count(*) INTO active_count FROM public.enrolments e
    WHERE e.student_id=p_student AND e.institution_id=campus AND e.section_id=p_section
      AND e.program_id=learner.program_id AND e.status IN ('ENROLLED','ACTIVE')
      AND e.started_at<=effective AND (e.ended_at IS NULL OR e.ended_at>=effective);
    SELECT * INTO qualification FROM public.enrolments e WHERE e.id=p_enrolment
      AND e.student_id=p_student AND e.institution_id=campus AND e.section_id=p_section
      AND e.program_id=learner.program_id AND e.status IN ('ENROLLED','ACTIVE')
      AND e.started_at<=effective AND (e.ended_at IS NULL OR e.ended_at>=effective);
    IF active_count<>1 OR NOT FOUND THEN
      RAISE EXCEPTION 'No single current placement' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM public.enrolment_units WHERE enrolment_id=p_enrolment ORDER BY id FOR UPDATE;
  ELSIF p_enrolment IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected enrolment' USING ERRCODE='23514';
  END IF;

  prior := jsonb_build_object(
    'section_id',learner.section_id,'program_id',learner.program_id,'semester',learner.semester,
    'status',coalesce(qualification.status,'PLACED'),'started_at',qualification.started_at,
    'ended_at',qualification.ended_at,'trainer_id',qualification.trainer_id,'intake_id',learner.intake_id,
    'units',coalesce((SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM public.enrolment_units u
      WHERE u.enrolment_id=p_enrolment),'[]'::jsonb)
  );

  IF p_enrolment IS NOT NULL THEN
    -- Preserve the original timetable assignments for audit. The new section's
    -- timetable and faculty assignments are authoritative from this point.
    UPDATE public.enrolment_timetable_slots SET retired_at=moment
      WHERE enrolment_id=p_enrolment AND retired_at IS NULL;
    IF p_action='WITHDRAW' THEN
      UPDATE public.enrolments SET status='WITHDRAWN', ended_at=effective, trainer_id=NULL
        WHERE id=p_enrolment;
      UPDATE public.enrolment_units SET status='WITHDRAWN',trainer_id=NULL
        WHERE enrolment_id=p_enrolment AND status IN ('PLANNED','ACTIVE');
    ELSE
      UPDATE public.enrolments SET section_id=p_target,trainer_id=NULL WHERE id=p_enrolment;
      -- Never guess among multiple qualified trainers. The section itself
      -- still grants independently assigned teachers their normal access.
      UPDATE public.enrolment_units u SET trainer_id=(
        SELECT CASE WHEN count(DISTINCT f.faculty_id)=1 THEN (array_agg(f.faculty_id))[1] END
        FROM public.faculty_subjects f JOIN public.users a ON a.id=f.faculty_id
        WHERE f.section_id=p_target AND f.institution_id=campus AND f.subject_id=u.subject_id
          AND a.institution_id=campus AND a.is_active AND a.role IN ('FACULTY','HOD','PROGRAM_HEAD')
      ) WHERE u.enrolment_id=p_enrolment AND u.status IN ('PLANNED','ACTIVE');
    END IF;
  END IF;
  UPDATE public.students SET section_id=p_target, placement_revision=p_revision+1,
    semester=CASE WHEN p_action='TRANSFER' THEN target.semester ELSE semester END,
    withdrawn_on=CASE WHEN p_action='WITHDRAW' THEN effective END
    WHERE id=p_student RETURNING * INTO learner;
  UPDATE public.meeting_participants mp SET is_present=false,left_at=moment
    FROM public.meetings m WHERE mp.meeting_id=m.id AND mp.user_id=p_student AND mp.is_present
      AND m.institution_id=campus AND m.section_id=p_section;

  result := jsonb_build_object(
    'section_id',learner.section_id,'program_id',learner.program_id,'semester',learner.semester,
    'status',CASE WHEN p_action='WITHDRAW' THEN 'WITHDRAWN' ELSE coalesce(qualification.status,'PLACED') END,
    'started_at',qualification.started_at,
    'ended_at',CASE WHEN p_action='WITHDRAW' THEN effective ELSE qualification.ended_at END,
    'trainer_id',null,'intake_id',learner.intake_id,
    'units',coalesce((SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM public.enrolment_units u
      WHERE u.enrolment_id=p_enrolment),'[]'::jsonb)
  );
  INSERT INTO public.student_placement_events(student_id,institution_id,actor_id,enrolment_id,action,
    revision,request_id,reason,effective_on,created_at,previous_state,resulting_state)
  VALUES(p_student,campus,p_actor,p_enrolment,p_action,learner.placement_revision,
    p_request,reason_text,effective,moment,prior,result);
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
  VALUES(p_actor,'STUDENT_'||p_action,'STUDENT',p_student,jsonb_build_object(
    'institution_id',campus,'effective_on',effective,'revision',learner.placement_revision,
    'previous_section_id',p_section,'section_id',p_target),moment AT TIME ZONE 'UTC');
  RETURN jsonb_build_object('revision',learner.placement_revision,'effective_on',effective,'replayed',false);
END
$$;
REVOKE ALL ON FUNCTION public.change_student_placement(uuid,uuid,text,uuid,integer,uuid,uuid,uuid,boolean,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_student_placement(uuid,uuid,text,uuid,integer,uuid,uuid,uuid,boolean,text)
  TO service_role;

-- Withdrawn qualifications must not maintain an active faculty roster or
-- silently restore teaching access. Historical marks have separate policies.
CREATE POLICY active_faculty_enrolments ON public.enrolments AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.current_user_role()<>'FACULTY' OR (status IN ('ACTIVE','ENROLLED')
    AND started_at<=CURRENT_DATE AND (ended_at IS NULL OR ended_at>=CURRENT_DATE)));
