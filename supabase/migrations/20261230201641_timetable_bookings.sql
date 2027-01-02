-- A timetable slot is one cell in exactly one section's template or dated week.
-- Resolve the campus and actor on every operation. Existing assignments and
-- academic history are never removed through a timetable cascade.
CREATE FUNCTION public.can_build_timetable(p_section uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.sections s
    JOIN public.programs p ON p.id=s.program_id AND p.institution_id=s.institution_id
    JOIN public.institutions i ON i.id=s.institution_id
    JOIN public.users a ON a.id=auth.uid() AND a.is_active
    WHERE s.id=p_section AND (
      a.role='SUPER_ADMIN' OR (a.organization_id=i.organization_id AND (
        a.role='ORG_ADMIN' OR (a.institution_id=i.id AND (
          a.role='INSTITUTION_ADMIN'
          OR (a.role='HOD' AND p.department_id=skillarc_private.hod_department())
          OR (a.role='PROGRAM_HEAD' AND skillarc_private.head_program(p.id))
          OR (a.role='FACULTY' AND EXISTS (
            SELECT FROM public.user_permissions up JOIN public.permissions perm ON perm.id=up.permission_id
            WHERE up.user_id=a.id AND perm.name='timetable_builder'
          ))
        ))
      ))
    )
  )
$$;

REVOKE INSERT,UPDATE,DELETE,TRUNCATE ON public.timetable_slots FROM PUBLIC,anon,authenticated;
REVOKE DELETE,TRUNCATE ON public.timetable_weeks FROM PUBLIC,anon,authenticated;
DROP POLICY timetable_slots_manage_scoped ON public.timetable_slots;
DROP POLICY timetable_weeks_manage_scoped ON public.timetable_weeks;
CREATE POLICY timetable_week_builders ON public.timetable_weeks FOR ALL TO authenticated
  USING (public.can_build_timetable(section_id))
  WITH CHECK (public.can_build_timetable(section_id));
CREATE POLICY timetable_heads_scope ON public.timetable_weeks AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() NOT IN ('HOD','PROGRAM_HEAD')
    OR public.can_build_timetable(section_id)
    OR (public.current_user_role()='PROGRAM_HEAD' AND skillarc_private.head_section(section_id)));
CREATE POLICY timetable_hod_scope ON public.timetable_slots AS RESTRICTIVE TO authenticated
  USING (public.current_user_role()<>'HOD' OR public.can_build_timetable(section_id));

CREATE FUNCTION skillarc_private.validate_week() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  -- Privileged fixture loads also seed dormant weeks. Feature gating applies
  -- to the signed-in editor and cannot be overridden by a stale menu.
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('schedule:'||NEW.institution_id,0));
  IF NOT public.can_build_timetable(NEW.section_id) OR NOT EXISTS (
    SELECT FROM public.sections s
    JOIN public.institutions i ON i.id=s.institution_id
    JOIN public.organizations o ON o.id=i.organization_id
    WHERE s.id=NEW.section_id AND i.id=NEW.institution_id AND s.semester=NEW.semester
      AND 'multi_week_timetable'=ANY(o.features)
  ) THEN RAISE EXCEPTION 'Week unavailable' USING ERRCODE='42501'; END IF;
  IF TG_OP='UPDATE' THEN
    IF (OLD.id,OLD.section_id,OLD.institution_id,OLD.semester) IS DISTINCT FROM
       (NEW.id,NEW.section_id,NEW.institution_id,NEW.semester)
       OR ((OLD.start_date,OLD.end_date) IS DISTINCT FROM (NEW.start_date,NEW.end_date)
         AND EXISTS (SELECT FROM public.timetable_slots WHERE week_id=OLD.id)) THEN
      RAISE EXCEPTION 'Only an empty week can be moved' USING ERRCODE='22023';
    END IF;
  END IF;
  IF NEW.week_number<1 OR NEW.end_date-NEW.start_date NOT BETWEEN 0 AND 6
    OR EXISTS (SELECT FROM public.timetable_weeks w WHERE w.id<>NEW.id
      AND w.section_id=NEW.section_id AND w.semester=NEW.semester AND
        (w.week_number=NEW.week_number OR (w.start_date<=NEW.end_date AND w.end_date>=NEW.start_date))) THEN
    RAISE EXCEPTION 'Choose a distinct week number and non-overlapping dates within seven days' USING ERRCODE='22023';
  END IF;
  NEW.updated_at=clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.validate_week() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER validate_week BEFORE INSERT OR UPDATE ON public.timetable_weeks
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.validate_week();

