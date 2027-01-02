BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95460000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.sign_in(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',pg_temp.k(n)::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.k(n),'role','authenticated')::text,true);
END $$;

INSERT INTO organizations(id,name,features) VALUES(pg_temp.k(1),'Teaching test',ARRAY['video_call']);
INSERT INTO institutions(id,name,organization_id) VALUES(pg_temp.k(2),'Campus',pg_temp.k(1));
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(3),'Department',pg_temp.k(2));
INSERT INTO programs(id,name,institution_id,department_id) VALUES(pg_temp.k(4),'Program',pg_temp.k(2),pg_temp.k(3));
INSERT INTO sections(id,name,institution_id,program_id,semester) VALUES
 (pg_temp.k(5),'Explicit class',pg_temp.k(2),pg_temp.k(4),1),
 (pg_temp.k(6),'Timetabled class',pg_temp.k(2),pg_temp.k(4),1);
INSERT INTO subjects(id,name,code,institution_id,program_id,semester)
 VALUES(pg_temp.k(7),'Shared subject','SH-1',pg_temp.k(2),pg_temp.k(4),1);
INSERT INTO users(id,role,institution_id,organization_id,department_id,is_active)
 SELECT pg_temp.k(n),CASE WHEN n=8 THEN 'FACULTY' WHEN n=9 THEN 'PROGRAM_HEAD' ELSE 'STUDENT' END,
   pg_temp.k(2),pg_temp.k(1),pg_temp.k(3),true FROM generate_series(8,11) n;
INSERT INTO students(id,institution_id,program_id,section_id,semester) VALUES
 (pg_temp.k(10),pg_temp.k(2),pg_temp.k(4),pg_temp.k(5),1),
 (pg_temp.k(11),pg_temp.k(2),pg_temp.k(4),pg_temp.k(6),1);
INSERT INTO faculty_subjects(id,institution_id,faculty_id,subject_id,section_id,semester) VALUES
 (pg_temp.k(12),pg_temp.k(2),pg_temp.k(8),pg_temp.k(7),pg_temp.k(5),1),
 (pg_temp.k(13),pg_temp.k(2),pg_temp.k(9),pg_temp.k(7),NULL,1);
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester)
 VALUES(pg_temp.k(14),pg_temp.k(2),pg_temp.k(6),pg_temp.k(7),pg_temp.k(9),'Monday',1,1);
INSERT INTO program_head_assignments(head_id,program_id,institution_id)
 VALUES(pg_temp.k(9),pg_temp.k(4),pg_temp.k(2));
INSERT INTO attendance_sessions(id,subject_id,faculty_id,section_id,attendance_date,period)
 VALUES(pg_temp.k(15),pg_temp.k(7),pg_temp.k(8),pg_temp.k(5),current_date,1),
       (pg_temp.k(16),pg_temp.k(7),pg_temp.k(9),pg_temp.k(6),current_date,1);
INSERT INTO attendance_records(session_id,student_id,status)
 VALUES(pg_temp.k(15),pg_temp.k(10),'PRESENT'),(pg_temp.k(16),pg_temp.k(11),'ABSENT');

CREATE FUNCTION pg_temp.duties(person int,cohort int,learner int) RETURNS boolean[]
LANGUAGE sql STABLE AS $$
 SELECT ARRAY[
   skillarc_private.teaches_sections(pg_temp.k(7),ARRAY[pg_temp.k(cohort)]),
   skillarc_private.stream_access(pg_temp.k(person),pg_temp.k(7),ARRAY[pg_temp.k(cohort)],true),
   skillarc_private.attendance_access(pg_temp.k(person),pg_temp.k(cohort),pg_temp.k(7),true),
   skillarc_private.classroom_access(pg_temp.k(2),pg_temp.k(7),pg_temp.k(cohort),pg_temp.k(person),false),
   skillarc_private.may_assess(pg_temp.k(learner),pg_temp.k(7),ARRAY[pg_temp.k(cohort)])
 ]
