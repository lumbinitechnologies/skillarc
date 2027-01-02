BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.q(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95910000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.q(1),'Attempt tests');
INSERT INTO institutions(id,name,organization_id,academic_time_zone)
 VALUES(pg_temp.q(2),'Teaching',pg_temp.q(1),'Asia/Kolkata');
INSERT INTO users(id,role,organization_id,institution_id,is_active)
 SELECT pg_temp.q(n),CASE WHEN n=3 THEN 'FACULTY' ELSE 'STUDENT' END,pg_temp.q(1),pg_temp.q(2),n<>6
   FROM generate_series(3,6) n;
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.q(7),'Surveys',pg_temp.q(2));
INSERT INTO programs(id,name,department_id,institution_id) VALUES(pg_temp.q(8),'Surveyors',pg_temp.q(7),pg_temp.q(2));
INSERT INTO sections(id,name,institution_id,program_id,semester) VALUES(pg_temp.q(9),'Group',pg_temp.q(2),pg_temp.q(8),1);
INSERT INTO subjects(id,name,code,semester,institution_id,program_id)
 VALUES(pg_temp.q(10),'Navigation','NAV',1,pg_temp.q(2),pg_temp.q(8));
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id)
 VALUES(pg_temp.q(3),pg_temp.q(2),pg_temp.q(9),pg_temp.q(10));
INSERT INTO students(id,program_id,institution_id,section_id,semester)
 SELECT pg_temp.q(n),pg_temp.q(8),pg_temp.q(2),pg_temp.q(9),1 FROM generate_series(4,6) n;
INSERT INTO assignments(id,title,faculty_id,subject_id,section_ids,max_score,type,questions)
 SELECT pg_temp.q(n),'Task '||n,pg_temp.q(3),pg_temp.q(10),ARRAY[pg_temp.q(9)],100,
    CASE WHEN n=11 THEN 'Coding Assignment' ELSE 'Quiz' END,
    CASE WHEN n<>11 THEN '[{"q":"Stream?","options":["Downhill","Uphill"],"answer":0}]'::jsonb END
 FROM generate_series(11,15) n;
UPDATE assignments SET due_at=now()-interval '2 minutes' WHERE id=pg_temp.q(13);
UPDATE assignments SET due_at=now()+interval '2 minutes' WHERE id=pg_temp.q(14);
UPDATE assignments SET questions='[{"q":"Choices","options":[1,2],"answer":0}]' WHERE id=pg_temp.q(15);
CREATE FUNCTION pg_temp.attempt(n int,op text DEFAULT 'read',v int DEFAULT NULL,answers jsonb DEFAULT NULL)
 RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.course_attempt(pg_temp.q(n),pg_temp.q(10),op,v,answers)
$$;
CREATE FUNCTION pg_temp.code(v int,body text,lang text DEFAULT 'python',r int DEFAULT 0)
 RETURNS jsonb LANGUAGE sql AS $$
   SELECT public.course_attempt(pg_temp.q(11),pg_temp.q(10),'code',v,NULL,body,lang,r)
