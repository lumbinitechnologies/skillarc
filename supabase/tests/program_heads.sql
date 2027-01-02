BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('96000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', pg_temp.k(n)::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub',pg_temp.k(n),'role','authenticated')::text,true);
END $$;

INSERT INTO organizations(id,name) VALUES (pg_temp.k(1),'Test A'),(pg_temp.k(2),'Test B');
INSERT INTO institutions(id,organization_id,name)
SELECT pg_temp.k(n), pg_temp.k(CASE WHEN n=13 THEN 2 ELSE 1 END), 'Campus '||n FROM generate_series(11,13) n;
INSERT INTO departments(id,name,institution_id)
SELECT pg_temp.k(n),'Department '||n,pg_temp.k(11) FROM generate_series(31,32) n;
INSERT INTO users(id,role,organization_id,institution_id,department_id,is_active)
VALUES
 (pg_temp.k(20),'ORG_ADMIN',pg_temp.k(1),NULL,NULL,true),
 (pg_temp.k(21),'HOD',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(22),'STUDENT',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(23),'STUDENT',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(24),'FACULTY',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(25),'FACULTY',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(26),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(11),NULL,true);
INSERT INTO programs(id,name,institution_id,department_id)
SELECT pg_temp.k(n),'Program '||n,pg_temp.k(11),pg_temp.k(31) FROM generate_series(41,42) n;
INSERT INTO sections(id,name,semester,institution_id,program_id,faculty_advisor_id)
SELECT pg_temp.k(n),'Section '||n,1,pg_temp.k(11),pg_temp.k(n-10),pg_temp.k(n-27) FROM generate_series(51,52) n;
INSERT INTO students(id,institution_id,program_id,section_id)
SELECT pg_temp.k(n),pg_temp.k(11),pg_temp.k(n+19),pg_temp.k(n+29) FROM generate_series(22,23) n;
INSERT INTO subjects(id,institution_id,program_id,name,code,semester)
SELECT pg_temp.k(n+100),pg_temp.k(11),pg_temp.k(n-10),'Course '||n,'TEST'||n,1 FROM generate_series(51,52) n;
INSERT INTO users(id,role,organization_id,institution_id,department_id,is_active) VALUES
 (pg_temp.k(27),'PROGRAM_HEAD',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(28),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(12),NULL,true);
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(33),'Other',pg_temp.k(12));
INSERT INTO programs(id,name,institution_id,department_id)
 VALUES(pg_temp.k(43),'Other campus',pg_temp.k(12),pg_temp.k(33));
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(27);
SELECT is((SELECT count(*)::int FROM programs),0,'no program from department alone');
SELECT is((SELECT count(*)::int FROM students),0,'no roster by default');
SELECT is((SELECT count(*)::int FROM users WHERE role='STUDENT'),0,'no student directory by default');
SELECT throws_ok('INSERT INTO program_head_assignments(head_id, program_id, institution_id)
 VALUES(pg_temp.k(27),pg_temp.k(41),pg_temp.k(11))','42501',NULL,'cannot assign self');
SELECT pg_temp.actor(28);
SELECT throws_ok('INSERT INTO program_head_assignments(head_id, program_id, institution_id)
 VALUES(pg_temp.k(27),pg_temp.k(41),pg_temp.k(11))','42501',NULL,'another administrator cannot assign');
SELECT pg_temp.actor(26);
SELECT throws_ok('INSERT INTO program_head_assignments(head_id, program_id, institution_id)
 VALUES(pg_temp.k(27),pg_temp.k(43),pg_temp.k(11))','42501',NULL,'no cross-institution link');
SELECT throws_ok('INSERT INTO program_head_assignments(head_id, program_id, institution_id)
 VALUES(pg_temp.k(22),pg_temp.k(41),pg_temp.k(11))','42501',NULL,'cannot promote a student');
INSERT INTO program_head_assignments(head_id, program_id, institution_id)
 VALUES(pg_temp.k(27),pg_temp.k(41),pg_temp.k(11));
SELECT throws_ok('INSERT INTO program_head_assignments(head_id, program_id, institution_id)
 VALUES(pg_temp.k(27),pg_temp.k(41),pg_temp.k(11))','23505',NULL,'no duplicate grants');
SELECT pg_temp.actor(27);
SELECT is((SELECT array_agg(id) FROM programs),ARRAY[pg_temp.k(41)],'assigned program only');
SELECT is((SELECT array_agg(id) FROM sections),ARRAY[pg_temp.k(51)],'assigned section only');
SELECT is((SELECT array_agg(id) FROM subjects),ARRAY[pg_temp.k(151)],'assigned course only');
SELECT is((SELECT array_agg(id) FROM students),ARRAY[pg_temp.k(22)],'assigned student only');
SELECT is((SELECT array_agg(id) FROM users WHERE role='STUDENT'),ARRAY[pg_temp.k(22)],'directory scoped');
SELECT ok(NOT public.current_user_can_manage_assignment(pg_temp.k(151),ARRAY[pg_temp.k(52)]),'no mixed program target');
SELECT pg_temp.actor(26);
INSERT INTO program_head_assignments(head_id, program_id, institution_id)
 VALUES(pg_temp.k(27),pg_temp.k(42),pg_temp.k(11));
SELECT pg_temp.actor(28);
DELETE FROM program_head_assignments;
SELECT pg_temp.actor(27);
SELECT is((SELECT count(*)::int FROM students),2,'both assignments survive foreign delete');
SELECT pg_temp.actor(26);
DELETE FROM program_head_assignments WHERE program_id=pg_temp.k(41);
SELECT pg_temp.actor(27);
SELECT is((SELECT array_agg(id) FROM students),ARRAY[pg_temp.k(23)],'immediate revocation');
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(151)),'revoked course denied');
RESET ROLE;
INSERT INTO faculty_subjects(institution_id, faculty_id, subject_id, section_id, semester, academic_year)
 VALUES(pg_temp.k(11),pg_temp.k(27),pg_temp.k(151),pg_temp.k(51),1,'2026-2027');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(27);
SELECT ok(public.current_user_can_manage_subject(pg_temp.k(151),pg_temp.k(51)),'assigned teaching preserved');
SELECT is((SELECT array_agg(id) FROM programs),ARRAY[pg_temp.k(42)],'teaching does not grant program management');
SELECT is((SELECT count(*)::int FROM faculty_subjects WHERE faculty_id=pg_temp.k(27)),1,'own teaching roster retained');
RESET ROLE;
UPDATE users SET is_active=false WHERE id=pg_temp.k(27);
UPDATE users SET is_active=true WHERE id=pg_temp.k(27);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(27);
SELECT is((SELECT count(*)::int FROM program_head_assignments),0,'reactivation cannot revive old assignments');
SELECT is((SELECT array_agg(id) FROM subjects),ARRAY[pg_temp.k(151)],'only teaching responsibility remains');
SELECT * FROM finish();
ROLLBACK;
