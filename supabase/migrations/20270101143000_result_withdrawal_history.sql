-- Preserve an unproven visible projection separately from release events.
-- These source fields are recorded as-is; they do not establish approval.
CREATE TABLE skillarc_private.legacy_result_snapshots (
  kind text NOT NULL CHECK (kind IN ('column','submission')),
  target_id uuid NOT NULL,
  student_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  origin text NOT NULL DEFAULT 'unproven_visible_projection' CHECK (origin='unproven_visible_projection'),
  score numeric NOT NULL,
  feedback text,
  source_graded_by uuid,
  source_graded_at timestamp without time zone,
  source_published_revision integer,
  captured_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (kind,target_id,student_id)
);
ALTER TABLE skillarc_private.legacy_result_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.legacy_result_snapshots FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the actual withdrawn release and the separate latest editable result.
CREATE OR REPLACE FUNCTION skillarc_private.apply_result(change jsonb, direct_entry boolean DEFAULT false)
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
  visible_feedback text;
  visible_revision integer;
  source_graded_by uuid;
  source_graded_at timestamp without time zone;
  mark numeric;
  comment_text text;
  version integer := 0;
  active_column boolean;
  prior skillarc_private.result_events%ROWTYPE;
  stored skillarc_private.result_events%ROWTYPE;
  editable skillarc_private.result_events%ROWTYPE;
  release_event skillarc_private.result_events%ROWTYPE;
BEGIN
  IF actor IS NULL OR learner IS NULL OR item_id IS NULL OR expected IS NULL OR expected<0
     OR op IS NULL OR op NOT IN ('draft','publish','unpublish') THEN
    RAISE EXCEPTION 'Invalid result change' USING ERRCODE='22023';
  END IF;
  IF item_kind='submission' THEN
    SELECT a.subject_id,a.section_ids,a.max_score,s.revision,s.grade,s.feedback,s.published_revision
      INTO subject,sections,score_limit,version,visible_score,visible_feedback,visible_revision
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
    SELECT g.score,g.feedback,g.graded_by,g.graded_at
      INTO visible_score,visible_feedback,source_graded_by,source_graded_at FROM public.grade_entries g
      WHERE g.column_id=item_id AND g.student_id=learner;
  ELSE
    RAISE EXCEPTION 'Invalid assessment' USING ERRCODE='22023';
  END IF;
  SELECT * INTO prior FROM skillarc_private.result_events e
    WHERE e.kind=item_kind AND e.target_id=item_id AND e.student_id=learner
    ORDER BY sequence DESC LIMIT 1;
  SELECT * INTO editable FROM skillarc_private.result_events e
    WHERE e.kind=item_kind AND e.target_id=item_id AND e.student_id=learner
      AND e.action IN ('draft','publish')
    ORDER BY sequence DESC LIMIT 1;
  SELECT * INTO release_event FROM skillarc_private.result_events e
    WHERE e.kind=item_kind AND e.target_id=item_id AND e.student_id=learner
      AND e.action IN ('publish','unpublish')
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
  ELSIF op='publish' THEN
    IF editable.sequence IS NULL OR change ? 'score' OR change ? 'feedback'
       OR editable.maximum<>score_limit THEN
      RAISE EXCEPTION 'Save a draft first' USING ERRCODE='23514';
    END IF;
    IF prior.action NOT IN ('draft','unpublish') OR editable.work_revision<>version THEN
      RAISE EXCEPTION 'Review this version first' USING ERRCODE='23514';
    END IF;
    mark := editable.score;
    comment_text := editable.feedback;
  ELSE
    IF change ? 'score' OR change ? 'feedback' THEN
      RAISE EXCEPTION 'Invalid result change' USING ERRCODE='22023';
    END IF;
    IF visible_score IS NULL THEN
      RAISE EXCEPTION 'No published result' USING ERRCODE='23514';
    END IF;
    -- A visible legacy mark is not evidence of a publication or its version.
    -- A mismatched projection also requires review, not a fabricated event.
    IF release_event.action IS DISTINCT FROM 'publish'
       OR release_event.score IS DISTINCT FROM visible_score
       OR release_event.feedback IS DISTINCT FROM visible_feedback
       OR release_event.maximum IS DISTINCT FROM score_limit
       OR (item_kind='submission' AND release_event.work_revision IS DISTINCT FROM visible_revision) THEN
      RAISE EXCEPTION 'Published result requires reconciliation before withdrawal' USING ERRCODE='23514';
    END IF;
    mark := release_event.score;
    comment_text := release_event.feedback;
  END IF;

  -- Record any visible value not attributable to the latest known release
  -- before replacing it. A failure anywhere in this transaction rolls it back.
  IF op='publish' AND visible_score IS NOT NULL AND (
      release_event.action IS DISTINCT FROM 'publish'
      OR release_event.score IS DISTINCT FROM visible_score
      OR release_event.feedback IS DISTINCT FROM visible_feedback
      OR (item_kind='submission' AND release_event.work_revision IS DISTINCT FROM visible_revision)) THEN
    INSERT INTO skillarc_private.legacy_result_snapshots
      (kind,target_id,student_id,subject_id,score,feedback,source_graded_by,source_graded_at,source_published_revision)
    VALUES (item_kind,item_id,learner,subject,visible_score,visible_feedback,
      source_graded_by,source_graded_at,visible_revision);
  END IF;

  INSERT INTO skillarc_private.result_events(kind,target_id,student_id,subject_id,sequence,
    work_revision,action,score,maximum,feedback,actor_id)
  VALUES (item_kind,item_id,learner,subject,expected+1,
    CASE WHEN op='unpublish' THEN release_event.work_revision ELSE version END,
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
