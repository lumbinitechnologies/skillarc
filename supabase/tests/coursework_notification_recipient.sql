BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT plan(6);
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('96560000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Notification organization');
INSERT INTO institutions(id,organization_id,name) VALUES(pg_temp.k(2),pg_temp.k(1),'Campus');
INSERT INTO departments(id,institution_id,name) VALUES(pg_temp.k(3),pg_temp.k(2),'Department');
INSERT INTO programs(id,institution_id,department_id,name) VALUES(pg_temp.k(4),pg_temp.k(2),pg_temp.k(3),'Program');
INSERT INTO sections(id,institution_id,program_id,semester,name) VALUES(pg_temp.k(5),pg_temp.k(2),pg_temp.k(4),1,'Section');
INSERT INTO subjects(id,institution_id,program_id,semester,name,code) VALUES(pg_temp.k(6),pg_temp.k(2),pg_temp.k(4),1,'Unit','NOTIF-TEST');
INSERT INTO users(id,organization_id,institution_id,department_id,role,name,is_active) VALUES
 (pg_temp.k(10),pg_temp.k(1),pg_temp.k(2),pg_temp.k(3),'STUDENT','Learner',true),
 (pg_temp.k(11),pg_temp.k(1),pg_temp.k(2),pg_temp.k(3),'FACULTY','Teacher',true),
 (pg_temp.k(12),pg_temp.k(1),pg_temp.k(2),pg_temp.k(3),'STUDENT','Other learner',true);
INSERT INTO students(id,institution_id,program_id,section_id,semester) VALUES(pg_temp.k(10),pg_temp.k(2),pg_temp.k(4),pg_temp.k(5),1);
INSERT INTO faculty_subjects(faculty_id,institution_id,subject_id,section_id,semester)
 VALUES(pg_temp.k(11),pg_temp.k(2),pg_temp.k(6),pg_temp.k(5),1);
INSERT INTO assignments(id,subject_id,faculty_id,section_ids,title)
 VALUES(pg_temp.k(20),pg_temp.k(6),pg_temp.k(11),ARRAY[pg_temp.k(5)],'Report');
INSERT INTO submissions(id,student_id,assignment_id) VALUES(pg_temp.k(21),pg_temp.k(10),pg_temp.k(20));
SET LOCAL ROLE service_role;
SELECT is(public.coursework_notification_recipient(pg_temp.k(10),pg_temp.k(21)),pg_temp.k(11),'teacher for the exact submitted class receives notice');
SELECT is(public.coursework_notification_recipient(pg_temp.k(12),pg_temp.k(21)),NULL::uuid,'another learner cannot trigger dispatch for this submission');
RESET ROLE;
UPDATE users SET is_active=false WHERE id=pg_temp.k(11);
SELECT is(public.coursework_notification_recipient(pg_temp.k(10),pg_temp.k(21)),NULL::uuid,'suspended teacher does not receive notice');
UPDATE users SET is_active=true WHERE id=pg_temp.k(11);
DELETE FROM faculty_subjects WHERE faculty_id=pg_temp.k(11);
SELECT is(public.coursework_notification_recipient(pg_temp.k(10),pg_temp.k(21)),NULL::uuid,'revoked teaching prevents dispatch');
INSERT INTO faculty_subjects(faculty_id,institution_id,subject_id,section_id,semester)
 VALUES(pg_temp.k(11),pg_temp.k(2),pg_temp.k(6),pg_temp.k(5),1);
UPDATE students SET withdrawn_on=current_date WHERE id=pg_temp.k(10);
SELECT is(public.coursework_notification_recipient(pg_temp.k(10),pg_temp.k(21)),NULL::uuid,'lapsed learner access prevents dispatch');
SELECT ok(NOT has_function_privilege('authenticated','public.coursework_notification_recipient(uuid,uuid)','execute'),
 'untrusted clients cannot trigger the scoped lookup');
SELECT * FROM finish();
ROLLBACK;