-- Compare effective teaching days across sections. A week UUID belongs to
-- only one section. Comparing it across sections misses real clashes.
CREATE FUNCTION skillarc_private.assert_available(
  candidate public.timetable_slots, multi boolean, target_date date
) RETURNS void LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  conflict record;
  location text := lower(btrim(regexp_replace(candidate.room,'[[:space:]]+',' ','g')));
BEGIN
  SELECT t.faculty_id=candidate.faculty_id AS staff INTO conflict
    FROM public.timetable_slots t
    LEFT JOIN public.timetable_weeks w ON w.id=t.week_id AND w.section_id=t.section_id
    WHERE t.institution_id=candidate.institution_id AND t.day=candidate.day AND t.period=candidate.period
      AND t.id IS DISTINCT FROM candidate.id
      AND (t.faculty_id=candidate.faculty_id OR
        (location<>'' AND t.delivery_mode IS DISTINCT FROM 'ONLINE'
          AND lower(btrim(regexp_replace(t.room,'[[:space:]]+',' ','g')))=location))
      AND (
        (t.week_id IS NULL AND (NOT multi OR NOT EXISTS (
          SELECT FROM public.timetable_weeks q WHERE q.section_id=t.section_id AND q.semester=t.semester
        ))) OR (multi AND w.id IS NOT NULL AND
          (target_date IS NULL OR target_date BETWEEN w.start_date AND w.end_date))
      )
    ORDER BY (t.faculty_id=candidate.faculty_id) DESC NULLS LAST LIMIT 1;
  IF FOUND THEN
    IF conflict.staff THEN RAISE EXCEPTION 'Faculty member is already booked' USING ERRCODE='23505'; END IF;
    RAISE EXCEPTION 'Room is already booked' USING ERRCODE='23505';
  END IF;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.assert_available(public.timetable_slots,boolean,date)
  FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.write_timetable_slot(p_change jsonb, notify_class boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  actor uuid := auth.uid();
  request public.timetable_slots := jsonb_populate_record(NULL::public.timetable_slots,p_change);
  old_slot public.timetable_slots;
  result public.timetable_slots;
  deleting boolean := coalesce((p_change->>'remove')::boolean,false);
  series boolean;
  first_day date;
  last_day date;
  class_date date;
  weekday integer := array_position(ARRAY['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'],request.day);
  timings jsonb;
  role_name text;
BEGIN
  IF NOT public.can_build_timetable(request.section_id) THEN
    RAISE EXCEPTION 'Section unavailable' USING ERRCODE='42501';
  END IF;
  SELECT s.institution_id,i.organization_id INTO request.institution_id,request.organization_id
    FROM public.sections s JOIN public.institutions i ON i.id=s.institution_id
    WHERE s.id=request.section_id AND s.semester=request.semester FOR SHARE OF s,i;
  IF NOT FOUND THEN RAISE EXCEPTION 'Section unavailable' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('schedule:'||request.institution_id,0));
  SELECT a.role,coalesce('multi_week_timetable'=ANY(o.features),false) INTO role_name,series
    FROM public.users a JOIN public.organizations o ON o.id=request.organization_id
    WHERE a.id=actor AND a.is_active FOR SHARE OF a,o;
  IF NOT FOUND OR NOT public.can_build_timetable(request.section_id) THEN
    RAISE EXCEPTION 'Section unavailable' USING ERRCODE='42501';
  END IF;
  IF request.week_id IS NOT NULL THEN
    SELECT w.start_date,w.end_date INTO first_day,last_day FROM public.timetable_weeks w
      WHERE series AND w.id=request.week_id AND w.section_id=request.section_id
        AND w.institution_id=request.institution_id AND w.semester=request.semester;
    IF NOT FOUND THEN RAISE EXCEPTION 'Week unavailable' USING ERRCODE='42501'; END IF;
    class_date=first_day+((weekday-extract(isodow FROM first_day)::int+7)%7);
  ELSIF series AND EXISTS (SELECT FROM public.timetable_weeks w
      WHERE w.section_id=request.section_id AND w.semester=request.semester) THEN
    RAISE EXCEPTION 'Choose a published week' USING ERRCODE='22023';
  END IF;
  SELECT * INTO old_slot FROM public.timetable_slots t
    WHERE t.section_id=request.section_id AND t.institution_id=request.institution_id
      AND t.semester=request.semester AND t.day=request.day AND t.period=request.period
      AND t.week_id IS NOT DISTINCT FROM request.week_id FOR UPDATE;
  IF old_slot.id IS NOT NULL AND (NOT public.current_user_can_manage_subject(old_slot.subject_id,old_slot.section_id)
      OR (role_name='FACULTY' AND old_slot.faculty_id IS DISTINCT FROM actor)) THEN
    RAISE EXCEPTION 'Class unavailable' USING ERRCODE='42501';
  END IF;
  IF old_slot.id IS DISTINCT FROM request.id OR old_slot.updated_at IS DISTINCT FROM request.updated_at
     OR (deleting AND old_slot.id IS NULL) THEN
    RAISE EXCEPTION 'Class changed. Reload the timetable before editing.' USING ERRCODE='40001';
  END IF;
  IF old_slot.id IS NOT NULL AND (deleting OR request.subject_id IS DISTINCT FROM old_slot.subject_id
      OR request.faculty_id IS DISTINCT FROM old_slot.faculty_id) AND EXISTS (
        SELECT FROM public.enrolment_timetable_slots e WHERE e.timetable_slot_id=old_slot.id
      ) THEN
    RAISE EXCEPTION 'This class is linked to an enrolment. Review that allocation first.' USING ERRCODE='23503';
  END IF;
  IF deleting THEN
    DELETE FROM public.timetable_slots WHERE id=old_slot.id RETURNING * INTO result;
  ELSE
    PERFORM FROM public.subjects c JOIN public.sections s ON s.id=request.section_id
      WHERE c.id=request.subject_id AND c.institution_id=s.institution_id AND c.semester=s.semester
        AND (c.program_id=s.program_id OR c.program_id IS NULL) FOR SHARE OF c;
    IF NOT FOUND OR NOT public.current_user_can_manage_subject(request.subject_id,request.section_id)
        OR (role_name='FACULTY' AND request.faculty_id IS DISTINCT FROM actor) THEN
      RAISE EXCEPTION 'Subject unavailable' USING ERRCODE='42501';
    END IF;
    IF request.faculty_id IS NOT NULL THEN
      PERFORM FROM public.faculty_subjects f JOIN public.users u ON u.id=f.faculty_id
        WHERE f.faculty_id=request.faculty_id AND f.subject_id=request.subject_id
          AND f.institution_id=request.institution_id AND (f.section_id=request.section_id OR f.section_id IS NULL)
          AND (f.semester IS NULL OR f.semester=request.semester) AND u.is_active
          AND u.role IN ('HOD','PROGRAM_HEAD','FACULTY') AND u.institution_id=request.institution_id
          AND u.organization_id=request.organization_id FOR SHARE OF u,f;
      IF NOT FOUND THEN RAISE EXCEPTION 'Faculty assignment unavailable' USING ERRCODE='42501'; END IF;
    END IF;
    SELECT period_timings INTO timings FROM public.institution_timetable_settings
      WHERE institution_id=request.institution_id FOR SHARE;
    IF weekday IS NULL OR class_date>last_day OR request.period IS NULL OR request.period<1
       OR (CASE WHEN jsonb_array_length(timings)>0
            THEN NOT EXISTS (SELECT FROM jsonb_array_elements(timings) t WHERE t->>'id'='P'||request.period)
            ELSE request.period>5 END) THEN
      RAISE EXCEPTION 'Choose a scheduled day and period' USING ERRCODE='22023';
    END IF;
    request.delivery_mode=coalesce(request.delivery_mode,'ON_CAMPUS');
    request.room=CASE WHEN request.delivery_mode='ONLINE' THEN NULL ELSE nullif(btrim(request.room),'') END;
    request.notes=nullif(btrim(request.notes),'');
    request.meeting_link=CASE WHEN request.delivery_mode='ON_CAMPUS' THEN NULL ELSE nullif(btrim(request.meeting_link),'') END;
    IF request.delivery_mode NOT IN ('ONLINE','HYBRID','ON_CAMPUS') OR length(request.notes)>2000
       OR length(request.room)>120 OR length(request.meeting_link)>2048
       OR (request.meeting_link IS NOT NULL AND request.meeting_link !~ '^https://[^[:space:]/]+(/[^[:space:]]*)?$') THEN
      RAISE EXCEPTION 'Check the class details and use a secure meeting link' USING ERRCODE='22023';
    END IF;
    PERFORM skillarc_private.assert_available(request,series,class_date);
    IF old_slot.id IS NULL THEN
      INSERT INTO public.timetable_slots(institution_id,organization_id,section_id,subject_id,semester,
        faculty_id,day,period,week_id,room,delivery_mode,meeting_link,notes,updated_at,updated_by)
      VALUES(request.institution_id,request.organization_id,request.section_id,request.subject_id,request.semester,
        request.faculty_id,request.day,request.period,request.week_id,request.room,request.delivery_mode,
        request.meeting_link,request.notes,clock_timestamp(),actor) RETURNING * INTO result;
    ELSE
      UPDATE public.timetable_slots SET subject_id=request.subject_id,faculty_id=request.faculty_id,
        organization_id=request.organization_id,room=request.room,delivery_mode=request.delivery_mode,
        meeting_link=request.meeting_link,notes=request.notes,updated_at=clock_timestamp(),updated_by=actor
      WHERE id=old_slot.id RETURNING * INTO result;
    END IF;
  END IF;
  -- In-app only. No user-supplied audience, no outbound messages or private links.
  INSERT INTO public.notifications(user_id,title,message,link)
    SELECT s.id,CASE WHEN deleting THEN 'Class cancelled' ELSE 'Timetable updated' END,
      result.day||' P'||result.period||coalesce(' on '||class_date,'')||'. Please check your timetable.',
      '/dashboard/student/timetable'
    FROM public.students s JOIN public.users u ON u.id=s.id AND u.is_active AND u.role='STUDENT'
    WHERE notify_class AND s.section_id=result.section_id AND s.institution_id=result.institution_id
      AND s.withdrawn_on IS NULL AND u.institution_id=s.institution_id AND u.organization_id=result.organization_id;
  RETURN to_jsonb(result);
