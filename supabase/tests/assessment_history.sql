BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95900000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Course tests');
INSERT INTO institutions(id,name,organization_id,academic_time_zone)
 SELECT pg_temp.k(n),'Teaching '||n,pg_temp.k(1),'Asia/Kolkata' FROM generate_series(2,3) n;
INSERT INTO users(id,role,organization_id,institution_id,is_active,department_id)
 SELECT pg_temp.k(n),CASE WHEN n IN (10,11,12,19) THEN 'FACULTY' WHEN n=13 THEN 'HOD'
   ELSE 'STUDENT' END,pg_temp.k(1),pg_temp.k(CASE WHEN n=12 THEN 3 ELSE 2 END),n<>19,NULL
   FROM generate_series(10,19) n;
INSERT INTO departments(id,name,institution_id)
 SELECT pg_temp.k(n),'Department '||n,pg_temp.k(2) FROM generate_series(24,25) n;
UPDATE users SET department_id=pg_temp.k(25) WHERE id=pg_temp.k(13);
UPDATE users SET role='PROGRAM_HEAD' WHERE id=pg_temp.k(17);
UPDATE users SET role='HOD' WHERE id=pg_temp.k(18);
INSERT INTO programs(id,name,department_id,institution_id) VALUES(pg_temp.k(20),'Class',pg_temp.k(24),pg_temp.k(2));
INSERT INTO sections(id,name,institution_id,program_id,semester) SELECT
  pg_temp.k(n),'Group '||n,pg_temp.k(2),pg_temp.k(20),1 FROM generate_series(21,22) n;
INSERT INTO subjects(id,name,code,semester,institution_id,program_id)
 VALUES(pg_temp.k(23),'Drawing','DRAW',1,pg_temp.k(2),pg_temp.k(20));
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id) SELECT
  pg_temp.k(n),pg_temp.k(2),pg_temp.k(CASE WHEN n=11 THEN 22 ELSE 21 END),pg_temp.k(23)
  FROM unnest(ARRAY[10,11,19]) n;
INSERT INTO students(id,program_id,institution_id,section_id,semester)
 SELECT pg_temp.k(n),pg_temp.k(20),pg_temp.k(2),pg_temp.k(CASE WHEN n=15 THEN 22 ELSE 21 END),1
 FROM generate_series(14,16) n;
INSERT INTO assignments(id,title,faculty_id,subject_id,section_ids,max_score)
 SELECT pg_temp.k(n),'Study '||n,pg_temp.k(10),pg_temp.k(23),ARRAY[pg_temp.k(21)],100
 FROM generate_series(30,34) n;
UPDATE users SET department_id=pg_temp.k(24) WHERE id=pg_temp.k(18);
UPDATE assignments SET due_at=now()-interval '2 minutes' WHERE id=pg_temp.k(32);
UPDATE assignments SET type='Quiz',questions='[{"q":"Choose a vowel","options":["B","A"],"answer":1}]'
 WHERE id=pg_temp.k(33);
UPDATE assignments SET type='Material' WHERE id=pg_temp.k(34);
INSERT INTO grade_columns(id,subject_id,created_by,title,max_score)
 VALUES(pg_temp.k(40),pg_temp.k(23),pg_temp.k(10),'Presentation',20);