$$;
SELECT pg_temp.sign_in(8);
SELECT is(pg_temp.duties(8,5,10),ARRAY[true,true,true,true,true],'explicit section authorizes the corresponding teaching duties');
SELECT is(pg_temp.duties(8,6,11),ARRAY[false,false,false,false,false],'explicit assignment grants no rights over the other class');
SELECT is(jsonb_array_length(public.my_project_classes()),1,'only the explicit class is available for project creation');
SELECT pg_temp.sign_in(9);
SELECT is(pg_temp.duties(9,5,10),ARRAY[false,false,false,false,false],'program oversight does not grant teaching rights');
SELECT is(pg_temp.duties(9,6,11),ARRAY[true,true,true,true,true],'sectionless assignment plus matching timetable grants teaching rights');
SELECT is(jsonb_array_length(public.my_project_classes()),1,'only the timetabled class is available for project creation');
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claims','{}',true);
DELETE FROM program_head_assignments WHERE head_id=pg_temp.k(9);
SELECT pg_temp.sign_in(9);
SELECT is(pg_temp.duties(9,6,11),ARRAY[true,true,true,true,true],'revoking oversight does not revoke independent teaching');
SET LOCAL ROLE authenticated;
SELECT is((SELECT array_agg(id ORDER BY id) FROM sections),ARRAY[pg_temp.k(6)],
 'only the class actually taught survives loss of oversight');
SELECT is((SELECT array_agg(id ORDER BY id) FROM students),ARRAY[pg_temp.k(11)],
 'only the taught roster remains available to the program head');
SELECT is((SELECT array_agg(id ORDER BY id) FROM attendance_sessions),ARRAY[pg_temp.k(16)],
 'the taught register remains visible without the broader oversight assignment');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claims','{}',true);
DELETE FROM timetable_slots WHERE id=pg_temp.k(14);
SELECT pg_temp.sign_in(9);
SELECT is(pg_temp.duties(9,6,11),ARRAY[false,false,false,false,false],'revoking timetable duty removes sectionless teaching');
SELECT is(jsonb_array_length(public.my_project_classes()),0,'projects no longer offer the class');
SELECT pg_temp.sign_in(8);
SELECT is(pg_temp.duties(8,5,10),ARRAY[true,true,true,true,true],'unrelated timetable removal leaves an explicit assignment intact');
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claims','{}',true);
DELETE FROM faculty_subjects WHERE id=pg_temp.k(12);
SELECT pg_temp.sign_in(8);
SELECT is(pg_temp.duties(8,5,10),ARRAY[false,false,false,false,false],'revoking the explicit assignment removes class duties');
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claims','{}',true);
INSERT INTO faculty_subjects(id,institution_id,faculty_id,subject_id,section_id,semester)
 VALUES(pg_temp.k(12),pg_temp.k(2),pg_temp.k(8),pg_temp.k(7),NULL,1);
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester)
 VALUES(pg_temp.k(14),pg_temp.k(2),pg_temp.k(6),pg_temp.k(7),pg_temp.k(8),'Monday',1,1);
SET LOCAL ROLE authenticated;
SELECT pg_temp.sign_in(8);
SELECT is((SELECT array_agg(id ORDER BY id) FROM attendance_sessions),ARRAY[pg_temp.k(16)],
 'sectionless faculty may read only the timetabled register');
SELECT is((SELECT array_agg(student_id ORDER BY student_id) FROM attendance_records),ARRAY[pg_temp.k(11)],
 'direct mark queries follow the same teaching boundary');
SELECT is((SELECT array_agg(id ORDER BY id) FROM students),ARRAY[pg_temp.k(11)],
 'sectionless faculty have the timetabled course roster');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true);
SELECT set_config('request.jwt.claims','{}',true);
DELETE FROM timetable_slots WHERE id=pg_temp.k(14);
SET LOCAL ROLE authenticated;
SELECT pg_temp.sign_in(8);
SELECT is((SELECT count(*) FROM attendance_records),0::bigint,'timetable revocation ends direct register reads');
SELECT pg_temp.sign_in(11);
SELECT is((SELECT array_agg(status) FROM attendance_records),ARRAY['ABSENT'],
 'the student retains the historical attendance mark');
SELECT * FROM finish();
ROLLBACK;