END $$;
REVOKE ALL ON FUNCTION skillarc_private.write_timetable_slot(jsonb,boolean) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.change_timetable_slot(p_change jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT skillarc_private.write_timetable_slot(p_change,true) $$;

-- Validate the complete set of destination revisions before any destructive
-- step. The copy is a single transaction, including the conflict checks.
CREATE FUNCTION skillarc_private.edit_week(
  p_source uuid, p_target uuid, p_expected jsonb, p_remove boolean, p_updated timestamptz
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  destination public.timetable_weeks;
  course public.timetable_slots;
  copied integer := 0;
  campus uuid;
BEGIN
  SELECT institution_id INTO campus FROM public.timetable_weeks WHERE id=p_target;
  IF NOT FOUND THEN RAISE EXCEPTION 'Week unavailable' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('schedule:'||campus,0));
  SELECT w.* INTO destination FROM public.timetable_weeks w
    JOIN public.institutions i ON i.id=w.institution_id
    JOIN public.organizations o ON o.id=i.organization_id
    WHERE w.id=p_target AND w.institution_id=campus AND 'multi_week_timetable'=ANY(o.features)
      AND public.can_build_timetable(w.section_id) FOR UPDATE OF w;
  IF NOT FOUND OR (p_source IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.timetable_weeks w WHERE w.id=p_source AND w.id<>p_target
      AND w.section_id=destination.section_id AND w.institution_id=campus AND w.semester=destination.semester
  )) THEN RAISE EXCEPTION 'Week unavailable' USING ERRCODE='42501'; END IF;
  IF (p_remove AND destination.updated_at IS DISTINCT FROM p_updated)
     OR jsonb_typeof(p_expected) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_expected)<>(SELECT count(*) FROM public.timetable_slots t WHERE t.week_id=p_target)
     OR EXISTS (SELECT FROM public.timetable_slots t WHERE t.week_id=p_target AND (
       t.section_id IS DISTINCT FROM destination.section_id OR t.institution_id IS DISTINCT FROM campus
       OR t.semester IS DISTINCT FROM destination.semester OR NOT EXISTS (
         SELECT FROM jsonb_to_recordset(p_expected) e(id uuid,updated_at timestamptz)
         WHERE t.id=e.id AND t.updated_at IS NOT DISTINCT FROM e.updated_at
       ))) THEN
    RAISE EXCEPTION 'Week changed. Reload the timetable before editing.' USING ERRCODE='40001';
  END IF;
  FOR course IN SELECT * FROM public.timetable_slots t WHERE t.week_id=p_target LOOP
    PERFORM skillarc_private.write_timetable_slot(to_jsonb(course)||'{"remove":true}',false);
  END LOOP;
  IF p_remove THEN
    DELETE FROM public.timetable_weeks WHERE id=p_target;
    -- Removing the last dated week will make the static template active.
    IF NOT EXISTS (SELECT FROM public.timetable_weeks w WHERE w.section_id=destination.section_id
        AND w.semester=destination.semester) THEN
      FOR course IN SELECT * FROM public.timetable_slots t WHERE t.section_id=destination.section_id
          AND t.semester=destination.semester AND t.week_id IS NULL LOOP
        PERFORM skillarc_private.assert_available(course,true,NULL);
      END LOOP;
    END IF;
  ELSE
    FOR course IN SELECT * FROM public.timetable_slots t WHERE t.institution_id=campus
        AND t.section_id=destination.section_id AND t.semester=destination.semester
        AND t.week_id IS NOT DISTINCT FROM p_source ORDER BY t.day,t.period LOOP
      PERFORM skillarc_private.write_timetable_slot(
        (to_jsonb(course)-'id'-'updated_at')||jsonb_build_object('week_id',p_target),false);
      copied=copied+1;
    END LOOP;
    IF copied=0 THEN RAISE EXCEPTION 'The source schedule is empty' USING ERRCODE='22023'; END IF;
  END IF;
  INSERT INTO public.notifications(user_id,title,message,link)
    SELECT s.id,'Timetable updated','Check your timetable for changes to week '||destination.week_number||'.',
      '/dashboard/student/timetable'
    FROM public.students s JOIN public.users u ON u.id=s.id AND u.is_active AND u.role='STUDENT'
    WHERE s.section_id=destination.section_id AND s.institution_id=campus
      AND s.withdrawn_on IS NULL AND u.institution_id=campus;
  RETURN copied;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.edit_week(uuid,uuid,jsonb,boolean,timestamptz) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.copy_timetable_week(p_source uuid, p_target uuid, p_expected jsonb) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT skillarc_private.edit_week(p_source,p_target,p_expected,false,NULL) $$;
