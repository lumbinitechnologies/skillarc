BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('97000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claim.sub',pg_temp.k(n)::text,true);
 PERFORM set_config('request.jwt.claims',json_build_object('sub',pg_temp.k(n),'role','authenticated')::text,true);
END $$;
INSERT INTO organizations(id,name) VALUES (pg_temp.k(1),'Identity test');
INSERT INTO institutions(id,organization_id,name) VALUES (pg_temp.k(2),pg_temp.k(1),'Campus'),(pg_temp.k(3),pg_temp.k(1),'Other');
INSERT INTO departments(id,name,institution_id) VALUES (pg_temp.k(4),'Department',pg_temp.k(2));
INSERT INTO programs(id,name,institution_id,department_id) VALUES (pg_temp.k(5),'Program',pg_temp.k(2),pg_temp.k(4));
INSERT INTO users(id,name,role,organization_id,institution_id,is_active) VALUES
 (pg_temp.k(10),'Advisor','FACULTY',pg_temp.k(1),pg_temp.k(2),true),
 (pg_temp.k(11),'Successor','FACULTY',pg_temp.k(1),pg_temp.k(2),true),
 (pg_temp.k(12),'Other campus','FACULTY',pg_temp.k(1),pg_temp.k(3),true),
 (pg_temp.k(13),'First learner','STUDENT',pg_temp.k(1),pg_temp.k(2),true),
 (pg_temp.k(14),'Second learner','STUDENT',pg_temp.k(1),pg_temp.k(2),true);
INSERT INTO sections(id,name,semester,institution_id,program_id,faculty_advisor_id)
 VALUES(pg_temp.k(6),'Section',1,pg_temp.k(2),pg_temp.k(5),pg_temp.k(10));
INSERT INTO students(id,institution_id,program_id,section_id,registration_number) VALUES
 (pg_temp.k(13),pg_temp.k(2),pg_temp.k(5),pg_temp.k(6),'REG-1'),
 (pg_temp.k(14),pg_temp.k(2),pg_temp.k(5),pg_temp.k(6),'REG-2');
INSERT INTO leave_applications(id,institution_id,student_id,section_id,advisor_id,from_date,to_date) VALUES
 (pg_temp.k(21),pg_temp.k(2),pg_temp.k(13),pg_temp.k(6),pg_temp.k(10),current_date,current_date),
 (pg_temp.k(22),pg_temp.k(2),pg_temp.k(14),pg_temp.k(6),pg_temp.k(10),current_date,current_date);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is((SELECT count(*)::int FROM students WHERE id IN (pg_temp.k(13),pg_temp.k(14))),0,'advisor without teaching cannot read roster');
SELECT results_eq($$SELECT student_name,registration_number FROM public.advisor_leave_identities(ARRAY[pg_temp.k(21),pg_temp.k(22)]) ORDER BY student_name$$,
 $$VALUES ('First learner'::text,'REG-1'::text),('Second learner'::text,'REG-2'::text)$$,'two pending learners have distinct identities');
SELECT is((SELECT count(*)::int FROM public.advisor_leave_identities(ARRAY[pg_temp.k(21)])),1,'only requested ID projected');
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(21);
SELECT is((SELECT count(*)::int FROM public.advisor_leave_identities(ARRAY[pg_temp.k(21)])),1,'own decision remains identifiable');
SELECT pg_temp.actor(12);
SELECT is((SELECT count(*)::int FROM public.advisor_leave_identities(ARRAY[pg_temp.k(21),pg_temp.k(22)])),0,'other campus denied');
RESET ROLE;
UPDATE sections SET faculty_advisor_id=pg_temp.k(11) WHERE id=pg_temp.k(6);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is((SELECT count(*)::int FROM public.advisor_leave_identities(ARRAY[pg_temp.k(21),pg_temp.k(22)])),0,'reassignment revokes former advisor');
SELECT pg_temp.actor(11);
SELECT is((SELECT count(*)::int FROM students WHERE id IN (pg_temp.k(13),pg_temp.k(14))),0,'new advisor does not gain roster');
SELECT is((SELECT count(*)::int FROM public.advisor_leave_identities(ARRAY[pg_temp.k(21),pg_temp.k(22)])),1,'new advisor receives pending but not prior decision');
SELECT * FROM finish();
ROLLBACK;
