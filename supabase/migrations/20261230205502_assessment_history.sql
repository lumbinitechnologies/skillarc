-- One current response, immutable submitted versions and an explicit faculty
-- publication record. Existing learner-facing fields are never used for drafts.
ALTER TABLE public.submissions ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision>0);

-- Earlier released grades may refer to an earlier submission, even after an
-- edit. Do not infer a publication version for pre-existing historical rows.
ALTER TABLE public.submissions ADD COLUMN published_revision integer
  CHECK (published_revision BETWEEN 1 AND revision);

CREATE TABLE skillarc_private.work_versions (
  submission_id uuid NOT NULL,
  revision integer NOT NULL,
  student_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  code_content text,
  language text,
  quiz_answers jsonb,
  file_url text,
  submitted_at timestamp without time zone NOT NULL,
  PRIMARY KEY(submission_id,revision)
);
CREATE TABLE skillarc_private.result_events (
  kind text NOT NULL CHECK (kind IN ('column','submission')),
  target_id uuid NOT NULL,
  student_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence>0),
  work_revision integer NOT NULL,
  action text NOT NULL CHECK (action IN ('draft','publish','unpublish')),
  score numeric NOT NULL,
  maximum numeric NOT NULL CHECK (maximum>0 AND score BETWEEN 0 AND maximum),
  feedback text,
  actor_id uuid,
  automatic boolean NOT NULL DEFAULT false,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT result_author CHECK (
    (automatic AND actor_id IS NULL AND action='draft' AND kind='submission')
    OR (NOT automatic AND actor_id IS NOT NULL)),
  PRIMARY KEY(kind,target_id,student_id,sequence)
);
CREATE INDEX result_events_subject ON skillarc_private.result_events(subject_id,student_id);
ALTER TABLE skillarc_private.work_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE skillarc_private.result_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.work_versions,skillarc_private.result_events FROM PUBLIC,anon,authenticated,service_role;