CREATE FUNCTION public.remove_timetable_week(p_target uuid, p_expected jsonb, p_updated timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT skillarc_private.edit_week(NULL,p_target,p_expected,true,p_updated) $$;

REVOKE ALL ON FUNCTION public.can_build_timetable(uuid),public.change_timetable_slot(jsonb),
  public.copy_timetable_week(uuid,uuid,jsonb),public.remove_timetable_week(uuid,jsonb,timestamptz)
  FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_build_timetable(uuid),public.change_timetable_slot(jsonb),
  public.copy_timetable_week(uuid,uuid,jsonb),public.remove_timetable_week(uuid,jsonb,timestamptz)
  TO authenticated;

-- Retain the identity, section and year of assignments that remain selected.
-- Validate the entire requested set before changing any teaching rights.
CREATE FUNCTION public.set_campus_teaching(p_faculty uuid,p_subjects uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  campus uuid;
BEGIN
  SELECT a.institution_id INTO campus FROM public.users a
    JOIN public.institutions i ON i.id=a.institution_id AND i.organization_id=a.organization_id
    WHERE a.id=auth.uid() AND a.is_active AND a.role='INSTITUTION_ADMIN' FOR SHARE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'Access denied' USING ERRCODE='42501'; END IF;
  PERFORM FROM public.users u JOIN public.institutions i ON i.id=u.institution_id AND i.organization_id=u.organization_id
    WHERE u.id=p_faculty AND u.institution_id=campus AND u.is_active
      AND u.role IN ('FACULTY','HOD','PROGRAM_HEAD') FOR UPDATE OF u;
  IF NOT FOUND OR p_subjects IS NULL THEN
    RAISE EXCEPTION 'Choose an active campus instructor' USING ERRCODE='22023';
  END IF;
  PERFORM FROM public.subjects s WHERE s.id=ANY(p_subjects) AND s.institution_id=campus FOR SHARE;
  IF EXISTS (SELECT FROM unnest(p_subjects) x WHERE NOT EXISTS (
    SELECT FROM public.subjects s WHERE s.id=x AND s.institution_id=campus
  )) THEN RAISE EXCEPTION 'Check the selected subjects' USING ERRCODE='22023'; END IF;
  DELETE FROM public.faculty_subjects f WHERE f.faculty_id=p_faculty AND f.institution_id=campus
    AND NOT(f.subject_id=ANY(p_subjects));
  INSERT INTO public.faculty_subjects(institution_id,faculty_id,subject_id)
    SELECT DISTINCT campus,p_faculty,x FROM unnest(p_subjects) x
    WHERE NOT EXISTS (SELECT FROM public.faculty_subjects f
      WHERE f.faculty_id=p_faculty AND f.subject_id=x AND f.institution_id=campus);
END $$;
REVOKE ALL ON FUNCTION public.set_campus_teaching(uuid,uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.set_campus_teaching(uuid,uuid[]) TO authenticated;

-- A period cannot disappear underneath published classes. Validate at the
-- same campus lock as booking writes, including direct authenticated calls.
CREATE FUNCTION skillarc_private.validate_class_periods() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  index_no int := 0;
  period jsonb;
  earliest time;
  minutes text[];
  starts time;
  ends time;
BEGIN
  IF auth.uid() IS NULL THEN RETURN coalesce(NEW,OLD); END IF;
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'Edit timetable settings instead' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND OLD.institution_id<>NEW.institution_id THEN
    RAISE EXCEPTION 'Campus is fixed' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (SELECT FROM public.users u JOIN public.institutions i ON i.id=NEW.institution_id
    WHERE u.id=auth.uid() AND u.is_active AND (u.role='SUPER_ADMIN' OR
      (u.organization_id=i.organization_id AND (u.role='ORG_ADMIN' OR
        (u.role='INSTITUTION_ADMIN' AND u.institution_id=i.id))))) THEN
    RAISE EXCEPTION 'Campus unavailable' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('schedule:'||NEW.institution_id,0));
  IF NEW.period_duration_minutes NOT BETWEEN 1 AND 1439 OR NEW.number_of_periods NOT BETWEEN 1 AND 1439
      OR NEW.end_time<=NEW.start_time OR jsonb_typeof(NEW.period_timings)<>'array'
      OR jsonb_array_length(NEW.period_timings)<>NEW.number_of_periods THEN
    RAISE EXCEPTION 'Check period count and campus times' USING ERRCODE='22023';
  END IF;
  earliest=NEW.start_time;
  FOR period IN SELECT * FROM jsonb_array_elements(NEW.period_timings) LOOP
    index_no=index_no+1;
    minutes=regexp_match(period->>'time','^((?:[01]?[0-9]|2[0-3]):[0-5][0-9])[[:space:]]*[-–][[:space:]]*((?:[01]?[0-9]|2[0-3]):[0-5][0-9])$');
    IF period->>'id' IS DISTINCT FROM 'P'||index_no OR minutes IS NULL OR coalesce(btrim(period->>'label'),'')='' THEN
      RAISE EXCEPTION 'Check period names, numbering and times' USING ERRCODE='22023';
    END IF;
    starts=minutes[1]::time;
    ends=minutes[2]::time;
    IF starts<earliest OR starts>=ends OR ends>NEW.end_time THEN
      RAISE EXCEPTION 'Check the period boundaries' USING ERRCODE='22023';
    END IF;
    earliest=ends;
  END LOOP;
  IF EXISTS (SELECT FROM public.timetable_slots s WHERE s.institution_id=NEW.institution_id
      AND s.period>NEW.number_of_periods) THEN
    RAISE EXCEPTION 'A scheduled class still needs this period' USING ERRCODE='23503';
  END IF;
  NEW.updated_at=clock_timestamp();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.validate_class_periods() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER validate_class_periods BEFORE INSERT OR UPDATE OR DELETE ON public.institution_timetable_settings
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.validate_class_periods();
