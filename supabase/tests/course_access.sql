BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95800000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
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
INSERT INTO assignments(id,title,faculty_id,subject_id,section_ids)
 VALUES(pg_temp.k(31),'Archive',pg_temp.k(10),pg_temp.k(23),ARRAY[pg_temp.k(21)]);
INSERT INTO submissions(id,assignment_id,student_id,status) VALUES(pg_temp.k(32),pg_temp.k(31),pg_temp.k(14),'pending');
CREATE FUNCTION pg_temp.issue(n int,sections uuid[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.course_stream(pg_temp.k(n),pg_temp.k(23),'post',NULL,sections,'Field notes','Outdoor')
$$;
SELECT is(pg_temp.issue(10,'{}'),NULL::jsonb,'no audience is not a broadcast');
SELECT is(pg_temp.issue(10,ARRAY[pg_temp.k(21),pg_temp.k(22)]),NULL::jsonb,'all target sections must match');
SELECT is(pg_temp.issue(14,ARRAY[pg_temp.k(21)]),NULL::jsonb,'student cannot post');
SELECT is(pg_temp.issue(12,ARRAY[pg_temp.k(21)]),NULL::jsonb,'another institution cannot post');
SELECT is(pg_temp.issue(19,ARRAY[pg_temp.k(21)]),NULL::jsonb,'inactive teacher cannot post');
SELECT is(jsonb_array_length(pg_temp.issue(10,ARRAY[pg_temp.k(21)])),1,'assigned teacher can post');
CREATE FUNCTION pg_temp.notice() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM public.subject_announcements WHERE subject_id=pg_temp.k(23)
$$;
SELECT is(jsonb_array_length(course_stream(pg_temp.k(14),pg_temp.k(23),'read')),1,'eligible student sees post');
SELECT is(course_stream(pg_temp.k(15),pg_temp.k(23),'read'),'[]'::jsonb,'same course other section denied');
SELECT is(course_stream(pg_temp.k(11),pg_temp.k(23),'read'),'[]'::jsonb,'other teacher denied');
SELECT is(course_stream(pg_temp.k(13),pg_temp.k(23),'read'),'[]'::jsonb,'other department denied');
SELECT is(course_stream(pg_temp.k(14),pg_temp.k(24),'reply',pg_temp.notice(),NULL,NULL,'test'),NULL::jsonb,'wrong subject denied');
SELECT is(course_stream(pg_temp.k(15),pg_temp.k(23),'reply',pg_temp.notice(),NULL,NULL,'test'),NULL::jsonb,'wrong section denied');
SELECT is(course_stream(pg_temp.k(14),pg_temp.k(23),'reply',pg_temp.notice(),NULL,NULL,'test')->>'author_id',
  pg_temp.k(14)::text,'reply uses verified identity');
SELECT is(course_stream(pg_temp.k(11),pg_temp.k(23),'remove',pg_temp.notice()),NULL::jsonb,'another teacher cannot delete');
SELECT is((SELECT count(*)::int FROM announcement_replies),1,'denied removal preserves replies');
SELECT is((SELECT count(*)::int FROM course_notification_recipients(pg_temp.k(23),ARRAY[pg_temp.k(21)])),2,'scoped notifications only');
INSERT INTO users(id,role,organization_id,institution_id,is_active)
 SELECT pg_temp.k(n),CASE WHEN n=43 THEN 'FACULTY' ELSE 'PARENT' END,pg_temp.k(1),
   pg_temp.k(CASE WHEN n=42 THEN 3 ELSE 2 END),n<>41 FROM generate_series(40,44) n;
INSERT INTO parent_student_relations(parent_id,student_id,relationship)
 SELECT pg_temp.k(n),pg_temp.k(CASE WHEN n=44 THEN 15 ELSE 14 END),'Guardian'
 FROM generate_series(40,44) n;
INSERT INTO parent_student_relations(parent_id,student_id,relationship)
 VALUES(pg_temp.k(40),pg_temp.k(16),'Guardian');
SELECT is((SELECT array_agg(id) FROM course_notification_guardians(pg_temp.k(31))),
  ARRAY[pg_temp.k(40)],'only one active same-campus guardian of a target learner, excluding inactive, foreign, role-changed and neighboring links');
UPDATE users SET is_active=false WHERE id=pg_temp.k(40);
SELECT is((SELECT count(*)::int FROM course_notification_guardians(pg_temp.k(31))),0,'revocation suppresses future parent delivery');
SELECT ok(NOT has_function_privilege('authenticated','public.course_notification_guardians(uuid)','EXECUTE'),
  'only server can resolve notification recipients');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(11)::text,true);
SELECT is((SELECT count(*)::int FROM assignments WHERE id=pg_temp.k(31)),0,'teacher in second section cannot read material');
SELECT is((SELECT count(*)::int FROM submissions WHERE id=pg_temp.k(32)),0,'teacher in second section cannot see answers');
SELECT throws_ok('SELECT course_stream(pg_temp.k(14),pg_temp.k(23),''read'')','42501',NULL,'server-only operation');
SELECT throws_ok('SELECT * FROM private_file_tickets','42501',NULL,'tickets not readable');
SELECT throws_ok('SELECT * FROM course_file_checks','42501',NULL,'cannot read verification records');
SELECT throws_ok('SELECT * FROM subject_announcements','42501',NULL,'no new browser grants for posts');
SELECT throws_ok('SELECT * FROM announcement_replies','42501',NULL,'no new browser grants for replies');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
SELECT is((SELECT count(*)::int FROM assignments WHERE id=pg_temp.k(31)),0,'HOD in another department cannot see worksheet');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT is((SELECT count(*)::int FROM assignments WHERE id=pg_temp.k(31)),1,'assigned teacher retains access');
SELECT throws_ok($$UPDATE assignments SET files=ARRAY['storage://assignments/invalid'] WHERE id=pg_temp.k(31)$$,
  '42501',NULL,'unverified storage references rejected');
SELECT throws_ok('DELETE FROM assignments WHERE id=pg_temp.k(31)','23503',NULL,'submitted work cannot be removed');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
DELETE FROM faculty_subjects WHERE faculty_id=pg_temp.k(10);
SELECT is(course_stream(pg_temp.k(10),pg_temp.k(23),'remove',pg_temp.notice()),NULL::jsonb,'revoked teaching rights');
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id)
 VALUES(pg_temp.k(10),pg_temp.k(2),pg_temp.k(21),pg_temp.k(23));
SELECT isnt(course_stream(pg_temp.k(10),pg_temp.k(23),'remove',pg_temp.notice()),NULL::jsonb,'author can remove');
SELECT is((SELECT count(*)::int FROM announcement_replies),0,'replies removed with post');
SELECT is((SELECT count(*)::int FROM submissions WHERE id=pg_temp.k(32)),1,'submitted work preserved');
SELECT * FROM finish();
ROLLBACK;
