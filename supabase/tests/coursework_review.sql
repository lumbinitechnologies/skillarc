BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.q(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95930000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.q(1),'Comparison fixtures');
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
INSERT INTO assignments(id,title,faculty_id,subject_id,section_ids,max_score,type)
  VALUES(pg_temp.q(11),'Bearings',pg_temp.q(3),pg_temp.q(10),ARRAY[pg_temp.q(9)],100,'Assignment');
INSERT INTO submissions(id,assignment_id,student_id,code_content,language)
  SELECT pg_temp.q(n+10),pg_temp.q(11),pg_temp.q(n),'Follow the ridge','text'
    FROM generate_series(4,6) n;
INSERT INTO submission_verifications(submission_id) VALUES(pg_temp.q(14));
CREATE FUNCTION pg_temp.review(actor int DEFAULT 3,v int DEFAULT 1)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.course_comparison(pg_temp.q(actor),pg_temp.q(14),v)
$$;
CREATE FUNCTION pg_temp.save(rate int DEFAULT 95,n int DEFAULT 1)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.course_comparison(pg_temp.q(3),pg_temp.q(14),1,current_setting('test.snapshot'),rate,n)
$$;
CREATE FUNCTION pg_temp.visible() RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::int FROM public.my_course_comparisons(ARRAY[pg_temp.q(14)])
$$;
SELECT throws_ok('SELECT pg_temp.review()','42501',NULL,'disabled by default');
UPDATE organizations SET features=ARRAY['ai_evaluation'] WHERE id=pg_temp.q(1);
SELECT throws_ok('SELECT pg_temp.review()','42501',NULL,'AI flag does not license comparison');
UPDATE organizations SET features=ARRAY['plagiarism'] WHERE id=pg_temp.q(1);
SET LOCAL ROLE service_role;
SELECT is(jsonb_array_length(pg_temp.review()->'members'),2,'current students only');
SELECT ok(NOT (pg_temp.review()->>'ai')::boolean,'no implied AI opt-in');
SELECT ok(pg_temp.review()::text NOT LIKE '%ridge%','input list excludes response text');
SELECT throws_ok('SELECT pg_temp.review(4)','42501',NULL,'a student cannot compare');
SELECT throws_ok('SELECT pg_temp.review(3,2)','40001',NULL,'stale submission');
SELECT set_config('test.snapshot',pg_temp.review()->>'key',true);
SELECT throws_ok('SELECT pg_temp.save(-1)','23514',NULL,'no negative sentinel for empty input');
SELECT throws_ok('SELECT pg_temp.save(101)','23514',NULL,'no out of range scores');
SELECT throws_ok('SELECT pg_temp.save(0,0)','23514',NULL,'no readable peers');
SELECT throws_ok('SELECT pg_temp.save(50,2)','23514',NULL,'do not count self');
SELECT is((pg_temp.save()->>'rate')::int,95,'record within bounds');
SELECT is((pg_temp.save()->>'rate')::int,95,'idempotent save');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM submission_verifications WHERE comparison_key IS NOT NULL),1,'single new record');
SELECT is((SELECT count(*)::int FROM submission_verifications WHERE revision IS NULL),1,'retain legacy evidence');
SELECT is((SELECT count(*)::int FROM submission_verifications WHERE ai_probability IS NULL AND checked_by=pg_temp.q(3)),1,'record actor with no unproven AI estimate');
SELECT is((SELECT count(*)::int FROM submissions WHERE grade IS NOT NULL),0,'no marks changed');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.q(3)::text,true);
SELECT is(pg_temp.visible(),1,'assigned reviewer sees only the current comparison');
SELECT throws_ok('SELECT * FROM submission_verifications','42501',NULL,'raw history unavailable');
SELECT throws_ok('SELECT pg_temp.save(0)','42501',NULL,'a direct client cannot fabricate results');
SELECT throws_ok('SELECT pg_temp.review()','42501',NULL,'direct callers cannot read the membership index');
SELECT set_config('request.jwt.claim.sub',pg_temp.q(4)::text,true);
SELECT is(pg_temp.visible(),0,'students do not see verification records');
SELECT set_config('request.jwt.claim.sub',pg_temp.q(3)::text,true);
RESET ROLE;
UPDATE users SET is_active=false WHERE id=pg_temp.q(5);
SELECT is(pg_temp.visible(),0,'changed membership invalidates old result');
SELECT throws_ok('SELECT pg_temp.save()','40001',NULL,'changed comparison input while processing');
UPDATE users SET is_active=true WHERE id=pg_temp.q(5);
UPDATE organizations SET features='{}' WHERE id=pg_temp.q(1);
SELECT is(pg_temp.visible(),0,'removing the flag hides earlier comparisons');
SELECT throws_ok('SELECT pg_temp.save()','42501',NULL,'permission checked on save');
UPDATE organizations SET features=ARRAY['plagiarism'] WHERE id=pg_temp.q(1);
SELECT is(pg_temp.visible(),1,'same authorized cohort');
DELETE FROM faculty_subjects WHERE faculty_id=pg_temp.q(3);
SELECT is(pg_temp.visible(),0,'revocation of teaching duties');
SELECT throws_ok('SELECT pg_temp.save()','42501',NULL,'revoked teacher cannot save');
SET LOCAL ROLE anon;
SELECT throws_ok('SELECT pg_temp.visible()','42501',NULL,'anonymous result reads denied');
SELECT throws_ok('SELECT pg_temp.review()','42501',NULL,'anonymous inputs denied');
RESET ROLE;
UPDATE users SET role='PROGRAM_HEAD',department_id=pg_temp.q(7) WHERE id=pg_temp.q(3);
CREATE FUNCTION pg_temp.author(n int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO public.assignments(id,subject_id,section_ids,faculty_id,title,description,type)
  VALUES(pg_temp.q(n),pg_temp.q(10),ARRAY[pg_temp.q(9)],pg_temp.q(3),'Classwork','Label the lines.','Assignment')
$$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.q(3)::text,true);
SELECT throws_ok('SELECT pg_temp.author(20)','42501',NULL,'head role alone cannot author');
RESET ROLE;
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id)
 VALUES(pg_temp.q(3),pg_temp.q(2),pg_temp.q(9),pg_temp.q(10));