CREATE FUNCTION pg_temp.respond(n int,r int,body text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.submit_coursework(pg_temp.k(n),pg_temp.k(23),r,body,'text')
$$;
CREATE FUNCTION pg_temp.change(seq int,version int,act text,mark numeric DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('kind','submission','target_id',current_setting('test.work'),
    'student_id',pg_temp.k(14),'work_revision',version,'expected',seq,'action',act) ||
    CASE WHEN mark IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('score',mark,'feedback','Notes '||mark) END
$$;
CREATE FUNCTION pg_temp.save(seq int,version int,act text,mark numeric DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.change_academic_results(jsonb_build_array(pg_temp.change(seq,version,act,mark)))
$$;
CREATE FUNCTION pg_temp.versions() RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.submission_versions(current_setting('test.work')::uuid)
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(15)::text,true);
SELECT throws_ok($$SELECT pg_temp.respond(30,0,'Wrong section')$$,'42501',NULL,'no submission for an unrelated section');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(14)::text,true);
SELECT throws_ok($$SELECT pg_temp.respond(34,0,'Resource')$$,'42501',NULL,'no answer on material');
SELECT throws_ok($$SELECT pg_temp.respond(32,0,'Late')$$,'23514',NULL,'late response refused');
SELECT throws_ok($$SELECT pg_temp.respond(30,0,'   ')$$,'23514',NULL,'empty response refused');
SELECT set_config('test.work',pg_temp.respond(30,0,'First')->>'id',true);
SELECT ok((SELECT published_revision IS NULL FROM submissions WHERE id=current_setting('test.work')::uuid),'no publication on submit');
SELECT is(jsonb_array_length(pg_temp.versions()),1,'initial submission version');
SELECT throws_ok($$SELECT pg_temp.respond(30,0,'Second')$$,'23505',NULL,'duplicate insert rejected');
SELECT throws_ok($$SELECT pg_temp.respond(30,1,'First')$$,'23514',NULL,'duplicate response rejected');
SELECT throws_ok($$UPDATE submissions SET code_content='replacement'$$,'42501',NULL,'direct edits unavailable');
SELECT throws_ok($$SELECT pg_temp.respond(30,5,'Stale')$$,'40001',NULL,'stale response refused');
SELECT throws_ok($$SELECT pg_temp.save(0,1,'draft',10)$$,'42501',NULL,'cannot self-assess');
SELECT throws_ok('SELECT * FROM skillarc_private.result_events','42501',NULL,'drafts not readable');
SELECT throws_ok('SELECT * FROM skillarc_private.work_versions','42501',NULL,'all versions not readable');
SELECT throws_ok($$SELECT public.submit_coursework(pg_temp.k(33),pg_temp.k(23),0,NULL,NULL,NULL,'[2]')$$,
  '23514',NULL,'out of range quiz refused');
SELECT lives_ok($$SELECT public.submit_coursework(pg_temp.k(33),pg_temp.k(23),0,NULL,NULL,NULL,'[1]')$$,
  'validated quiz response');
SELECT throws_ok($$SELECT public.submit_coursework(pg_temp.k(33),pg_temp.k(23),1,NULL,NULL,NULL,'[0]')$$,
  '23514',NULL,'no quiz resubmission');
SELECT is((SELECT count(*)::int FROM submissions WHERE grade IS NOT NULL OR feedback IS NOT NULL),0,'auto-score not exposed');
SELECT is(academic_result_history(pg_temp.k(23)),'[]'::jsonb,'no private feedback for learner');

SELECT set_config('request.jwt.claim.sub',pg_temp.k(12)::text,true);
SELECT throws_ok($$SELECT pg_temp.save(0,1,'draft',72)$$,'42501',NULL,'cross-institution grader denied');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(17)::text,true);
SELECT throws_ok($$SELECT pg_temp.save(0,1,'draft',72)$$,'42501',NULL,'program head without teaching cannot mark');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(18)::text,true);
SELECT throws_ok($$SELECT pg_temp.save(0,1,'draft',72)$$,'42501',NULL,'department oversight cannot mark');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(19)::text,true);
SELECT throws_ok($$SELECT pg_temp.save(0,1,'draft',72)$$,'42501',NULL,'inactive instructor denied');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(11)::text,true);
SELECT throws_ok($$SELECT pg_temp.save(0,1,'draft',72)$$,'42501',NULL,'second teacher cannot mark');
SELECT is(pg_temp.versions(),'[]'::jsonb,'unassigned teacher cannot see versions');
SELECT is(academic_result_history(pg_temp.k(23)),'[]'::jsonb,'no answer details for another section');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT is((academic_result_history(pg_temp.k(23))->0->>'score')::numeric,100::numeric,'auto-score in instructor history');
SELECT throws_ok($$SELECT pg_temp.save(0,1,'publish')$$,'23514',NULL,'no release without a draft');
SELECT throws_ok($$SELECT pg_temp.save(0,1,'draft',101)$$,'22023',NULL,'maximum enforced');
SELECT is(pg_temp.save(0,1,'draft',72)->0->>'action','draft','save first draft');
SELECT throws_ok($$SELECT pg_temp.save(0,1,'draft',78)$$,'40001',NULL,'cannot overwrite newer result');
SELECT is((SELECT grade FROM submissions WHERE id=current_setting('test.work')::uuid),NULL::numeric,'without publication old visible column is blank');
SELECT is(pg_temp.save(1,1,'publish')->0->>'sequence','2','publication recorded');
SELECT throws_ok($$SELECT pg_temp.save(2,1,'publish')$$,'23514',NULL,'duplicate release denied');
SELECT is(pg_temp.save(2,1,'draft',82)->0->>'sequence','3','revised draft');
SELECT throws_ok($$UPDATE assignments SET max_score=60 WHERE id=pg_temp.k(30)$$,'23514',NULL,'cannot rescale after submission');
SELECT throws_ok($$UPDATE assignments SET questions='[]' WHERE id=pg_temp.k(33)$$,'23514',NULL,'cannot silently regrade a quiz');
SELECT lives_ok($$INSERT INTO grade_entries(student_id,column_id,score,graded_by)
  VALUES(pg_temp.k(14),pg_temp.k(40),0,pg_temp.k(10))$$,'legacy insert remains a draft');
