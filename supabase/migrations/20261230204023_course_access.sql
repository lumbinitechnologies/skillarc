-- Each stream post and course resource belongs to the listed teaching groups.
-- Keep historical assignments with no section list readable by their existing
-- audience. Do not infer a publication audience for an untargeted new post.
CREATE FUNCTION skillarc_private.course_member(
  p_student uuid, p_subject uuid, p_sections uuid[]
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.students st
    JOIN public.users u ON u.id=st.id AND u.is_active AND u.role='STUDENT'
      AND u.institution_id=st.institution_id
    JOIN public.institutions i ON i.id=st.institution_id
    JOIN public.subjects sub ON sub.id=p_subject AND sub.institution_id=i.id
    JOIN public.sections s ON s.institution_id=i.id AND (sub.program_id IS NULL OR sub.program_id=s.program_id)
    WHERE st.id=p_student AND st.withdrawn_on IS NULL
      AND (coalesce(cardinality(p_sections),0)=0 OR s.id=ANY(p_sections))
      AND skillarc_private.in_class_on(p_student,s.id,p_subject,
        (now() AT TIME ZONE coalesce(i.academic_time_zone,'UTC'))::date)
      AND (EXISTS (SELECT FROM public.enrolments e WHERE e.student_id=st.id)
        OR EXISTS (SELECT FROM public.faculty_subjects f WHERE f.subject_id=sub.id
          AND f.institution_id=i.id AND f.section_id=s.id)
        OR EXISTS (SELECT FROM public.timetable_slots t WHERE t.subject_id=sub.id
          AND t.institution_id=i.id AND t.section_id=s.id)
        OR EXISTS (SELECT FROM public.assignments a WHERE a.subject_id=sub.id AND s.id=ANY(a.section_ids)))
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.course_member(uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.current_user_can_access_student_subject(
  p_student_id uuid, p_subject_id uuid, p_section_ids uuid[]
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users actor JOIN public.students s ON s.id=p_student_id
      AND actor.institution_id=s.institution_id
    WHERE actor.id=auth.uid() AND actor.is_active AND (
      (actor.role='STUDENT' AND actor.id=p_student_id)
      OR (actor.role='PARENT' AND public.user_is_linked_student(p_student_id)))
      AND skillarc_private.course_member(s.id,p_subject_id,p_section_ids)
  )
$$;

-- A subject may be shared with another instructor. Each target must belong
-- to the same course and to the instructor making the change.
CREATE FUNCTION skillarc_private.teaches_sections(p_subject uuid,p_sections uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT coalesce(cardinality(p_sections),0)>0 AND NOT EXISTS (
    SELECT FROM unnest(p_sections) destination(id)
    WHERE NOT EXISTS (
      SELECT FROM public.users u
      JOIN public.subjects sub ON sub.id=p_subject AND sub.institution_id=u.institution_id
      JOIN public.sections s ON s.id=destination.id AND s.institution_id=sub.institution_id
        AND (sub.program_id IS NULL OR s.program_id=sub.program_id) AND s.semester=sub.semester
      JOIN public.faculty_subjects f ON f.faculty_id=u.id AND f.subject_id=sub.id
        AND f.institution_id=s.institution_id AND (f.section_id=s.id OR f.section_id IS NULL)
      WHERE u.id=auth.uid() AND u.is_active AND u.role IN ('FACULTY','PROGRAM_HEAD','HOD')
        AND (u.role<>'HOD' OR skillarc_private.hod_program(s.program_id,s.institution_id))
    )
  )
$$;
CREATE FUNCTION skillarc_private.course_oversight(p_subject uuid,p_sections uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users u JOIN public.subjects sub ON sub.id=p_subject
    JOIN public.institutions i ON i.id=sub.institution_id
    WHERE u.id=auth.uid() AND u.is_active AND (
      u.role='SUPER_ADMIN' OR (u.role='ORG_ADMIN' AND u.organization_id=i.organization_id)
      OR (u.institution_id=i.id AND (
        u.role IN ('INSTITUTION_ADMIN','TEACHER')
        OR (u.role='HOD' AND skillarc_private.hod_program(sub.program_id,i.id))
        OR (u.role='PROGRAM_HEAD' AND skillarc_private.head_program(sub.program_id))
      ))
    )
  ) OR skillarc_private.teaches_sections(p_subject,p_sections)
$$;
REVOKE ALL ON FUNCTION skillarc_private.teaches_sections(uuid,uuid[]),
  skillarc_private.course_oversight(uuid,uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.teaches_sections(uuid,uuid[]),
  skillarc_private.course_oversight(uuid,uuid[]) TO authenticated;

-- Do not let the broader subject directory grant access to another section's
-- resources, submissions or answer keys. Existing write policies still apply.
CREATE POLICY course_assignment_scope ON public.assignments AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() IN ('PARENT','STUDENT')
    OR skillarc_private.course_oversight(subject_id,section_ids))
  WITH CHECK (skillarc_private.course_oversight(subject_id,section_ids));
CREATE POLICY course_submission_scope ON public.submissions AS RESTRICTIVE TO authenticated
  USING (public.current_user_role() IN ('PARENT','STUDENT')
    OR EXISTS (SELECT FROM public.assignments a WHERE a.id=assignment_id
      AND skillarc_private.course_oversight(a.subject_id,a.section_ids)));

-- The browser has never had direct table grants for posts or replies.
-- Server actions supply the verified actor, never a user ID from a form.
REVOKE ALL ON public.subject_announcements, public.announcement_replies FROM anon,authenticated;
CREATE FUNCTION skillarc_private.stream_access(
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
        OR (u.role='HOD' AND p.department_id=u.department_id)
        OR (u.role='PROGRAM_HEAD' AND EXISTS (
          SELECT FROM public.program_head_assignments ph WHERE ph.program_id=p.id
            AND ph.institution_id=p.institution_id AND ph.head_id=u.id))
      ))
      OR (u.role IN ('FACULTY','HOD','PROGRAM_HEAD')
        AND (u.role<>'HOD' OR p.department_id=u.department_id)
        AND NOT EXISTS (
          SELECT FROM unnest(p_sections) dest(id)
          WHERE NOT EXISTS (
            SELECT FROM public.sections s JOIN public.faculty_subjects f
              ON f.faculty_id=u.id AND f.subject_id=sub.id AND f.institution_id=s.institution_id
              AND (f.section_id=s.id OR (f.section_id IS NULL AND EXISTS (
                SELECT FROM public.timetable_slots t WHERE t.section_id=s.id AND t.subject_id=f.subject_id
                  AND t.faculty_id=f.faculty_id AND t.institution_id=f.institution_id
              )))
            WHERE s.id=dest.id AND s.institution_id=p.institution_id
              AND s.program_id=p.id AND s.semester=sub.semester
          )
        )
      )
    )
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.stream_access(uuid,uuid,uuid[],boolean) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.course_stream(
  p_actor uuid,p_subject uuid,p_operation text,p_id uuid DEFAULT NULL,
  p_sections uuid[] DEFAULT NULL,p_title text DEFAULT NULL,p_body text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  selected_id uuid;
  result jsonb;
BEGIN
  IF p_operation='post' THEN
    INSERT INTO public.subject_announcements(subject_id,faculty_id,title,description,section_ids)
    SELECT p_subject,p_actor,btrim(p_title),btrim(p_body),p_sections
    WHERE skillarc_private.stream_access(p_actor,p_subject,p_sections,true)
      AND length(btrim(p_title)) BETWEEN 1 AND 240 AND length(btrim(p_body)) BETWEEN 1 AND 10000
    RETURNING id INTO selected_id;
    IF selected_id IS NULL THEN RETURN NULL; END IF;
  ELSIF p_operation='remove' THEN
    -- The foreign key cascades replies only on a successful authorized delete.
    DELETE FROM public.subject_announcements a
    WHERE a.id=p_id AND a.faculty_id=p_actor AND a.subject_id=p_subject
      AND skillarc_private.stream_access(p_actor,p_subject,a.section_ids,true)
    RETURNING a.id INTO selected_id;
    RETURN to_jsonb(selected_id);
  ELSIF p_operation='reply' THEN
    INSERT INTO public.announcement_replies(post_id,author_id,author_role,message)
    SELECT a.id,p_actor,'STUDENT',btrim(p_body)
    FROM public.subject_announcements a
    WHERE a.id=p_id AND a.subject_id=p_subject AND cardinality(a.section_ids)>0
      AND length(btrim(p_body)) BETWEEN 1 AND 4000
      AND skillarc_private.course_member(p_actor,p_subject,a.section_ids)
    RETURNING id INTO selected_id;
    SELECT jsonb_build_object('id',r.id,'message',r.message,'created_at',r.created_at,
      'author_id',r.author_id,'users',jsonb_build_object('name',u.name))
      INTO result FROM public.announcement_replies r JOIN public.users u ON u.id=r.author_id
      WHERE r.id=selected_id;
    RETURN result;
  ELSIF p_operation IS DISTINCT FROM 'read' THEN
    RETURN NULL;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',a.id,'title',a.title,'description',a.description,'created_at',a.created_at,
    'faculty_id',u.id,'faculty',jsonb_build_object('name',u.name),
    'replies',coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',r.id,'message',r.message,'created_at',r.created_at,
        'author_id',r.author_id,'users',jsonb_build_object('name',au.name)) ORDER BY r.created_at,r.id)
      FROM public.announcement_replies r JOIN public.users au ON au.id=r.author_id WHERE r.post_id=a.id
    ),'[]'::jsonb)
  ) ORDER BY a.created_at DESC,a.id),'[]'::jsonb) INTO result
  FROM public.subject_announcements a JOIN public.users u ON u.id=a.faculty_id
  WHERE a.subject_id=p_subject AND (selected_id IS NULL OR a.id=selected_id)
    AND skillarc_private.stream_access(p_actor,p_subject,a.section_ids,false);
  RETURN result;
