-- Leave historic projects unallocated. No timetable or title can reliably
-- identify the subject or section for an existing project.
ALTER TABLE public.projects
  ADD COLUMN subject_id uuid REFERENCES public.subjects(id),
  ADD COLUMN section_id uuid REFERENCES public.sections(id);
ALTER TABLE public.project_groups
  ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision>0);
CREATE INDEX projects_subject_section_idx ON public.projects(subject_id,section_id);
CREATE INDEX project_groups_project_idx ON public.project_groups(project_id);
CREATE INDEX group_members_student_group_idx ON public.group_members(student_id,group_id);
CREATE INDEX group_members_group_idx ON public.group_members(group_id);

-- Replaying a request can only return its original result to that actor.
-- Separate idempotence from user-visible titles and team names.
CREATE TABLE skillarc_private.team_requests (
  actor uuid NOT NULL,
  request_id uuid NOT NULL,
  operation text NOT NULL,
  payload bytea NOT NULL,
  result text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor,request_id)
);
ALTER TABLE skillarc_private.team_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.team_requests FROM PUBLIC,anon,authenticated,service_role;

-- Use the authenticated identity throughout. Definer lookups avoid a
-- recursive projects -> groups -> members -> projects RLS dependency.
CREATE FUNCTION skillarc_private.team_access(p_project uuid,p_group uuid,p_member uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT EXISTS (
    SELECT FROM public.projects p
    JOIN public.users u ON u.id=auth.uid() AND u.is_active
    LEFT JOIN public.users owner ON owner.id=p.faculty_id
    WHERE (p_project IS NOT NULL OR p_group IS NOT NULL)
      AND (p_project IS NULL OR p.id=p_project)
      AND (p_group IS NULL OR EXISTS (
        SELECT FROM public.project_groups g WHERE g.id=p_group AND g.project_id=p.id))
      AND (
        (p.subject_id IS NULL AND p.section_id IS NULL AND (
          (u.id=p.faculty_id AND u.role IN ('FACULTY','HOD','PROGRAM_HEAD'))
          OR u.role='SUPER_ADMIN' OR (u.role='ORG_ADMIN' AND u.organization_id=owner.organization_id)
          OR (u.role='INSTITUTION_ADMIN' AND u.institution_id=owner.institution_id)
        ))
        OR (p.subject_id IS NOT NULL AND p.section_id IS NOT NULL AND (
          (u.role IN ('HOD','PROGRAM_HEAD','INSTITUTION_ADMIN','ORG_ADMIN','SUPER_ADMIN')
             AND skillarc_private.course_oversight(p.subject_id,ARRAY[p.section_id]))
          OR (p.faculty_id=u.id AND skillarc_private.teaches_sections(p.subject_id,ARRAY[p.section_id]))
          OR (u.role='STUDENT' AND skillarc_private.course_member(u.id,p.subject_id,ARRAY[p.section_id])
            AND (p_member IS NULL OR skillarc_private.course_member(p_member,p.subject_id,ARRAY[p.section_id]))
            AND EXISTS (
              SELECT FROM public.group_members m JOIN public.project_groups g ON g.id=m.group_id
              WHERE g.project_id=p.id AND m.student_id=u.id AND (p_group IS NULL OR g.id=p_group)
            ))
        ))
      )
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.team_access(uuid,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.team_access(uuid,uuid,uuid) TO authenticated;
REVOKE ALL ON public.projects,public.project_groups,public.group_members FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.projects,public.project_groups,public.group_members TO authenticated;
DROP POLICY projects_select_scoped ON public.projects;
DROP POLICY project_groups_select_scoped ON public.project_groups;
DROP POLICY group_members_select_scoped ON public.group_members;
CREATE POLICY projects_select_scoped ON public.projects FOR SELECT TO authenticated
  USING (skillarc_private.team_access(id,NULL,NULL));
CREATE POLICY project_groups_select_scoped ON public.project_groups FOR SELECT TO authenticated
  USING (skillarc_private.team_access(project_id,id,NULL));
CREATE POLICY group_members_select_scoped ON public.group_members FOR SELECT TO authenticated
  USING (skillarc_private.team_access(NULL,group_id,student_id));

-- A member's view needs only current teammate names. Do not grant access
-- to a directory or expose email addresses, marks or other profile fields.
CREATE FUNCTION public.my_project_teams() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'project',jsonb_build_object('id',p.id,'title',p.title,'description',p.description,
      'created_at',p.created_at,'subject_id',p.subject_id),
    'group',jsonb_build_object('id',g.id,'group_name',g.group_name),
    'members',(SELECT jsonb_agg(jsonb_build_object('student_id',u.id,'users',jsonb_build_object('name',u.name))
               ORDER BY u.name,u.id)
               FROM public.group_members gm JOIN public.users u ON u.id=gm.student_id
               WHERE gm.group_id=g.id AND skillarc_private.course_member(u.id,p.subject_id,ARRAY[p.section_id]))
  ) ORDER BY p.created_at DESC,p.id,g.id),'[]'::jsonb)
  FROM public.group_members m JOIN public.project_groups g ON m.group_id=g.id
  JOIN public.projects p ON p.id=g.project_id
  WHERE m.student_id=auth.uid() AND p.subject_id IS NOT NULL AND p.section_id IS NOT NULL
    AND skillarc_private.course_member(m.student_id,p.subject_id,ARRAY[p.section_id])