SET LOCAL ROLE authenticated;
SELECT ok(public.has_assigned_teaching_class(),'separate program head teaching assignment');
SELECT lives_ok($$INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES
  ('assignments','faculty-'||pg_temp.q(3)::text||'/work.txt',pg_temp.q(3)::text)$$,'active teaching head private upload');
SELECT throws_ok($$INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES
  ('assignments','faculty-'||pg_temp.q(4)::text||'/work.txt',pg_temp.q(3)::text)$$,
  '42501',NULL,'no upload to another instructor folder');
SELECT lives_ok('SELECT pg_temp.author(20)','assigned program head authors own work');
SELECT is((SELECT count(*)::int FROM public.assignments WHERE id=pg_temp.q(20)),1,'assigned program head sees authored work');
RESET ROLE;
UPDATE users SET role='HOD' WHERE id=pg_temp.q(3);
SET LOCAL ROLE authenticated;
SELECT lives_ok('SELECT pg_temp.author(21)','department head teaching their class');
RESET ROLE;
DELETE FROM faculty_subjects WHERE faculty_id=pg_temp.q(3);
SET LOCAL ROLE authenticated;
SELECT is(public.has_assigned_teaching_class(),false,'department title alone cannot upload');
SELECT throws_ok($$INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES
  ('assignments','faculty-'||pg_temp.q(3)::text||'/unassigned.txt',pg_temp.q(3)::text)$$,
  '42501',NULL,'revoked teaching duties prevent upload');
SELECT throws_ok('SELECT pg_temp.author(22)','42501',NULL,'oversight alone cannot author');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
