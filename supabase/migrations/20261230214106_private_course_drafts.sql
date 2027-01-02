-- Private work in progress, never an academic outcome. The active enrolment
-- and the same student are required on every read, save and submission.
CREATE TABLE skillarc_private.course_drafts (
  assignment_id uuid NOT NULL REFERENCES public.assignments(id),
  student_id uuid NOT NULL REFERENCES public.students(id),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  modified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  answers jsonb,
  source text,
  language text,
  PRIMARY KEY(assignment_id,student_id),
  CHECK ((answers IS NOT NULL AND expires_at IS NOT NULL AND source IS NULL AND language IS NULL) OR
    (answers IS NULL AND expires_at IS NULL AND source IS NOT NULL AND language IS NOT NULL))
);
ALTER TABLE skillarc_private.course_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.course_drafts FROM PUBLIC,anon,authenticated,service_role;

-- A read of the task brief discloses neither the quiz prompts nor the
-- answer key. Repeated starts are idempotent and never extend the timer.
CREATE FUNCTION public.course_attempt(p_assignment uuid,p_subject uuid,p_action text DEFAULT 'read',
  p_expected integer DEFAULT NULL,p_answers jsonb DEFAULT NULL,p_source text DEFAULT NULL,p_language text DEFAULT NULL,p_work_revision integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid := auth.uid();
  a public.assignments%ROWTYPE;
  saved skillarc_private.course_drafts%ROWTYPE;
  submitted boolean;
  questions_count integer;
  prompts jsonb;
  instant timestamptz;
BEGIN
  SELECT * INTO a FROM public.assignments WHERE id=p_assignment AND subject_id=p_subject
    AND type IN ('Quiz','Coding Assignment') FOR SHARE;
  IF NOT FOUND OR actor IS NULL OR NOT public.current_user_can_access_student_subject(actor,p_subject,a.section_ids)
      OR p_action IS NULL OR p_action NOT IN ('read','start','answers','code') THEN
    RAISE EXCEPTION 'Task unavailable' USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.students WHERE id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task unavailable' USING ERRCODE='42501'; END IF;
  instant := clock_timestamp();
  submitted := EXISTS (SELECT FROM public.submissions s WHERE s.assignment_id=a.id AND s.student_id=actor);
  SELECT * INTO saved FROM skillarc_private.course_drafts d WHERE d.assignment_id=a.id AND d.student_id=actor FOR UPDATE;
  IF p_action<>'read' AND a.due_at IS NOT NULL AND instant>a.due_at+interval '60 seconds' THEN
    RAISE EXCEPTION 'Submissions are closed' USING ERRCODE='23514';
  END IF;
  IF a.type='Quiz' THEN
    IF jsonb_typeof(a.questions) IS DISTINCT FROM 'array' OR jsonb_array_length(a.questions)=0 OR
      EXISTS (SELECT FROM jsonb_array_elements(a.questions) q WHERE jsonb_typeof(q->'q') IS DISTINCT FROM 'string'
        OR jsonb_typeof(q->'options') IS DISTINCT FROM 'array' OR jsonb_array_length(q->'options')<2
        OR jsonb_typeof(q->'answer') IS DISTINCT FROM 'number' OR q->>'answer' !~ '^[0-9]+$'
        OR (q->>'answer')::numeric>=jsonb_array_length(q->'options')
        OR EXISTS (SELECT FROM jsonb_array_elements(q->'options') opt WHERE jsonb_typeof(opt)<>'string'))
    THEN RAISE EXCEPTION 'Quiz unavailable' USING ERRCODE='23514'; END IF;
    questions_count := jsonb_array_length(a.questions);
    IF p_action='code' OR (submitted AND p_action<>'read') THEN
      RAISE EXCEPTION 'Quiz already submitted or unavailable' USING ERRCODE='23514';
    END IF;
    IF p_action='start' AND saved.assignment_id IS NULL THEN
      INSERT INTO skillarc_private.course_drafts(assignment_id,student_id,opened_at,expires_at,answers)
       VALUES(a.id,actor,instant,least(instant+interval '10 minutes',a.due_at+interval '60 seconds'),
              to_jsonb(array_fill(-1,ARRAY[questions_count]))) RETURNING * INTO saved;
    END IF;
    IF p_action='answers' THEN
      IF saved.revision IS NULL OR p_expected IS DISTINCT FROM saved.revision THEN
        RAISE EXCEPTION 'Answers changed' USING ERRCODE='40001';
      END IF;
      IF instant>=saved.expires_at THEN RAISE EXCEPTION 'Time elapsed' USING ERRCODE='23514'; END IF;
      IF jsonb_typeof(p_answers) IS DISTINCT FROM 'array' OR jsonb_array_length(p_answers)<>questions_count
        OR EXISTS (SELECT FROM jsonb_array_elements(p_answers) WITH ORDINALITY AS item(v,n)
          WHERE jsonb_typeof(v)<>'number' OR v::text !~ '^(-1|[0-9]+)$'
            OR v::text::numeric>=jsonb_array_length(a.questions->(n::integer-1)->'options')) THEN
        RAISE EXCEPTION 'Check answers' USING ERRCODE='23514';
      END IF;
      UPDATE skillarc_private.course_drafts d SET answers=p_answers,modified_at=instant,revision=revision+1
        WHERE d.assignment_id=a.id AND d.student_id=actor RETURNING * INTO saved;
    END IF;
    IF saved.assignment_id IS NOT NULL OR submitted THEN
      SELECT jsonb_agg(jsonb_build_object('q',q->'q','options',q->'options') ORDER BY n)
        INTO prompts FROM jsonb_array_elements(a.questions) WITH ORDINALITY AS question(q,n);
    END IF;
  ELSE
    IF p_action NOT IN ('read','code') THEN RAISE EXCEPTION 'Not a quiz' USING ERRCODE='23514'; END IF;
    IF p_action='code' THEN
      IF p_expected IS DISTINCT FROM coalesce(saved.revision,0)
         OR p_work_revision IS DISTINCT FROM coalesce((SELECT max(s.revision) FROM public.submissions s
             WHERE s.student_id=actor AND s.assignment_id=a.id),0) THEN
        RAISE EXCEPTION 'Code draft changed' USING ERRCODE='40001';
      END IF;
      IF p_language IS NULL OR p_language NOT IN ('python','javascript','java','cpp') OR
         p_source IS NULL OR length(btrim(p_source))=0 OR length(p_source)>100000 THEN
        RAISE EXCEPTION 'Check language and code' USING ERRCODE='23514';
      END IF;
      INSERT INTO skillarc_private.course_drafts(assignment_id,student_id,source,language)
      VALUES (a.id,actor,p_source,p_language)
      ON CONFLICT (assignment_id,student_id) DO UPDATE
        SET source=excluded.source,language=excluded.language,revision=skillarc_private.course_drafts.revision+1,
          modified_at=instant RETURNING * INTO saved;
    END IF;
  END IF;
  RETURN jsonb_build_object('revision',coalesce(saved.revision,0),
    'count',questions_count,'questions',prompts,'expires_at',saved.expires_at,
    'seconds_left',CASE WHEN saved.expires_at IS NOT NULL THEN
       greatest(0,ceil(extract(epoch FROM (saved.expires_at-clock_timestamp())))::integer) END,
    'answers',saved.answers,'source',saved.source,'language',saved.language);
END
$$;
REVOKE ALL ON FUNCTION public.course_attempt(uuid,uuid,text,integer,jsonb,text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.course_attempt(uuid,uuid,text,integer,jsonb,text,text,integer) TO authenticated;

-- Trigger name sorts after check_learner_response, which locks the learner
-- and the assignment for this transaction. Only the saved version can finish.
-- Retain the initial submission contract for older clients with no open draft.
CREATE FUNCTION skillarc_private.consume_saved_work() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  saved skillarc_private.course_drafts%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  DELETE FROM skillarc_private.course_drafts d WHERE d.student_id=NEW.student_id
    AND d.assignment_id=NEW.assignment_id RETURNING * INTO saved;
  IF FOUND AND ((saved.answers IS NOT NULL AND saved.answers IS DISTINCT FROM NEW.quiz_answers) OR
      (saved.source IS NOT NULL AND (saved.source,saved.language)
        IS DISTINCT FROM (NEW.code_content,NEW.language))) THEN
    RAISE EXCEPTION 'Review the latest saved version' USING ERRCODE='40001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER consume_saved_work BEFORE INSERT OR UPDATE OF code_content,language,quiz_answers
  ON public.submissions FOR EACH ROW EXECUTE FUNCTION skillarc_private.consume_saved_work();

CREATE FUNCTION skillarc_private.retain_active_questions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF (OLD.type,OLD.subject_id,OLD.questions,OLD.max_score,OLD.test_cases,OLD.language,OLD.section_ids)
     IS DISTINCT FROM (NEW.type,NEW.subject_id,NEW.questions,NEW.max_score,NEW.test_cases,NEW.language,NEW.section_ids)
     AND EXISTS (SELECT FROM skillarc_private.course_drafts d WHERE d.assignment_id=OLD.id) THEN
    RAISE EXCEPTION 'Active work preserves this assessment' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER retain_active_questions BEFORE UPDATE ON public.assignments
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.retain_active_questions();
REVOKE ALL ON FUNCTION skillarc_private.consume_saved_work(),skillarc_private.retain_active_questions()
 FROM PUBLIC,anon,authenticated;