$$;

CREATE FUNCTION public.project_team_roster(p_subject uuid,p_section uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF NOT skillarc_private.teaches_sections(p_subject,ARRAY[p_section]) THEN
    RAISE EXCEPTION 'Section unavailable' USING ERRCODE='42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.name,'section_id',p_section)
                      ORDER BY u.name,u.id),'[]'::jsonb)
    FROM public.students s JOIN public.users u ON s.id=u.id
    WHERE s.section_id=p_section AND skillarc_private.course_member(s.id,p_subject,ARRAY[p_section]));
END
$$;

CREATE FUNCTION skillarc_private.valid_team(p_subject uuid,p_section uuid,p_name text,p_members uuid[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT coalesce(length(btrim(p_name)) BETWEEN 1 AND 120,false)
    AND coalesce(cardinality(p_members),0)>0
    AND cardinality(p_members)=(SELECT count(DISTINCT id) FROM unnest(p_members) id)
    AND NOT EXISTS (
      SELECT FROM unnest(p_members) m(id) WHERE NOT skillarc_private.course_member(m.id,p_subject,ARRAY[p_section])
        OR NOT EXISTS (SELECT FROM public.students s WHERE s.id=m.id AND s.section_id=p_section)
    )
$$;
REVOKE ALL ON FUNCTION skillarc_private.valid_team(uuid,uuid,text,uuid[]) FROM PUBLIC,anon,authenticated;

-- Publish the allocation in a single transaction. A malformed last team
-- must roll back the earlier teams, project and idempotence record.
CREATE FUNCTION public.publish_project_teams(p_subject uuid,p_section uuid,p_request uuid,
  p_title text,p_description text,p_groups jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid := auth.uid();
  payload bytea := pg_catalog.sha256(convert_to(jsonb_build_array(p_subject,p_section,p_title,p_description,p_groups)::text,'UTF8'));
  previous skillarc_private.team_requests%ROWTYPE;
  batch jsonb;
  ids uuid[];
  project uuid;
  team uuid;
BEGIN
  IF actor IS NULL OR NOT skillarc_private.teaches_sections(p_subject,ARRAY[p_section]) THEN
    RAISE EXCEPTION 'Course unavailable' USING ERRCODE='42501';
  END IF;
  IF p_request IS NULL OR p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 180
     OR length(p_description)>6000 OR jsonb_typeof(p_groups) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_groups)=0 THEN
    RAISE EXCEPTION 'Check the project details' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public.users WHERE id=actor FOR UPDATE;
  SELECT * INTO previous FROM skillarc_private.team_requests r WHERE r.actor=auth.uid() AND r.request_id=p_request;
  IF FOUND THEN
    IF previous.operation<>'publish' OR previous.payload<>payload THEN
      RAISE EXCEPTION 'Different request already saved' USING ERRCODE='23505';
    END IF;
    RETURN previous.result::uuid;
  END IF;
  INSERT INTO public.projects(faculty_id,subject_id,section_id,title,description)
    VALUES(actor,p_subject,p_section,btrim(p_title),nullif(btrim(p_description),'')) RETURNING id INTO project;
  FOR batch IN SELECT value FROM jsonb_array_elements(p_groups) LOOP
    IF jsonb_typeof(batch->'memberIds') IS DISTINCT FROM 'array' OR jsonb_typeof(batch->'name') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Check the team details' USING ERRCODE='23514';
    END IF;
    ids := ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(batch->'memberIds'));
    IF NOT skillarc_private.valid_team(p_subject,p_section,batch->>'name',ids) OR EXISTS (
      SELECT FROM public.project_groups g WHERE g.project_id=project AND
        (lower(g.group_name)=lower(btrim(batch->>'name')) OR EXISTS (
          SELECT FROM public.group_members m WHERE m.group_id=g.id AND m.student_id=ANY(ids)))
    ) THEN
      RAISE EXCEPTION 'Team names and current members must be unique' USING ERRCODE='23514';
    END IF;
    INSERT INTO public.project_groups(project_id,group_name)
      VALUES(project,btrim(batch->>'name')) RETURNING id INTO team;
    INSERT INTO public.group_members(group_id,student_id) SELECT team,member FROM unnest(ids) member;
  END LOOP;
  INSERT INTO skillarc_private.team_requests VALUES(actor,p_request,'publish',payload,project::text,clock_timestamp());
  RETURN project;
END
$$;

-- Serialize changes to the whole project so simultaneous edits to two
-- different teams cannot allocate the same student twice.
CREATE FUNCTION public.revise_project_team(p_subject uuid,p_group uuid,p_expected integer,p_name text,p_members uuid[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  project public.projects%ROWTYPE;
  actual integer;
BEGIN
  SELECT p.* INTO project FROM public.projects p JOIN public.project_groups g ON g.project_id=p.id
    WHERE g.id=p_group AND p.subject_id=p_subject AND p.faculty_id=auth.uid()
      AND skillarc_private.teaches_sections(p_subject,ARRAY[p.section_id]) FOR UPDATE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Team unavailable' USING ERRCODE='42501'; END IF;
  SELECT revision INTO actual FROM public.project_groups WHERE id=p_group FOR UPDATE;
  IF p_expected IS DISTINCT FROM actual OR actual IS NULL THEN
    RAISE EXCEPTION 'Team changed' USING ERRCODE='40001';
  END IF;
  IF NOT skillarc_private.valid_team(p_subject,project.section_id,p_name,p_members) OR EXISTS (
    SELECT FROM public.project_groups g WHERE g.project_id=project.id AND g.id<>p_group AND
      (lower(g.group_name)=lower(btrim(p_name)) OR EXISTS (
        SELECT FROM public.group_members m WHERE m.group_id=g.id AND m.student_id=ANY(p_members)))
  ) THEN
    RAISE EXCEPTION 'Check team name, enrolment and other teams' USING ERRCODE='23514';
  END IF;
  UPDATE public.project_groups SET group_name=btrim(p_name),revision=revision+1 WHERE id=p_group;
  DELETE FROM public.group_members WHERE group_id=p_group AND NOT (student_id=ANY(p_members));
  INSERT INTO public.group_members(group_id,student_id)
    SELECT p_group,student FROM unnest(p_members) student
    WHERE NOT EXISTS (SELECT FROM public.group_members m WHERE m.group_id=p_group AND m.student_id=student);
  RETURN actual+1;
END
$$;

-- Notices are in-app rows only. Verify membership again under the team
-- lock. A stale preview must not address a different set of students.
CREATE FUNCTION public.send_team_notice(p_subject uuid,p_group uuid,p_revision integer,p_request uuid,
  p_title text,p_message text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  actor uuid := auth.uid();
  project public.projects%ROWTYPE;
  previous skillarc_private.team_requests%ROWTYPE;
  payload bytea := pg_catalog.sha256(convert_to(jsonb_build_array(p_subject,p_group,p_revision,p_title,p_message)::text,'UTF8'));
  recipients uuid[];
  actual integer;
BEGIN
  SELECT p.* INTO project FROM public.projects p JOIN public.project_groups g ON g.project_id=p.id
    WHERE g.id=p_group AND p.subject_id=p_subject AND p.faculty_id=auth.uid()
      AND skillarc_private.teaches_sections(p_subject,ARRAY[p.section_id]) FOR UPDATE OF p;
  IF NOT FOUND THEN RAISE EXCEPTION 'Team unavailable' USING ERRCODE='42501'; END IF;
  SELECT revision INTO actual FROM public.project_groups WHERE id=p_group FOR UPDATE;
  IF actual IS NULL OR p_revision IS DISTINCT FROM actual THEN
    RAISE EXCEPTION 'Team changed' USING ERRCODE='40001';
  END IF;
  IF p_request IS NULL OR p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 180
     OR p_message IS NULL OR length(btrim(p_message)) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'Check the message' USING ERRCODE='23514';
  END IF;
  SELECT * INTO previous FROM skillarc_private.team_requests r WHERE r.actor=auth.uid() AND r.request_id=p_request;
  IF FOUND THEN
    IF previous.operation<>'notice' OR previous.payload<>payload THEN
      RAISE EXCEPTION 'Different request already saved' USING ERRCODE='23505';
    END IF;
    RETURN previous.result::integer;
  END IF;
  recipients := ARRAY(SELECT student_id FROM public.group_members WHERE group_id=p_group ORDER BY student_id);
  IF NOT skillarc_private.valid_team(p_subject,project.section_id,'Notice',recipients) THEN
    RAISE EXCEPTION 'Check active team members' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.notifications(user_id,title,message,is_read)
    SELECT student,btrim(p_title),btrim(p_message),false FROM unnest(recipients) student;
  INSERT INTO skillarc_private.team_requests VALUES(actor,p_request,'notice',payload,cardinality(recipients)::text,clock_timestamp());
  RETURN cardinality(recipients);
END
$$;

REVOKE ALL ON FUNCTION public.my_project_teams(),public.project_team_roster(uuid,uuid),
  public.publish_project_teams(uuid,uuid,uuid,text,text,jsonb),
  public.revise_project_team(uuid,uuid,integer,text,uuid[]),
  public.send_team_notice(uuid,uuid,integer,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_project_teams(),public.project_team_roster(uuid,uuid),
  public.publish_project_teams(uuid,uuid,uuid,text,text,jsonb),
  public.revise_project_team(uuid,uuid,integer,text,uuid[]),
  public.send_team_notice(uuid,uuid,integer,uuid,text,text) TO authenticated;

-- Offer scoped classes before a timetable is built. The class key is a
-- subject/section pair, including separate subjects in the same section.
CREATE FUNCTION public.my_project_classes() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',choices.subject_id,'name',choices.subject_name,'code',choices.code,
    'section_id',choices.section_id,'section_name',choices.section_name)
    ORDER BY choices.subject_name,choices.section_name,choices.subject_id,choices.section_id),'[]'::jsonb)
  FROM (
    SELECT DISTINCT sub.id AS subject_id,sub.name AS subject_name,sub.code,s.id AS section_id,s.name AS section_name
    FROM public.faculty_subjects f JOIN public.subjects sub ON sub.id=f.subject_id
    JOIN public.sections s ON s.institution_id=sub.institution_id AND s.semester=sub.semester
      AND (f.section_id=s.id OR (f.section_id IS NULL AND sub.program_id=s.program_id))
    WHERE f.faculty_id=auth.uid() AND skillarc_private.teaches_sections(sub.id,ARRAY[s.id])
  ) choices
$$;
REVOKE ALL ON FUNCTION public.my_project_classes() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.my_project_classes() TO authenticated;