END
$$;
REVOKE ALL ON FUNCTION public.course_stream(uuid,uuid,text,uuid,uuid[],text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.course_stream(uuid,uuid,text,uuid,uuid[],text,text) TO service_role;

CREATE FUNCTION public.course_notification_recipients(p_subject uuid,p_sections uuid[])
RETURNS TABLE(id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT st.id FROM public.students st
  JOIN public.subjects sub ON sub.id=p_subject AND sub.institution_id=st.institution_id
  WHERE cardinality(p_sections)>0 AND skillarc_private.course_member(st.id,p_subject,p_sections)
$$;
REVOKE ALL ON FUNCTION public.course_notification_recipients(uuid,uuid[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.course_notification_recipients(uuid,uuid[]) TO service_role;

-- Keep object downloads bound to a session identity. Only the server can issue
-- or atomically consume a ticket. Access is checked again at redemption.
CREATE TABLE public.private_file_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  bucket text NOT NULL CHECK (bucket IN ('assignments','resumes')),
  path text NOT NULL CHECK (length(path) BETWEEN 1 AND 1024),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '2 minutes')
);
CREATE INDEX private_file_tickets_expiry ON public.private_file_tickets(expires_at);
CREATE INDEX private_file_tickets_user ON public.private_file_tickets(user_id);
ALTER TABLE public.private_file_tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.private_file_tickets FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.private_file_tickets TO service_role;

-- A private object must pass server-side format and ownership checks before
-- it can be attached. Existing records need no rewriting to edit other fields.
CREATE TABLE public.course_file_checks (
  path text PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  verified_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX course_file_checks_owner ON public.course_file_checks(owner_id);
ALTER TABLE public.course_file_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.course_file_checks FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.course_file_checks TO service_role;

CREATE FUNCTION skillarc_private.verify_course_attachment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid := auth.uid();
  incoming text[];
  existing text[] := '{}';
  prefix text;
  item text;
BEGIN
  IF actor IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='assignments' THEN
    prefix := 'faculty-' || actor::text;
    incoming := NEW.files;
    IF TG_OP='UPDATE' THEN
      existing := coalesce(OLD.files,'{}');
      IF (NEW.subject_id,NEW.faculty_id,NEW.id) IS DISTINCT FROM (OLD.subject_id,OLD.faculty_id,OLD.id)
        THEN RAISE EXCEPTION 'Course owner cannot be replaced' USING ERRCODE='42501'; END IF;
    END IF;
  ELSE
    prefix := actor::text;
    incoming := ARRAY[NEW.file_url];
    IF NEW.file_url IS NULL OR (TG_OP='UPDATE' AND NEW.file_url IS NOT DISTINCT FROM OLD.file_url)
      THEN RETURN NEW; END IF;
  END IF;
  FOREACH item IN ARRAY coalesce(incoming,'{}') LOOP
    IF item IS NOT NULL AND item=ANY(existing) THEN CONTINUE; END IF;
    IF item IS NULL OR NOT EXISTS (
      SELECT FROM public.course_file_checks v
      JOIN storage.objects o ON o.bucket_id='assignments' AND o.name=v.path
      WHERE v.path=substr(item,length('storage://assignments/')+1)
        AND item='storage://assignments/' || v.path AND v.owner_id=actor
        AND split_part(v.path,'/',1)=prefix AND o.owner_id=actor::text
    ) THEN RAISE EXCEPTION 'Attach a verified file from your own account' USING ERRCODE='42501'; END IF;
  END LOOP;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.verify_course_attachment() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER validate_course_attachment BEFORE INSERT OR UPDATE ON public.assignments
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.verify_course_attachment();
CREATE TRIGGER validate_submission_attachment BEFORE INSERT OR UPDATE OF file_url ON public.submissions
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.verify_course_attachment();
