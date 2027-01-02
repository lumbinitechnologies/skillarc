BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('98000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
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
UPDATE organizations SET features = ARRAY['intake_cohorts'] WHERE id = pg_temp.k(1);
INSERT INTO intakes(id,institution_id,name,start_date,end_date,capacity)
  VALUES(pg_temp.k(91),pg_temp.k(11),'One seat',current_date,current_date+90,1),
        (pg_temp.k(92),pg_temp.k(11),'No limit',current_date,current_date+60,NULL);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(22);
SELECT throws_ok('INSERT INTO intakes(institution_id,name,start_date,end_date)
  VALUES(pg_temp.k(11),''Student cohort'',current_date,current_date+1)','42501',NULL,'cannot create as a student');
SELECT pg_temp.actor(26);
SELECT throws_ok('INSERT INTO intakes(institution_id,name,start_date,end_date)
  VALUES(pg_temp.k(12),''Wrong campus'',current_date,current_date+1)','42501',NULL,'cannot manage another campus');
SELECT throws_ok('INSERT INTO intakes(institution_id,name,start_date,end_date)
  VALUES(pg_temp.k(11),''Reversed'',current_date,current_date-1)','23514',NULL,'reversed dates refused');
SELECT throws_ok('UPDATE intakes SET capacity=0 WHERE id=pg_temp.k(91)','23514',NULL,'zero is not unlimited');
SELECT throws_ok('UPDATE intakes SET confirmed_count=1 WHERE id=pg_temp.k(91)','42501',NULL,'admin cannot invent occupied seats');
INSERT INTO intakes(institution_id,name,start_date,end_date,admissions_open)
  VALUES(pg_temp.k(11),'Later',current_date,current_date+1,false);
SELECT ok((SELECT NOT admissions_open FROM intakes WHERE name='Later'),'can create closed');
RESET ROLE;
INSERT INTO admissions_applications(institution_id,program_id,intake_id,first_name,last_name,email,status)
  SELECT pg_temp.k(11),pg_temp.k(41),pg_temp.k(91),'Synthetic', n::text, 'seat'||n||'@skillarc-fixtures.invalid','OFFER_ACCEPTED'
  FROM generate_series(1,2) n;
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(91)),0,'accepted offers reserve nothing');
SET LOCAL ROLE authenticated;
UPDATE intakes SET admissions_open=false WHERE id=pg_temp.k(91);
RESET ROLE;
SELECT throws_ok('INSERT INTO admissions_applications(institution_id,intake_id,first_name,last_name,email)
  VALUES(pg_temp.k(11),pg_temp.k(91),''Student'',''Other'',''late@skillarc-fixtures.invalid'')',
  '23514',NULL,'manual closure blocks new applications');
INSERT INTO enrolments(id,student_id,institution_id,program_id,intake_id,status)
  VALUES(pg_temp.k(81),pg_temp.k(22),pg_temp.k(11),pg_temp.k(41),pg_temp.k(91),'ENROLLED');
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(91)),1,'can confirm outstanding offer while closed');
SELECT throws_ok('INSERT INTO enrolments(student_id,institution_id,program_id,intake_id,status)
  VALUES(pg_temp.k(23),pg_temp.k(11),pg_temp.k(42),pg_temp.k(91),''ACTIVE'')',
  '23514',NULL,'capacity applies across programs');
UPDATE enrolments SET status='ON_LEAVE' WHERE id=pg_temp.k(81);
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(91)),1,'leave keeps a seat');
UPDATE enrolments SET status='WITHDRAWN' WHERE id=pg_temp.k(81);
UPDATE enrolments SET status='WITHDRAWN' WHERE id=pg_temp.k(81);
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(91)),0,'repeated withdrawal releases once');
SELECT ok((SELECT NOT admissions_open FROM intakes WHERE id=pg_temp.k(91)),'withdrawal does not open admissions');
UPDATE enrolments SET status='ACTIVE' WHERE id=pg_temp.k(81);
UPDATE enrolments SET intake_id=pg_temp.k(92) WHERE id=pg_temp.k(81);
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(91)),0,'transfer frees old seat');
INSERT INTO enrolments(student_id,institution_id,program_id,intake_id,status)
  VALUES(pg_temp.k(23),pg_temp.k(11),pg_temp.k(42),pg_temp.k(92),'ENROLLED');
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(92)),2,'unlimited capacity');
SELECT throws_ok('UPDATE intakes SET capacity=1 WHERE id=pg_temp.k(92)','23514',NULL,'cannot lower below confirmed count');
DELETE FROM enrolments WHERE intake_id=pg_temp.k(92);
SELECT is((SELECT confirmed_count FROM intakes WHERE id=pg_temp.k(92)),0,'removal releases seats');
UPDATE organizations SET features = '{}' WHERE id=pg_temp.k(1);
SET LOCAL ROLE authenticated;
UPDATE intakes SET admissions_open=true WHERE id=pg_temp.k(91);
SELECT ok((SELECT NOT admissions_open FROM intakes WHERE id=pg_temp.k(91)),'disabled feature prevents writes');
SELECT * FROM finish();
ROLLBACK;
