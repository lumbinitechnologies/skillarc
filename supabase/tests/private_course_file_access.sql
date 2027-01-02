BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95900000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Private file test');
INSERT INTO institutions(id,name,organization_id,academic_time_zone) VALUES
  (pg_temp.k(2),'Sydney',pg_temp.k(1),'Australia/Sydney'),(pg_temp.k(3),'Other',pg_temp.k(1),'UTC');
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(4),'Department',pg_temp.k(2));
INSERT INTO programs(id,name,institution_id,department_id) VALUES(pg_temp.k(5),'Program',pg_temp.k(2),pg_temp.k(4));
INSERT INTO sections(id,name,semester,institution_id,program_id) VALUES
 (pg_temp.k(6),'A',1,pg_temp.k(2),pg_temp.k(5)),(pg_temp.k(7),'B',1,pg_temp.k(2),pg_temp.k(5));
INSERT INTO users(id,role,organization_id,institution_id,is_active) VALUES
 (pg_temp.k(8),'STUDENT',pg_temp.k(1),pg_temp.k(2),true),
 (pg_temp.k(9),'STUDENT',pg_temp.k(1),pg_temp.k(2),true),
 (pg_temp.k(10),'FACULTY',pg_temp.k(1),pg_temp.k(2),true);
INSERT INTO students(id,institution_id,program_id,section_id,semester) VALUES
 (pg_temp.k(8),pg_temp.k(2),pg_temp.k(5),pg_temp.k(6),1),
 (pg_temp.k(9),pg_temp.k(2),pg_temp.k(5),pg_temp.k(7),1);
INSERT INTO subjects(id,institution_id,program_id,name,code,semester)
 VALUES(pg_temp.k(11),pg_temp.k(2),pg_temp.k(5),'Subject','PFA',1);
INSERT INTO faculty_subjects(institution_id,faculty_id,subject_id,section_id)
 VALUES(pg_temp.k(2),pg_temp.k(10),pg_temp.k(11),pg_temp.k(6));
INSERT INTO enrolments(id,student_id,institution_id,program_id,section_id,status,started_at,ended_at)
 VALUES(pg_temp.k(12),pg_temp.k(8),pg_temp.k(2),pg_temp.k(5),pg_temp.k(6),'ACTIVE','2027-01-02','2027-01-03');
INSERT INTO enrolment_units(enrolment_id,subject_id,status,planned_start,planned_end)
 VALUES(pg_temp.k(12),pg_temp.k(11),'ACTIVE','2027-01-02','2027-01-03');
CREATE FUNCTION pg_temp.member_at(instant timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT skillarc_private.course_member_on(pg_temp.k(8),pg_temp.k(11),ARRAY[pg_temp.k(6)],
   (instant AT TIME ZONE 'Australia/Sydney')::date)
$$;
SELECT ok(NOT pg_temp.member_at('2027-01-01 12:59:59+00'),'before Sydney start midnight denied');
SELECT ok(pg_temp.member_at('2027-01-01 13:00:00+00'),'Sydney start date inclusive');
SELECT ok(pg_temp.member_at('2027-01-03 12:59:59+00'),'Sydney end date inclusive');
SELECT ok(NOT pg_temp.member_at('2027-01-03 13:00:00+00'),'after Sydney end midnight denied');
UPDATE enrolment_units SET status='PLANNED' WHERE enrolment_id=pg_temp.k(12);
SELECT ok(NOT pg_temp.member_at('2027-01-01 13:00:00+00'),'planned unit does not grant access');
UPDATE enrolment_units SET status='ACTIVE' WHERE enrolment_id=pg_temp.k(12);
UPDATE students SET withdrawn_on='2027-01-02' WHERE id=pg_temp.k(8);
SELECT ok(NOT pg_temp.member_at('2027-01-01 13:00:00+00'),'withdrawn learner denied');
UPDATE students SET withdrawn_on=NULL WHERE id=pg_temp.k(8);
UPDATE enrolments SET started_at=current_date-10,ended_at=current_date+10 WHERE id=pg_temp.k(12);
UPDATE enrolment_units SET planned_start=current_date-10,planned_end=current_date+10 WHERE enrolment_id=pg_temp.k(12);
SELECT is((SELECT count(*)::int FROM private_file_student_sections(pg_temp.k(8),pg_temp.k(2),pg_temp.k(11),ARRAY[pg_temp.k(6)])),1,'service resolves eligible section');
SELECT is((SELECT count(*)::int FROM private_file_student_sections(pg_temp.k(8),pg_temp.k(2),pg_temp.k(11),ARRAY[pg_temp.k(7)])),0,'other section denied');
SELECT is((SELECT count(*)::int FROM private_file_student_sections(pg_temp.k(8),pg_temp.k(3),pg_temp.k(11),NULL)),0,'other institution denied');
-- A former placement with no formal enrolment is evaluated on the requested
-- academic date using the same placement event rule as the course page.
INSERT INTO student_placement_events(student_id,institution_id,actor_id,action,revision,request_id,effective_on,created_at,previous_state,resulting_state)
 VALUES(pg_temp.k(9),pg_temp.k(2),pg_temp.k(10),'TRANSFER',1,pg_temp.k(13),'2027-01-03',now(),
   jsonb_build_object('section_id',pg_temp.k(6),'program_id',pg_temp.k(5),'status','PLACED'),
   jsonb_build_object('section_id',pg_temp.k(7),'program_id',pg_temp.k(5),'status','PLACED'));
SELECT ok(skillarc_private.course_member_on(pg_temp.k(9),pg_temp.k(11),ARRAY[pg_temp.k(6)],'2027-01-02'),'historical section before transition');
SELECT ok(NOT skillarc_private.course_member_on(pg_temp.k(9),pg_temp.k(11),ARRAY[pg_temp.k(6)],'2027-01-03'),'former section denied on transition');
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT * FROM public.private_file_student_sections(pg_temp.k(8),pg_temp.k(2),pg_temp.k(11),NULL)','42501',NULL,'browser cannot call service-only section resolver');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
