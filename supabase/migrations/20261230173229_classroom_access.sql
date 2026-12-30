-- Explicit teaching and current unit enrolment are both narrower than campus access.
-- Read the live assignment on every access, including after a tab has been opened.
CREATE FUNCTION skillarc_private.classroom_access(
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
    JOIN public.faculty_subjects f ON f.institution_id = i.id AND f.faculty_id = host.id
      AND f.subject_id = s.id AND (f.section_id = c.id OR (f.section_id IS NULL AND EXISTS (
        SELECT 1 FROM public.timetable_slots ts WHERE ts.faculty_id = host.id
          AND ts.section_id = c.id AND ts.subject_id = s.id AND ts.institution_id = i.id)))
    WHERE actor.id = auth.uid() AND actor.is_active AND i.id = campus
      AND 'video_call' = ANY(org.features)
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

CREATE FUNCTION skillarc_private.classroom_present(room uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.meetings m
    JOIN public.meeting_participants p ON p.meeting_id = m.id AND p.user_id = auth.uid()
    WHERE m.id = room AND m.is_active AND p.is_present AND p.left_at IS NULL
      AND skillarc_private.classroom_access(m.institution_id,m.subject_id,m.section_id,m.faculty_id,true))
$$;

REVOKE ALL ON FUNCTION skillarc_private.classroom_access(uuid,uuid,uuid,uuid,boolean),
  skillarc_private.classroom_present(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.classroom_access(uuid,uuid,uuid,uuid,boolean),
  skillarc_private.classroom_present(uuid) TO authenticated;

REVOKE ALL ON public.meetings, public.meeting_participants, public.meeting_messages
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.meetings, public.meeting_participants, public.meeting_messages TO authenticated;
GRANT INSERT (institution_id, subject_id, section_id, faculty_id, meeting_code, title, meeting_provider,
  meeting_type, is_active, scheduled_start, scheduled_end, started_at), UPDATE (is_active)
  ON public.meetings TO authenticated;
GRANT INSERT (meeting_id,user_id,is_present), UPDATE (meeting_id,user_id,is_present)
  ON public.meeting_participants TO authenticated;
GRANT INSERT (meeting_id,message) ON public.meeting_messages TO authenticated;

DROP POLICY meetings_scoped_select ON public.meetings;
CREATE POLICY meetings_scoped_select ON public.meetings FOR SELECT TO authenticated
  USING (skillarc_private.classroom_access(institution_id,subject_id,section_id,faculty_id,is_active));
CREATE POLICY classroom_create ON public.meetings FOR INSERT TO authenticated
  WITH CHECK (faculty_id = (SELECT auth.uid()) AND length(btrim(title)) > 0
    AND skillarc_private.classroom_access(institution_id,subject_id,section_id,faculty_id,false)
    AND ((meeting_type = 'instant' AND is_active)
      OR (meeting_type = 'scheduled' AND NOT is_active AND scheduled_start IS NOT NULL
        AND (scheduled_end IS NULL OR scheduled_end > scheduled_start))));
CREATE POLICY classroom_end ON public.meetings FOR UPDATE TO authenticated
  USING (faculty_id = (SELECT auth.uid()) AND is_active
    AND skillarc_private.classroom_access(institution_id,subject_id,section_id,faculty_id,false))
  WITH CHECK (faculty_id = (SELECT auth.uid()) AND NOT is_active
    AND skillarc_private.classroom_access(institution_id,subject_id,section_id,faculty_id,false));

DROP POLICY participants_scoped_select ON public.meeting_participants;
CREATE POLICY participants_scoped_select ON public.meeting_participants FOR SELECT TO authenticated
  USING (EXISTS (SELECT FROM public.meetings m WHERE m.id = meeting_id AND
    (m.faculty_id = (SELECT auth.uid()) OR user_id = (SELECT auth.uid()))));
CREATE POLICY classroom_join ON public.meeting_participants FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) AND is_present
    AND EXISTS (SELECT FROM public.meetings m WHERE m.id = meeting_id AND m.is_active));
CREATE POLICY classroom_attendance ON public.meeting_participants FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid())
    AND EXISTS (SELECT FROM public.meetings m WHERE m.id = meeting_id AND m.is_active))
  WITH CHECK (user_id = (SELECT auth.uid())
    AND EXISTS (SELECT FROM public.meetings m WHERE m.id = meeting_id AND m.is_active));

DROP POLICY messages_scoped_select ON public.meeting_messages;
DROP POLICY messages_scoped_insert ON public.meeting_messages;
CREATE POLICY messages_scoped_select ON public.meeting_messages FOR SELECT TO authenticated
  USING (NOT is_deleted AND skillarc_private.classroom_present(meeting_id));
CREATE POLICY messages_scoped_insert ON public.meeting_messages FOR INSERT TO authenticated
  WITH CHECK (sender_id = (SELECT auth.uid()) AND length(btrim(message)) > 0
    AND skillarc_private.classroom_present(meeting_id));

-- The server owns identity, the participation clock and the end of a lecture.
CREATE FUNCTION skillarc_private.author_classroom_message() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  SELECT id, name, institution_id INTO NEW.sender_id, NEW.sender_name, NEW.institution_id
    FROM public.users WHERE id = auth.uid() AND is_active;
  RETURN NEW;
END $$;
CREATE TRIGGER classroom_message BEFORE INSERT ON public.meeting_messages
  FOR EACH ROW WHEN (current_user = 'authenticated')
  EXECUTE FUNCTION skillarc_private.author_classroom_message();

CREATE FUNCTION skillarc_private.stamp_classroom_participation() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.meeting_id <> OLD.meeting_id OR NEW.user_id <> OLD.user_id) THEN
    RAISE insufficient_privilege USING MESSAGE = 'Cannot transfer participation';
  END IF;
  IF NEW.is_present THEN
    IF TG_OP = 'INSERT' OR NOT OLD.is_present THEN NEW.joined_at = clock_timestamp(); END IF;
    NEW.left_at = NULL;
  ELSE
    NEW.left_at = coalesce(NEW.left_at, clock_timestamp());
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER classroom_attendance BEFORE INSERT OR UPDATE ON public.meeting_participants
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.stamp_classroom_participation();

CREATE FUNCTION skillarc_private.end_classroom() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.ended_at = clock_timestamp();
  NEW.updated_at = NEW.ended_at;
  UPDATE public.meeting_participants SET is_present = false, left_at = NEW.ended_at
    WHERE meeting_id = OLD.id AND is_present;
  RETURN NEW;
END $$;
CREATE TRIGGER classroom_closed BEFORE UPDATE OF is_active ON public.meetings
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active)
  EXECUTE FUNCTION skillarc_private.end_classroom();
REVOKE ALL ON FUNCTION skillarc_private.author_classroom_message(),
  skillarc_private.stamp_classroom_participation(), skillarc_private.end_classroom()
  FROM PUBLIC, anon, authenticated;