-- Only a teaching relationship (including a separately assigned instructor
-- who also heads a department or program) can authorize grading.
CREATE FUNCTION skillarc_private.may_assess(p_student uuid,p_subject uuid,p_sections uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users a
    JOIN public.sections s ON s.institution_id=a.institution_id
    WHERE a.id=auth.uid() AND a.role IN ('FACULTY','HOD','PROGRAM_HEAD') AND a.is_active
      AND (coalesce(cardinality(p_sections),0)=0 OR s.id=ANY(p_sections))
      AND skillarc_private.teaches_sections(p_subject,ARRAY[s.id])
      AND skillarc_private.course_member(p_student,p_subject,ARRAY[s.id])
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.may_assess(uuid,uuid,uuid[]) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.check_response() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  a public.assignments%ROWTYPE;
  actor uuid := auth.uid();
  q jsonb;
  answer jsonb;
  position integer := 0;
BEGIN
  -- Existing private fixtures and imports preserve their timestamps.
  IF actor IS NULL THEN RETURN NEW; END IF;
  IF actor IS DISTINCT FROM NEW.student_id THEN
    RAISE EXCEPTION 'Submission unavailable' USING ERRCODE='42501';
  END IF;
  SELECT * INTO a FROM public.assignments WHERE id=NEW.assignment_id FOR SHARE;
  IF NOT FOUND OR NOT public.current_user_can_access_student_subject(actor,a.subject_id,a.section_ids)
      OR a.type IS NULL OR a.type NOT IN ('Assignment','Quiz','Coding Assignment','Coding') THEN
    RAISE EXCEPTION 'Submission unavailable' USING ERRCODE='42501';
  END IF;
  -- Serialize the first insert even when no submission row exists yet.
  PERFORM 1 FROM public.students WHERE id=actor FOR UPDATE;
  IF a.due_at IS NOT NULL AND clock_timestamp()>a.due_at+interval '60 seconds' THEN
    RAISE EXCEPTION 'Submissions are closed' USING ERRCODE='23514';
  END IF;
  IF TG_OP='INSERT' THEN
    IF EXISTS (SELECT FROM public.submissions s WHERE s.student_id=actor AND s.assignment_id=a.id) THEN
      RAISE EXCEPTION 'Response already exists' USING ERRCODE='23505';
    END IF;
    NEW.revision := 1;
    NEW.status := 'pending';
  ELSE
    IF a.type='Quiz' OR NEW.revision<>OLD.revision+1
       OR (NEW.code_content, NEW.language, NEW.file_url, NEW.quiz_answers)
           IS NOT DISTINCT FROM (OLD.code_content, OLD.language, OLD.file_url, OLD.quiz_answers) THEN
      RAISE EXCEPTION 'No new eligible work' USING ERRCODE='23514';
    END IF;
  END IF;
  IF length(NEW.code_content)>100000 OR length(NEW.language)>50 THEN
    RAISE EXCEPTION 'Response too long' USING ERRCODE='23514';
  END IF;
  IF a.type='Quiz' THEN
    IF jsonb_typeof(a.questions) IS DISTINCT FROM 'array' OR jsonb_array_length(a.questions)<1
        OR NEW.code_content IS NOT NULL OR NEW.file_url IS NOT NULL
        OR jsonb_typeof(NEW.quiz_answers) IS DISTINCT FROM 'array'
        OR jsonb_array_length(NEW.quiz_answers)<>jsonb_array_length(a.questions)
        OR a.max_score IS NULL OR a.max_score<=0 THEN
      RAISE EXCEPTION 'Quiz unavailable' USING ERRCODE='23514';
    END IF;
    FOR q IN SELECT value FROM jsonb_array_elements(a.questions) LOOP
      answer := NEW.quiz_answers->position;
      IF jsonb_typeof(q->'options') IS DISTINCT FROM 'array' OR jsonb_array_length(q->'options')<2
          OR jsonb_typeof(q->'answer') IS DISTINCT FROM 'number' OR q->>'answer' !~ '^[0-9]+$'
          OR (q->>'answer')::numeric>=jsonb_array_length(q->'options')
          OR jsonb_typeof(answer) IS DISTINCT FROM 'number' OR answer::text !~ '^(-1|[0-9]+)$'
          OR answer::text::numeric>=jsonb_array_length(q->'options') THEN
        RAISE EXCEPTION 'Check submitted answers' USING ERRCODE='23514';
      END IF;
      position := position+1;
    END LOOP;
  ELSIF NEW.quiz_answers IS NOT NULL
     OR (coalesce(length(btrim(NEW.code_content)),0)=0 AND (NEW.file_url IS NULL OR a.type<>'Assignment'))
     OR (a.type<>'Assignment' AND NEW.file_url IS NOT NULL) THEN
    RAISE EXCEPTION 'Check answer content' USING ERRCODE='23514';
  END IF;
  NEW.submitted_at := clock_timestamp() AT TIME ZONE 'UTC';
  RETURN NEW;
END
$$;
CREATE TRIGGER check_learner_response BEFORE INSERT OR UPDATE OF
  code_content,language,quiz_answers,file_url,submitted_at ON public.submissions
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.check_response();

CREATE FUNCTION skillarc_private.record_response() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  a public.assignments%ROWTYPE;
  correct integer;
  total integer;
BEGIN
  -- Copy the previous response on the first revision of an older submission.
  IF TG_OP='UPDATE' THEN
    INSERT INTO skillarc_private.work_versions VALUES (
      OLD.id,OLD.revision,OLD.student_id,OLD.assignment_id,OLD.code_content,OLD.language,OLD.quiz_answers,
      OLD.file_url,coalesce(OLD.submitted_at,now() AT TIME ZONE 'UTC')
    ) ON CONFLICT DO NOTHING;
  END IF;
  IF NEW.student_id IS NULL OR NEW.assignment_id IS NULL THEN RETURN NEW; END IF;
  INSERT INTO skillarc_private.work_versions VALUES (
    NEW.id,NEW.revision,NEW.student_id,NEW.assignment_id,NEW.code_content,NEW.language,NEW.quiz_answers,
    NEW.file_url,coalesce(NEW.submitted_at,now() AT TIME ZONE 'UTC')
  );
  IF NEW.quiz_answers IS NOT NULL AND auth.uid()=NEW.student_id THEN
    SELECT * INTO a FROM public.assignments WHERE id=NEW.assignment_id AND type='Quiz';
    IF FOUND THEN
      SELECT count(*) FILTER (WHERE k.question->'answer'=NEW.quiz_answers->(k.n::integer-1)),count(*)
      INTO correct,total FROM jsonb_array_elements(a.questions) WITH ORDINALITY AS k(question,n);
      INSERT INTO skillarc_private.result_events(kind,target_id,student_id,subject_id,sequence,
        work_revision,action,score,maximum,feedback,automatic)
      VALUES ('submission',NEW.id,NEW.student_id,a.subject_id,1,NEW.revision,'draft',
        round(correct::numeric*a.max_score/total,1),a.max_score,
        format('Quiz evaluation: %s/%s correct.',correct,total),true);
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER retain_response AFTER INSERT OR UPDATE OF revision ON public.submissions
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.record_response();

-- Resolve only the exact reference to superseded files. Current attachments
-- follow their existing policies. Work history requires the submitting student
-- or a currently assigned instructor, including at ticket redemption.
CREATE INDEX prior_submission_files ON skillarc_private.work_versions(file_url)
  WHERE file_url IS NOT NULL;
CREATE FUNCTION public.submitted_file_versions(p_reference text)
RETURNS TABLE(assignment_id uuid,student_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT DISTINCT v.assignment_id,v.student_id FROM skillarc_private.work_versions v
  JOIN public.submissions s ON s.id=v.submission_id AND s.student_id=v.student_id
    AND v.revision<s.revision AND s.assignment_id=v.assignment_id
  JOIN public.assignments a ON a.id=s.assignment_id
  WHERE v.file_url=p_reference AND ((v.student_id=auth.uid()
    AND public.current_user_can_access_student_subject(s.student_id,a.subject_id,a.section_ids))
    OR skillarc_private.may_assess(s.student_id,a.subject_id,a.section_ids))
$$;
REVOKE ALL ON FUNCTION public.submitted_file_versions(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submitted_file_versions(text) TO authenticated;

-- Preserve direct first submission for existing clients. Edits must supply
-- the revision the learner saw. Never infer a version from the newest row.
REVOKE UPDATE ON public.submissions FROM authenticated;
REVOKE UPDATE (file_url,submitted_at,quiz_answers,code_content,language,status)
  ON public.submissions FROM authenticated;
CREATE FUNCTION public.submit_coursework(p_assignment uuid,p_subject uuid,p_revision integer,
  p_content text DEFAULT NULL,p_language text DEFAULT NULL,p_file text DEFAULT NULL,p_answers jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid := auth.uid();
  saved public.submissions%ROWTYPE;
BEGIN
  IF actor IS NULL OR p_revision IS NULL OR p_revision<0 OR NOT EXISTS (
    SELECT FROM public.assignments a WHERE a.id=p_assignment AND a.subject_id=p_subject
      AND public.current_user_can_access_student_subject(actor,a.subject_id,a.section_ids)
  ) THEN RAISE EXCEPTION 'Submission unavailable' USING ERRCODE='42501'; END IF;

  IF p_revision=0 THEN
    INSERT INTO public.submissions(assignment_id,student_id,code_content,language,file_url,quiz_answers)
      VALUES(p_assignment,actor,p_content,p_language,p_file,p_answers) RETURNING * INTO saved;
  ELSE
    PERFORM 1 FROM public.assignments WHERE id=p_assignment FOR SHARE;
    UPDATE public.submissions SET code_content=p_content,language=p_language,file_url=p_file,
      quiz_answers=p_answers,revision=revision+1,
      status=CASE WHEN grade IS NULL THEN 'resubmitted' ELSE status END
      WHERE student_id=actor AND assignment_id=p_assignment AND revision=p_revision RETURNING * INTO saved;
    IF NOT FOUND THEN RAISE EXCEPTION 'Submission changed' USING ERRCODE='40001'; END IF;
  END IF;
  RETURN jsonb_build_object('id',saved.id,'revision',saved.revision,
    'published_revision',saved.published_revision,
    'submitted_at',saved.submitted_at,'grade',saved.grade,'status',saved.status,'feedback',saved.feedback);
END
$$;

CREATE FUNCTION public.submission_versions(p_submission uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY v.revision DESC),'[]'::jsonb)
 FROM skillarc_private.work_versions v
 JOIN public.submissions s ON s.id=v.submission_id AND s.student_id=v.student_id
 JOIN public.assignments a ON a.id=s.assignment_id AND a.id=v.assignment_id
 WHERE s.id=p_submission AND ((s.student_id=auth.uid()
   AND public.current_user_can_access_student_subject(s.student_id,a.subject_id,a.section_ids))
   OR skillarc_private.may_assess(s.student_id,a.subject_id,a.section_ids))
$$;
REVOKE ALL ON FUNCTION skillarc_private.record_response(),skillarc_private.check_response(),
 public.submit_coursework(uuid,uuid,integer,text,text,text,jsonb),public.submission_versions(uuid)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.submit_coursework(uuid,uuid,integer,text,text,text,jsonb),
 public.submission_versions(uuid) TO authenticated;

-- The same event sequence and locking rule are used for one entry, a
-- group of entries, and the legacy first gradebook insert. Only a release
-- changes published columns, so existing downstream projections never
-- include draft values.
CREATE FUNCTION skillarc_private.apply_result(change jsonb, direct_entry boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid := auth.uid();
  item_kind text := change->>'kind';
  item_id uuid := (change->>'target_id')::uuid;
  learner uuid := (change->>'student_id')::uuid;
  expected integer := (change->>'expected')::integer;
  op text := change->>'action';
  subject uuid;
  sections uuid[];
  score_limit numeric;
  visible_score numeric;
  mark numeric;
  comment_text text;
  version integer := 0;
  active_column boolean;
  prior skillarc_private.result_events%ROWTYPE;
  stored skillarc_private.result_events%ROWTYPE;
BEGIN
  IF actor IS NULL OR learner IS NULL OR item_id IS NULL OR expected IS NULL OR expected<0
     OR op IS NULL OR op NOT IN ('draft','publish','unpublish') THEN
    RAISE EXCEPTION 'Invalid result change' USING ERRCODE='22023';
  END IF;
  IF item_kind='submission' THEN
    SELECT a.subject_id,a.section_ids,a.max_score,s.revision,s.grade
      INTO subject,sections,score_limit,version,visible_score
      FROM public.submissions s JOIN public.assignments a ON a.id=s.assignment_id
      WHERE s.id=item_id AND s.student_id=learner
        AND skillarc_private.may_assess(learner,a.subject_id,a.section_ids)
      FOR UPDATE OF s;
    IF NOT FOUND THEN RAISE EXCEPTION 'Result unavailable' USING ERRCODE='42501'; END IF;
    IF version IS DISTINCT FROM (change->>'work_revision')::integer THEN
      RAISE EXCEPTION 'Submission changed. Reload the new version.' USING ERRCODE='40001';
    END IF;
  ELSIF item_kind='column' THEN
    SELECT c.subject_id,c.max_score,c.is_active INTO subject,score_limit,active_column
      FROM public.grade_columns c WHERE c.id=item_id
        AND skillarc_private.may_assess(learner,c.subject_id,NULL)
      FOR UPDATE;
    IF NOT FOUND OR NOT active_column THEN RAISE EXCEPTION 'Result unavailable' USING ERRCODE='42501'; END IF;
    SELECT g.score INTO visible_score FROM public.grade_entries g
      WHERE g.column_id=item_id AND g.student_id=learner;
  ELSE
    RAISE EXCEPTION 'Invalid assessment' USING ERRCODE='22023';
  END IF;
  SELECT * INTO prior FROM skillarc_private.result_events e
    WHERE e.kind=item_kind AND e.target_id=item_id AND e.student_id=learner
    ORDER BY sequence DESC LIMIT 1;
  IF expected<>coalesce(prior.sequence,0) THEN
    RAISE EXCEPTION 'Result changed. Refresh before saving.' USING ERRCODE='40001';
  END IF;
  IF score_limit IS NULL OR score_limit<=0 OR score_limit IN ('Infinity'::numeric,'NaN'::numeric) THEN
    RAISE EXCEPTION 'Check the available marks' USING ERRCODE='22023';
  END IF;
  IF op='draft' THEN
    IF jsonb_typeof(change->'score') IS DISTINCT FROM 'number' OR
       coalesce(jsonb_typeof(change->'feedback'),'null') NOT IN ('string','null') THEN
      RAISE EXCEPTION 'Check the score and feedback' USING ERRCODE='22023';
    END IF;
    mark := (change->>'score')::numeric;
    comment_text := nullif(btrim(change->>'feedback'),'');
    IF mark<0 OR mark>score_limit OR length(comment_text)>10000 THEN
      RAISE EXCEPTION 'Check the score and feedback' USING ERRCODE='22023';
    END IF;
    IF prior.action='draft' AND prior.work_revision=version AND prior.score=mark
       AND prior.feedback IS NOT DISTINCT FROM comment_text THEN
      RAISE EXCEPTION 'Unchanged result' USING ERRCODE='23514';
    END IF;
  ELSE
    IF prior.sequence IS NULL OR change ? 'score' OR change ? 'feedback' OR prior.maximum<>score_limit THEN
      RAISE EXCEPTION 'Save a draft first' USING ERRCODE='23514';
    END IF;
    IF op='publish' AND (prior.action NOT IN ('draft','unpublish') OR prior.work_revision<>version) THEN
      RAISE EXCEPTION 'Review this version first' USING ERRCODE='23514';
    END IF;
    IF op='unpublish' AND visible_score IS NULL THEN
      RAISE EXCEPTION 'No published result' USING ERRCODE='23514';
    END IF;
    mark := prior.score;
    comment_text := prior.feedback;
  END IF;

  INSERT INTO skillarc_private.result_events(kind,target_id,student_id,subject_id,sequence,
    work_revision,action,score,maximum,feedback,actor_id)
  VALUES (item_kind,item_id,learner,subject,expected+1,
    CASE WHEN op='unpublish' THEN prior.work_revision ELSE version END,
    op,mark,score_limit,comment_text,actor)
  RETURNING * INTO stored;

  IF item_kind='column' AND NOT direct_entry THEN
    IF op='draft' THEN
      INSERT INTO public.grade_entries(column_id,student_id,graded_by,graded_at)
        VALUES(item_id,learner,actor,NULL) ON CONFLICT(column_id,student_id) DO NOTHING;
    ELSE
      UPDATE public.grade_entries SET
        score=CASE WHEN op='publish' THEN mark END,
        feedback=CASE WHEN op='publish' THEN comment_text END,
        graded_by=actor, graded_at=CASE WHEN op='publish' THEN now() AT TIME ZONE 'UTC' END,
        updated_at=now() AT TIME ZONE 'UTC'
      WHERE column_id=item_id AND student_id=learner;
      IF NOT FOUND THEN RAISE EXCEPTION 'Grade entry missing' USING ERRCODE='40001'; END IF;
    END IF;
  ELSIF item_kind='submission' AND op<>'draft' THEN
    UPDATE public.submissions SET
      published_revision=CASE WHEN op='publish' THEN version END,
      grade=CASE WHEN op='publish' THEN mark END,
      feedback=CASE WHEN op='publish' THEN comment_text END,
      status=CASE WHEN op='publish' THEN 'graded' ELSE 'pending' END
      WHERE id=item_id AND student_id=learner AND revision=version;
    IF NOT FOUND THEN RAISE EXCEPTION 'Submission changed' USING ERRCODE='40001'; END IF;
  END IF;
  RETURN to_jsonb(stored);
END
$$;

-- The old insert contract writes an initial draft only. Do not allow a
-- conflicting insert or a raw update to overwrite the existing snapshot.
CREATE FUNCTION skillarc_private.first_grade_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF NEW.graded_by IS DISTINCT FROM auth.uid() OR EXISTS (
    SELECT FROM public.grade_entries g WHERE g.column_id=NEW.column_id AND g.student_id=NEW.student_id
  ) THEN RAISE EXCEPTION 'Check the current entry' USING ERRCODE='42501'; END IF;
  PERFORM skillarc_private.apply_result(jsonb_build_object('kind','column','target_id',NEW.column_id,
      'student_id',NEW.student_id,'expected',0,'action','draft','score',NEW.score,'feedback',NEW.feedback),true);
  NEW.score := NULL;
  NEW.feedback := NULL;
  NEW.graded_at := NULL;
  RETURN NEW;
END
$$;
CREATE TRIGGER gradebook_initial_draft BEFORE INSERT ON public.grade_entries
  FOR EACH ROW WHEN (current_user='authenticated') EXECUTE FUNCTION skillarc_private.first_grade_draft();
REVOKE UPDATE,DELETE,TRUNCATE ON public.grade_entries FROM PUBLIC,anon,authenticated;
REVOKE TRUNCATE ON public.submissions,public.grade_columns,public.assignments FROM PUBLIC,anon,authenticated;

CREATE POLICY hide_private_grade_entries ON public.grade_entries AS RESTRICTIVE FOR SELECT TO authenticated
  USING (EXISTS (SELECT FROM public.grade_columns c WHERE c.id=grade_entries.column_id AND (
    (grade_entries.score IS NOT NULL AND c.is_active AND
      public.current_user_can_access_student_subject(grade_entries.student_id,c.subject_id,NULL))
    OR (public.current_user_role() NOT IN ('STUDENT','PARENT') AND EXISTS (
      SELECT FROM public.students s WHERE s.id=grade_entries.student_id
        AND skillarc_private.course_oversight(c.subject_id,ARRAY[s.section_id])))
  )));

CREATE FUNCTION public.change_academic_results(p_changes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  c jsonb;
  result jsonb := '[]'::jsonb;
BEGIN
  IF jsonb_typeof(p_changes) IS DISTINCT FROM 'array' OR jsonb_array_length(p_changes) NOT BETWEEN 1 AND 500
     OR EXISTS (SELECT FROM jsonb_array_elements(p_changes) e
        GROUP BY e->>'kind',(e->>'target_id')::uuid,(e->>'student_id')::uuid HAVING count(*)>1) THEN
    RAISE EXCEPTION 'Choose distinct results' USING ERRCODE='22023';
  END IF;
  FOR c IN SELECT value FROM jsonb_array_elements(p_changes)
      ORDER BY value->>'kind',(value->>'target_id')::uuid,(value->>'student_id')::uuid LOOP
    result := result || jsonb_build_array(skillarc_private.apply_result(c));
  END LOOP;
  RETURN result;
END
$$;

CREATE FUNCTION public.academic_result_history(p_subject uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.kind,e.target_id,e.student_id,e.sequence),'[]'::jsonb)
  FROM skillarc_private.result_events e
  LEFT JOIN public.submissions s ON e.kind='submission' AND s.id=e.target_id AND s.student_id=e.student_id
  LEFT JOIN public.assignments a ON a.id=s.assignment_id AND a.subject_id=e.subject_id
  LEFT JOIN public.grade_columns c ON e.kind='column' AND c.id=e.target_id AND c.subject_id=e.subject_id
  WHERE e.subject_id=p_subject AND (a.id IS NOT NULL OR c.id IS NOT NULL)
    AND skillarc_private.may_assess(e.student_id,e.subject_id,a.section_ids)
$$;

-- No regrading or rescaling through edits of a marked assessment. Do not
-- mutate existing answers, denominators or release snapshots implicitly.
CREATE FUNCTION skillarc_private.preserve_assessment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF TG_TABLE_NAME='assignments' THEN
    IF EXISTS (SELECT FROM public.submissions s WHERE s.assignment_id=OLD.id)
       AND (OLD.subject_id,OLD.type,OLD.questions,OLD.test_cases,OLD.language,OLD.section_ids,OLD.max_score)
        IS DISTINCT FROM (NEW.subject_id,NEW.type,NEW.questions,NEW.test_cases,NEW.language,NEW.section_ids,NEW.max_score)
    THEN RAISE EXCEPTION 'Submitted work preserves this assessment' USING ERRCODE='23514'; END IF;
    NEW.updated_at := clock_timestamp() AT TIME ZONE 'UTC';
  ELSE
    IF length(btrim(NEW.title)) NOT BETWEEN 1 AND 180 OR NEW.max_score<=0 OR NEW.max_score IN ('Infinity'::numeric,'NaN'::numeric)
        OR NEW.weight<0 OR NEW.weight>100 THEN
      RAISE EXCEPTION 'Invalid grade column' USING ERRCODE='23514';
    END IF;
    IF TG_OP='UPDATE' AND ((NEW.id,NEW.created_by,NEW.subject_id) IS DISTINCT FROM (OLD.id,OLD.created_by,OLD.subject_id)
      OR (EXISTS (SELECT FROM public.grade_entries g WHERE g.column_id=OLD.id)
        AND (NEW.max_score,NEW.weight,NEW.is_active,NEW.type) IS DISTINCT FROM
          (OLD.max_score,OLD.weight,OLD.is_active,OLD.type))) THEN
      RAISE EXCEPTION 'Existing marks protect this column' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER preserve_graded_work BEFORE UPDATE ON public.assignments
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.preserve_assessment();
CREATE TRIGGER preserve_graded_column BEFORE INSERT OR UPDATE ON public.grade_columns
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.preserve_assessment();

REVOKE ALL ON FUNCTION skillarc_private.apply_result(jsonb,boolean),skillarc_private.first_grade_draft(),
 skillarc_private.preserve_assessment(),public.change_academic_results(jsonb),
 public.academic_result_history(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.change_academic_results(jsonb),public.academic_result_history(uuid)
 TO authenticated;