$$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.q(3)::text,true);
SELECT throws_ok($$SELECT pg_temp.attempt(12)$$,'42501',NULL,'teacher cannot read unsent answers');
SELECT set_config('request.jwt.claim.sub',pg_temp.q(6)::text,true);
SELECT throws_ok($$SELECT pg_temp.attempt(12,'start')$$,'42501',NULL,'inactive account denied');
SELECT set_config('request.jwt.claim.sub',pg_temp.q(4)::text,true);
SELECT throws_ok($$SELECT pg_temp.attempt(12,'code')$$,'23514',NULL,'quiz cannot accept code');
SELECT throws_ok($$SELECT pg_temp.attempt(13,'start')$$,'23514',NULL,'expired quiz denied');
SELECT throws_ok($$SELECT pg_temp.attempt(15,'start')$$,'23514',NULL,'malformed questions refused');
SELECT throws_ok('SELECT * FROM skillarc_private.course_drafts','42501',NULL,'private table not exposed');
SELECT is(pg_temp.attempt(12)->'questions','null'::jsonb,'no prompts before opening');
SELECT is(pg_temp.attempt(12,'start')->'questions','[{"q":"Stream?","options":["Downhill","Uphill"]}]'::jsonb,'prompts without a key');
SELECT ok((pg_temp.attempt(12)->>'seconds_left')::integer BETWEEN 590 AND 600,'ten minute clock');
SELECT is(pg_temp.attempt(12,'start')->>'revision','1','start is idempotent');
SELECT ok((pg_temp.attempt(14,'start')->>'seconds_left')::integer <=180,'earlier task closure caps timer');
SELECT is(pg_temp.attempt(12,'answers',1,'[1]')->>'revision','2','save once');
SELECT throws_ok($$SELECT pg_temp.attempt(12,'answers',1,'[0]')$$,'40001',NULL,'concurrent attempt cannot overwrite');
SELECT throws_ok($$SELECT pg_temp.attempt(12,'answers',2,'[2]')$$,'23514',NULL,'invalid answer refused');
SELECT set_config('request.jwt.claim.sub',pg_temp.q(5)::text,true);
SELECT is(pg_temp.attempt(12)->'answers','null'::jsonb,'sibling cannot see work');
RESET ROLE;
UPDATE skillarc_private.course_drafts SET expires_at=clock_timestamp()-interval '1 second' WHERE assignment_id=pg_temp.q(12);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.q(4)::text,true);
SELECT is(pg_temp.attempt(12,'start')->>'seconds_left','0','reopening cannot reset the clock');
SELECT throws_ok($$SELECT pg_temp.attempt(12,'answers',2,'[0]')$$,'23514',NULL,'expired attempt cannot change answers');
SELECT throws_ok($$SELECT submit_coursework(pg_temp.q(12),pg_temp.q(10),0,NULL,NULL,NULL,'[0]')$$,
 '40001',NULL,'submission cannot bypass frozen answers');
SELECT is(pg_temp.attempt(12)->'answers','[1]'::jsonb,'rejected changes leave answers intact');
SELECT lives_ok($$SELECT submit_coursework(pg_temp.q(12),pg_temp.q(10),0,NULL,NULL,NULL,'[1]')$$,
 'finalize frozen work before the submission deadline');
SELECT is(pg_temp.attempt(12)->'answers','null'::jsonb,'no abandoned duplicate draft');
SELECT throws_ok($$SELECT pg_temp.attempt(12,'start')$$,'23514',NULL,'no second attempt');
SELECT is((SELECT grade FROM submissions WHERE assignment_id=pg_temp.q(12)),NULL::numeric,'score remains private');
SELECT throws_ok($$SELECT pg_temp.code(0,'  ')$$,'23514',NULL,'no empty code');
SELECT throws_ok($$SELECT pg_temp.code(0,repeat('x',100001))$$,'23514',NULL,'oversize rejected');
SELECT throws_ok($$SELECT pg_temp.code(0,'text','unknown')$$,'23514',NULL,'unsupported editor language rejected');
SELECT is(pg_temp.code(0,'First')->>'source','First','save without submitting');
SELECT throws_ok($$SELECT pg_temp.code(0,'Stale')$$,'40001',NULL,'reject competing save');
SELECT is(pg_temp.code(1,'Second')->>'source','Second','author can revise');
SELECT throws_ok($$SELECT submit_coursework(pg_temp.q(11),pg_temp.q(10),0,'First','python')$$,
 '40001',NULL,'older code cannot displace the draft');
SELECT lives_ok($$SELECT submit_coursework(pg_temp.q(11),pg_temp.q(10),0,'Second','python')$$,'submit current code');
SELECT is(pg_temp.attempt(11)->'source','null'::jsonb,'draft consumed exactly once');
SELECT throws_ok($$SELECT pg_temp.code(0,'Stale')$$,'40001',NULL,'old editor cannot start over after submission');
SELECT is(pg_temp.code(0,'Third','javascript',1)->>'source','Third','draft on latest submission');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
