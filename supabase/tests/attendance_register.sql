BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95600000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Register checks');
INSERT INTO institutions(id,name,organization_id,academic_time_zone) SELECT
  pg_temp.k(n),'Campus '||n,pg_temp.k(1),'UTC' FROM generate_series(2,3) n;
INSERT INTO users(id,role,organization_id,institution_id,is_active)
 SELECT pg_temp.k(n),CASE WHEN n IN (10,11,12) THEN 'FACULTY' WHEN n IN (13,14) THEN 'INSTITUTION_ADMIN'
   WHEN n=18 THEN 'PARENT' ELSE 'STUDENT' END,
   pg_temp.k(1),pg_temp.k(CASE WHEN n=14 THEN 3 ELSE 2 END),true FROM generate_series(10,18) n;
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(19),'Testing',pg_temp.k(2));
INSERT INTO programs(id,name,department_id,institution_id) VALUES(pg_temp.k(20),'Class',pg_temp.k(19),pg_temp.k(2));
INSERT INTO sections(id,name,institution_id,program_id,semester) SELECT
  pg_temp.k(n),'Group '||n,pg_temp.k(2),pg_temp.k(20),1 FROM generate_series(21,22) n;
INSERT INTO subjects(id,name,code,semester,institution_id,program_id)
 VALUES(pg_temp.k(23),'Drawing','DRAW',1,pg_temp.k(2),pg_temp.k(20));
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id) SELECT
  pg_temp.k(n),pg_temp.k(2),pg_temp.k(21),pg_temp.k(23) FROM generate_series(10,11) n;
INSERT INTO students(id,institution_id,section_id,program_id,semester) SELECT
  pg_temp.k(n),pg_temp.k(2),pg_temp.k(CASE WHEN n<17 THEN 21 ELSE 22 END),pg_temp.k(20),1
  FROM generate_series(15,17) n;
INSERT INTO parent_student_relations(parent_id,student_id,relationship) VALUES(pg_temp.k(18),pg_temp.k(15),'guardian');

CREATE FUNCTION pg_temp.mark(student int, status text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(jsonb_build_object('student_id',pg_temp.k(student),'status',status))
$$;
CREATE FUNCTION pg_temp.record_marks(marks jsonb, rev integer, reason text, day date DEFAULT CURRENT_DATE)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.save_attendance_register(pg_temp.k(21),pg_temp.k(23),day,2,
    CASE WHEN rev>0 THEN current_setting('test.session')::uuid END,rev,reason,'Session notes',marks)
$$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(12)::text,true);
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'PRESENT'),0,NULL)$$,'42501',NULL,'unassigned teacher denied');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(17,'PRESENT'),0,NULL)$$,'23514',NULL,'wrong section');
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'INVALID'),0,NULL)$$,'22023',NULL,'unknown mark rejected');
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'PRESENT')||pg_temp.mark(15,'LATE'),0,NULL)$$,
 '22023',NULL,'duplicate student rejected');
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'PRESENT'),0,NULL,current_date+1)$$,
 '22008',NULL,'no marks for future class');
SELECT is((SELECT count(*)::int FROM attendance_sessions WHERE section_id=pg_temp.k(21)),0,'invalid input did not create a session');
SELECT set_config('test.session',pg_temp.record_marks(pg_temp.mark(15,'ABSENT')||pg_temp.mark(16,'LATE'),0,NULL)->>'id',true);
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'PRESENT'),0,NULL)$$,'40001',NULL,'stale empty register');
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'PRESENT'),1,E' \n\t ')$$,'22023',NULL,'explanation required');
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'ABSENT'),1,'unchanged')$$,'P0002',NULL,'no empty revisions');
SELECT throws_ok('DELETE FROM attendance_records','42501',NULL,'cannot erase marks directly');
SELECT throws_ok('UPDATE attendance_sessions SET period=3','42501',NULL,'cannot alter register directly');
SELECT throws_ok('SELECT * FROM attendance_revisions','42501',NULL,'no client access to private corrections');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(11)::text,true);
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'PRESENT'),1,'cover')$$,'42501',NULL,'co-teacher cannot sign correction');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(14)::text,true);
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'PRESENT'),1,'other campus')$$,'42501',NULL,'out of campus');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(15)::text,true);
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'PRESENT'),1,'own grade')$$,'42501',NULL,'no self-award');
SELECT is((SELECT count(*)::int FROM attendance_records WHERE student_id=pg_temp.k(16)),0,'no peer marks');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(18)::text,true);
SELECT is((SELECT count(*)::int FROM attendance_records WHERE student_id=pg_temp.k(16)),0,'linked parent sees no classmates');
SELECT is((SELECT status FROM attendance_records WHERE student_id=pg_temp.k(15)),'ABSENT','denials preserve original mark');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT is(pg_temp.record_marks(pg_temp.mark(15,'PRESENT'),1,'Confirmed')->>'revision','2','original teacher correction');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'LATE'),1,'stale')$$,'40001',NULL,'admin stale revision rejected');
SELECT is(pg_temp.record_marks(pg_temp.mark(15,'APPROVED_ABSENCE'),2,'Leave approved')->>'revision','3','campus admin correction');
RESET ROLE;
SELECT is((SELECT status FROM attendance_records WHERE student_id=pg_temp.k(16)),'LATE','other mark unchanged');
SELECT is((SELECT faculty_id FROM attendance_sessions WHERE id=current_setting('test.session')::uuid),pg_temp.k(10),'instructor unchanged');
SELECT is((SELECT count(*)::int FROM attendance_revisions WHERE session_id=current_setting('test.session')::uuid),3,'only committed changes audited');
SELECT is((SELECT actor_id FROM attendance_revisions WHERE revision=3),pg_temp.k(13),'real administrator recorded');
SELECT is((SELECT previous_state FROM attendance_revisions WHERE revision=3),
  (SELECT resulting_state FROM attendance_revisions WHERE revision=2),'audit chain');
