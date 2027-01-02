-- A scheduled room remains closed until its current assigned host starts it.
DROP POLICY classroom_create ON public.meetings;
CREATE POLICY classroom_create ON public.meetings FOR INSERT TO authenticated
  WITH CHECK (faculty_id = (SELECT auth.uid()) AND length(btrim(title)) > 0
    AND skillarc_private.classroom_access(institution_id,subject_id,section_id,faculty_id,false)
    AND ((meeting_type = 'instant' AND is_active)
      OR (meeting_type = 'scheduled' AND NOT is_active AND started_at IS NULL
        AND scheduled_start IS NOT NULL AND scheduled_end IS NOT NULL AND scheduled_end > scheduled_start)));

CREATE FUNCTION public.start_scheduled_classroom(p_meeting uuid) RETURNS public.meetings
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE room public.meetings%ROWTYPE; now_at timestamptz;
BEGIN
  SELECT * INTO room FROM public.meetings WHERE id = p_meeting FOR UPDATE;
  IF NOT FOUND OR room.faculty_id IS DISTINCT FROM auth.uid()
    OR NOT skillarc_private.classroom_access(room.institution_id,room.subject_id,room.section_id,room.faculty_id,false)
    -- Match the existing restrictive meetings policy for Program Heads.
    OR (public.current_user_role() = 'PROGRAM_HEAD'
      AND NOT skillarc_private.head_subject(room.subject_id,room.section_id))
    OR room.meeting_type IS DISTINCT FROM 'scheduled' THEN
    RAISE EXCEPTION 'Classroom unavailable' USING ERRCODE = '42501';
  END IF;
  IF room.is_active AND room.started_at IS NOT NULL AND room.ended_at IS NULL THEN RETURN room; END IF;
  now_at := clock_timestamp();
  IF room.is_active OR room.started_at IS NOT NULL OR room.ended_at IS NOT NULL
    OR room.scheduled_start IS NULL OR room.scheduled_end IS NULL
    OR now_at < room.scheduled_start OR now_at >= room.scheduled_end THEN
    RAISE EXCEPTION 'Classroom cannot start outside its scheduled interval' USING ERRCODE = '22023';
  END IF;
  UPDATE public.meetings SET is_active = true, started_at = now_at, updated_at = now_at
    WHERE id = room.id RETURNING * INTO room;
  RETURN room;
END $$;
REVOKE ALL ON FUNCTION public.start_scheduled_classroom(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_scheduled_classroom(uuid) TO authenticated;
