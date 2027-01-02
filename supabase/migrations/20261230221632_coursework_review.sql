-- A head can have independent teaching duties. Existing oversight and
-- campus restrictions still apply. Own authorship requires a live assignment
-- to every selected section, never just a department or program title.
CREATE POLICY own_assigned_coursework_insert ON public.assignments
  FOR INSERT TO authenticated WITH CHECK (
    faculty_id=auth.uid() AND public.current_user_role() IN ('HOD','PROGRAM_HEAD')
    AND skillarc_private.teaches_sections(subject_id,section_ids)
  );
CREATE POLICY own_assigned_coursework_update ON public.assignments
  FOR UPDATE TO authenticated USING (
    faculty_id=auth.uid() AND public.current_user_role() IN ('HOD','PROGRAM_HEAD')
    AND skillarc_private.teaches_sections(subject_id,section_ids)
  ) WITH CHECK (
    faculty_id=auth.uid() AND public.current_user_role() IN ('HOD','PROGRAM_HEAD')
    AND skillarc_private.teaches_sections(subject_id,section_ids)
  );

-- A previous verification has no reliable revision or comparison set.
-- Preserve those records. Never treat an unversioned score as current.
ALTER TABLE public.submission_verifications
  ADD COLUMN revision integer,
  ADD COLUMN checked_by uuid,
  ADD COLUMN compared integer,
  ADD COLUMN comparison_key text;
CREATE UNIQUE INDEX comparison_run_idx ON public.submission_verifications(
  submission_id,revision,comparison_key
);
REVOKE ALL ON public.submission_verifications FROM PUBLIC,anon,authenticated;