SET LOCAL ROLE service_role;
SELECT throws_ok('DELETE FROM attendance_revisions','42501',NULL,'no service-role audit deletion');
SELECT throws_ok($$SELECT public.campus_attendance_summary(pg_temp.k(13),true)$$,'42501',NULL,
 'disabled interventions denies the direct advisory read');
SELECT throws_ok($$SELECT public.campus_attendance_summary(pg_temp.k(10),false)$$,'42501',NULL,
 'teacher cannot request campus-wide counts');
SELECT is((public.campus_attendance_summary(pg_temp.k(13),false)->0->>'approved_count')::int,1,
 'ordinary analytics still distinguish approved absences');
SELECT is((public.attendance_sheet(pg_temp.k(10),pg_temp.k(21),pg_temp.k(23),CURRENT_DATE,2)->>'advisories')::boolean,
 false,'no instructor advisory without flag');
RESET ROLE;
UPDATE organizations SET features=ARRAY['interventions'] WHERE id=pg_temp.k(1);
INSERT INTO attendance_sessions(id,subject_id,faculty_id,section_id,attendance_date,period)
 VALUES(pg_temp.k(51),pg_temp.k(23),pg_temp.k(10),pg_temp.k(21),CURRENT_DATE-1,2);
INSERT INTO attendance_records(session_id,student_id,status)
 VALUES(pg_temp.k(51),pg_temp.k(15),'ABSENT'),(pg_temp.k(51),pg_temp.k(16),'NOT_MARKED');
SET LOCAL ROLE service_role;
SELECT is((public.attendance_sheet(pg_temp.k(11),pg_temp.k(21),pg_temp.k(23),CURRENT_DATE,2)->>'canEdit')::boolean,
 false,'peer sees a read-only register');
SELECT is((public.attendance_sheet(pg_temp.k(10),pg_temp.k(21),pg_temp.k(23),CURRENT_DATE,2)->>'advisories')::boolean,
 true,'current setting read from database');
SELECT is(jsonb_array_length(public.campus_attendance_summary(pg_temp.k(13),true)),1,'unmarked class excluded');
SELECT is((public.campus_attendance_summary(pg_temp.k(13),true)->0->>'id')::uuid,pg_temp.k(15),'one advisory per student');
SELECT is(public.campus_attendance_summary(pg_temp.k(14),true),'[]'::jsonb,'other campus in enabled organization');
RESET ROLE;
UPDATE organizations SET features='{}' WHERE id=pg_temp.k(1);
SELECT throws_ok($$SELECT public.campus_attendance_summary(pg_temp.k(13),true)$$,'42501',NULL,
 'revoked feature removes monitoring immediately');
INSERT INTO attendance_sessions(id,subject_id,faculty_id,section_id,attendance_date,period)
 VALUES(pg_temp.k(55),pg_temp.k(23),pg_temp.k(10),pg_temp.k(21),CURRENT_DATE,2);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
SELECT throws_ok($$SELECT pg_temp.record_marks(pg_temp.mark(15,'LATE'),3,'correction')$$,'40001',NULL,
 'ambiguous earlier session is never silently overwritten');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM attendance_revisions WHERE session_id=current_setting('test.session')::uuid),3,
 'ambiguous session did not produce an audit record');
SELECT * FROM finish();
ROLLBACK;