SELECT is((SELECT score FROM grade_entries WHERE column_id=pg_temp.k(40)),NULL::numeric,'protected custom draft');
SELECT throws_ok('DELETE FROM grade_entries','42501',NULL,'cannot delete ledger history');
SELECT throws_ok($$UPDATE grade_columns SET max_score=100 WHERE id=pg_temp.k(40)$$,'23514',NULL,'no gradebook rescale');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(14)::text,true);
SELECT is((SELECT grade FROM submissions WHERE id=current_setting('test.work')::uuid),72::numeric,'old publication remains');
SELECT is((SELECT feedback FROM submissions WHERE id=current_setting('test.work')::uuid),'Notes 72','feedback remains paired');
SELECT is((SELECT count(*)::int FROM grade_entries WHERE column_id=pg_temp.k(40)),0,'unpublished column entry hidden');
SELECT is(pg_temp.respond(30,1,'Second')->>'revision','2','eligible resubmission');
SELECT is((SELECT published_revision FROM submissions WHERE id=current_setting('test.work')::uuid),1,'earlier work still authoritative');
SELECT throws_ok($$UPDATE submissions SET published_revision=2$$,'42501',NULL,'cannot change publication version directly');
SELECT is(pg_temp.versions()->1->>'code_content','First','earlier version retained');
SELECT is((SELECT grade FROM submissions WHERE id=current_setting('test.work')::uuid),72::numeric,'resubmission cannot change public result');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT throws_ok($$SELECT pg_temp.save(3,1,'publish')$$,'40001',NULL,'stale work version rejected');
SELECT throws_ok($$SELECT pg_temp.save(3,2,'publish')$$,'23514',NULL,'previous draft does not apply to different work');
SELECT is(pg_temp.save(3,2,'draft',91)->0->>'sequence','4','grade current work');
SELECT is(pg_temp.save(4,2,'publish')->0->>'sequence','5','republish current work');
SELECT is((SELECT grade FROM submissions WHERE id=current_setting('test.work')::uuid),91::numeric,'publication visible');
SELECT is((SELECT published_revision FROM submissions WHERE id=current_setting('test.work')::uuid),2,'new version released');
SELECT is(pg_temp.save(5,2,'unpublish')->0->>'sequence','6','explicit withdrawal');
SELECT is((SELECT grade FROM submissions WHERE id=current_setting('test.work')::uuid),NULL::numeric,'score withdrawn');
SELECT is((SELECT feedback FROM submissions WHERE id=current_setting('test.work')::uuid),NULL::text,'feedback withdrawn');
SELECT ok((SELECT published_revision IS NULL FROM submissions WHERE id=current_setting('test.work')::uuid),'publication version cleared');
SELECT is(jsonb_array_length(academic_result_history(pg_temp.k(23))),8,'six assignment events, a quiz and a custom entry');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id)
 SELECT pg_temp.k(n),pg_temp.k(2),pg_temp.k(21),pg_temp.k(23)
 FROM unnest(ARRAY[17,18]) n;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(17)::text,true);
SELECT is(pg_temp.save(6,2,'draft',73)->0->>'sequence','7','separately teaching program head may grade');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(18)::text,true);
SELECT is(pg_temp.save(7,2,'publish')->0->>'sequence','8','separately teaching department head may publish');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
DELETE FROM faculty_subjects WHERE faculty_id=pg_temp.k(10);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT is(academic_result_history(pg_temp.k(23)),'[]'::jsonb,'revoked teacher cannot see earlier drafts');
SELECT throws_ok($$SELECT pg_temp.save(8,2,'unpublish')$$,'42501',NULL,'revoked teacher cannot publish');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