-- Resolve the class from the current student's placement, not a form field.
-- Return only the sources required for the server to compare eligible peers.
-- No directory, feedback, answers or result columns enter the membership key.
CREATE FUNCTION skillarc_private.comparison_group(p_actor uuid,p_submission uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  WITH target AS (
    SELECT s.id,s.revision,s.assignment_id,a.subject_id,st.section_id,
      coalesce('ai_evaluation'=ANY(o.features),false) AS ai
    FROM public.submissions s
    JOIN public.assignments a ON a.id=s.assignment_id
    JOIN public.students st ON st.id=s.student_id
    JOIN public.institutions i ON i.id=st.institution_id
    JOIN public.organizations o ON o.id=i.organization_id
    WHERE s.id=p_submission AND 'plagiarism'=ANY(o.features)
      AND a.type IN ('Assignment','Coding Assignment')
      AND (coalesce(cardinality(a.section_ids),0)=0 OR st.section_id=ANY(a.section_ids))
      AND skillarc_private.course_member(st.id,a.subject_id,ARRAY[st.section_id])
      AND skillarc_private.stream_access(p_actor,a.subject_id,ARRAY[st.section_id],true)
  ), sources AS (
    SELECT t.id,t.revision,t.ai,jsonb_agg(jsonb_build_object(
      'id',s.id,'revision',s.revision,'path',obj.name,'object',obj.id,'modified',obj.updated_at
    ) ORDER BY s.id) AS members
    FROM target t
    JOIN public.submissions s ON s.assignment_id=t.assignment_id
    JOIN public.students st ON st.id=s.student_id AND st.section_id=t.section_id
    LEFT JOIN public.course_file_checks v ON v.owner_id=st.id AND s.file_url='storage://assignments/'||v.path
      AND split_part(v.path,'/',1)=st.id::text
    LEFT JOIN storage.objects obj ON obj.bucket_id='assignments' AND obj.name=v.path
      AND obj.owner_id=st.id::text
      AND CASE WHEN (obj.metadata->>'size') ~ '^[0-9]{1,9}$'
               THEN (obj.metadata->>'size')::integer BETWEEN 1 AND 5242880 ELSE false END
    WHERE skillarc_private.course_member(st.id,t.subject_id,ARRAY[t.section_id])
    GROUP BY t.id,t.revision,t.ai
  )
  SELECT jsonb_build_object(
    'revision',revision,'members',members,'ai',ai,
    'key',encode(pg_catalog.sha256(convert_to(members::text,'UTF8')),'hex')
  ) FROM sources
$$;
REVOKE ALL ON FUNCTION skillarc_private.comparison_group(uuid,uuid) FROM PUBLIC,anon,authenticated;

-- Both preparation and saving run under the server's verified actor.
-- Recheck enrolment, membership, file versions, permissions and response
-- revisions after processing. Equal retries preserve the first evidence.
CREATE FUNCTION public.course_comparison(p_actor uuid,p_submission uuid,p_revision integer,
  p_key text DEFAULT NULL,p_rate integer DEFAULT NULL,p_compared integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  snapshot jsonb;
  result jsonb;
BEGIN
  snapshot:=skillarc_private.comparison_group(p_actor,p_submission);
  IF snapshot IS NULL THEN RAISE EXCEPTION 'Review unavailable' USING ERRCODE='42501'; END IF;
  IF p_revision IS DISTINCT FROM (snapshot->>'revision')::integer THEN
    RAISE EXCEPTION 'Response changed' USING ERRCODE='40001';
  END IF;
  IF p_key IS NULL AND p_rate IS NULL AND p_compared IS NULL THEN RETURN snapshot; END IF;
  IF p_key IS DISTINCT FROM snapshot->>'key' THEN
    RAISE EXCEPTION 'Responses changed' USING ERRCODE='40001';
  END IF;
  IF p_rate IS NULL OR p_rate NOT BETWEEN 0 AND 100 OR p_compared IS NULL
     OR p_compared<1 OR p_compared>=jsonb_array_length(snapshot->'members') THEN
    RAISE EXCEPTION 'Invalid comparison' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.submission_verifications
      (submission_id,revision,comparison_key,compared,checked_by,plagiarism_rate,ai_probability,status)
    VALUES (p_submission,p_revision,p_key,p_compared,p_actor,p_rate,NULL,'COMPARED')
    ON CONFLICT (submission_id,revision,comparison_key) DO NOTHING;
  SELECT jsonb_build_object('rate',v.plagiarism_rate,'compared',v.compared)
    INTO result FROM public.submission_verifications v
    WHERE v.submission_id=p_submission AND v.revision=p_revision AND v.comparison_key=p_key;
  RETURN result;
END
$$;
REVOKE ALL ON FUNCTION public.course_comparison(uuid,uuid,integer,text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.course_comparison(uuid,uuid,integer,text,integer,integer) TO service_role;

-- A reviewer sees no peer identifiers, names or AI predictions. Old results
-- remain on file but disappear from the review if any source changes.
CREATE FUNCTION public.my_course_comparisons(p_submissions uuid[])
RETURNS TABLE (submission_id uuid,revision integer,plagiarism_rate numeric,compared integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  WITH active AS MATERIALIZED (
    SELECT DISTINCT v.submission_id FROM public.submission_verifications v
      JOIN public.submissions s ON s.id=v.submission_id AND s.revision=v.revision
      WHERE v.submission_id=ANY(p_submissions) AND v.status='COMPARED'
  ), current_set AS MATERIALIZED (
    SELECT a.submission_id,skillarc_private.comparison_group(auth.uid(),a.submission_id) AS snapshot
    FROM active a
  )
  SELECT v.submission_id,v.revision,v.plagiarism_rate,v.compared FROM current_set c
  JOIN public.submission_verifications v ON v.submission_id=c.submission_id
    AND v.revision=(c.snapshot->>'revision')::integer AND v.comparison_key=c.snapshot->>'key'
    AND v.status='COMPARED'
$$;
REVOKE ALL ON FUNCTION public.my_course_comparisons(uuid[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.my_course_comparisons(uuid[]) TO authenticated;

-- Teaching heads use exactly the same private folder convention as other
-- instructors. A title without an active class is insufficient. Actual
-- attachment and download still require access to that particular course.
CREATE FUNCTION public.has_assigned_teaching_class()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.faculty_subjects f
    JOIN public.subjects sub ON sub.id=f.subject_id
    JOIN public.sections s ON s.institution_id=sub.institution_id AND s.semester=sub.semester
      AND (f.section_id=s.id OR (f.section_id IS NULL AND sub.program_id=s.program_id))
    WHERE f.faculty_id=auth.uid() AND skillarc_private.teaches_sections(sub.id,ARRAY[s.id])
  )
$$;
REVOKE ALL ON FUNCTION public.has_assigned_teaching_class() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.has_assigned_teaching_class() TO authenticated;
CREATE POLICY assigned_head_upload_own_course_file ON storage.objects
  FOR INSERT TO authenticated WITH CHECK (
    bucket_id='assignments'
    AND public.current_user_role() IN ('HOD','PROGRAM_HEAD')
    AND (storage.foldername(name))=ARRAY['faculty-' || auth.uid()::text]
    AND public.has_assigned_teaching_class()
  );
