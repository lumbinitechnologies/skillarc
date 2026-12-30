BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', pg_temp.k(n)::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub',pg_temp.k(n),'role','authenticated')::text,true);
END $$;

INSERT INTO organizations(id,name,features) VALUES
  (pg_temp.k(1),'Test A',ARRAY['placements']),(pg_temp.k(2),'Test B',ARRAY['placements']);
INSERT INTO institutions(id,organization_id,name)
SELECT pg_temp.k(n), pg_temp.k(CASE WHEN n=13 THEN 2 ELSE 1 END), 'Campus '||n FROM generate_series(11,13) n;
INSERT INTO departments(id,name,institution_id)
SELECT pg_temp.k(n),'Department '||n,pg_temp.k(11) FROM generate_series(31,32) n;
INSERT INTO users(id,role,organization_id,institution_id,department_id,is_active)
VALUES
 (pg_temp.k(20),'ORG_ADMIN',pg_temp.k(1),NULL,NULL,true),
 (pg_temp.k(21),'HOD',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(22),'STUDENT',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(23),'STUDENT',pg_temp.k(1),pg_temp.k(11),pg_temp.k(32),true),
 (pg_temp.k(24),'FACULTY',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(25),'FACULTY',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true),
 (pg_temp.k(26),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(11),NULL,true);
INSERT INTO programs(id,name,institution_id,department_id)
SELECT pg_temp.k(n),'Program '||n,pg_temp.k(11),pg_temp.k(n-10) FROM generate_series(41,42) n;
INSERT INTO sections(id,name,semester,institution_id,program_id,faculty_advisor_id)
SELECT pg_temp.k(n),'Section '||n,1,pg_temp.k(11),pg_temp.k(n-10),pg_temp.k(n-27) FROM generate_series(51,52) n;
INSERT INTO students(id,institution_id,program_id,section_id)
SELECT pg_temp.k(n),pg_temp.k(11),pg_temp.k(n+19),pg_temp.k(n+29) FROM generate_series(22,23) n;
INSERT INTO subjects(id,institution_id,program_id,name,code,semester)
SELECT pg_temp.k(n+100),pg_temp.k(11),pg_temp.k(n-10),'Course '||n,'TEST'||n,1 FROM generate_series(51,52) n;
INSERT INTO attendance_sessions(id,subject_id,faculty_id,section_id,attendance_date,period)
SELECT pg_temp.k(n+200),pg_temp.k(n+100),pg_temp.k(n-27),pg_temp.k(n),current_date,1 FROM generate_series(51,52) n;
INSERT INTO attendance_records(session_id,student_id,status)
SELECT pg_temp.k(n+200),pg_temp.k(n-29),'PRESENT' FROM generate_series(51,52) n;
INSERT INTO events(id,institution_id,title,event_date)
SELECT pg_temp.k(n+50),pg_temp.k(n),'Event '||n,current_date FROM generate_series(11,13) n;
INSERT INTO companies(id,institution_id,name)
SELECT pg_temp.k(n+60),pg_temp.k(n),'Partner '||n FROM generate_series(11,13) n;
INSERT INTO job_posts(id,institution_id,company_id,title,deadline)
SELECT pg_temp.k(n+70),pg_temp.k(n),pg_temp.k(n+60),'Drive '||n,current_date+5 FROM generate_series(11,13) n;
-- Deliberately stale advisor on the second request. Assignment, not caller input, wins.
INSERT INTO leave_applications(id,institution_id,student_id,section_id,advisor_id,from_date,to_date)
SELECT pg_temp.k(n),pg_temp.k(11),pg_temp.k(22),pg_temp.k(51),pg_temp.k(CASE WHEN n=92 THEN 25 ELSE 24 END),
  current_date+n,current_date+n+1 FROM generate_series(91,93) n;

SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(21);
SELECT is((SELECT array_agg(id) FROM users WHERE role='STUDENT'), ARRAY[pg_temp.k(22)],'HOD sees only own student profile');
SELECT is((SELECT array_agg(id) FROM students),ARRAY[pg_temp.k(22)],'HOD sees only own enrollment');
SELECT is((SELECT array_agg(id) FROM sections),ARRAY[pg_temp.k(51)],'HOD sees only own section');
SELECT is((SELECT array_agg(id) FROM subjects),ARRAY[pg_temp.k(151)],'HOD sees own courses');
SELECT is((SELECT array_agg(id) FROM attendance_sessions),ARRAY[pg_temp.k(251)],'HOD sees own sessions');
SELECT is((SELECT array_agg(student_id) FROM attendance_records),ARRAY[pg_temp.k(22)],'HOD sees own attendance');
SELECT pg_temp.actor(26);
SELECT is((SELECT count(*)::int FROM students),2,'campus administrator retains both departments');
SELECT pg_temp.actor(20);
SELECT is((SELECT array_agg(id ORDER BY id) FROM events),ARRAY[pg_temp.k(61),pg_temp.k(62)],'both owned campuses and no foreign event');
SELECT is((SELECT array_agg(id ORDER BY id) FROM job_posts),ARRAY[pg_temp.k(81),pg_temp.k(82)],'both owned campuses and no foreign drive');
SELECT is((SELECT array_agg(id ORDER BY id) FROM companies),ARRAY[pg_temp.k(71),pg_temp.k(72)],'partners belong to owned campuses');
SELECT throws_ok($$UPDATE events SET institution_id=pg_temp.k(13) WHERE id=pg_temp.k(61)$$,'42501',NULL,'cannot transfer event out of organization');
SELECT throws_ok($$UPDATE job_posts SET institution_id=pg_temp.k(13) WHERE id=pg_temp.k(81)$$,'42501',NULL,'cannot transfer drive out of organization');
UPDATE events SET title='Denied' WHERE id=pg_temp.k(63);
UPDATE job_posts SET title='Denied' WHERE id=pg_temp.k(83);
UPDATE events SET title='Allowed' WHERE id=pg_temp.k(62);
UPDATE job_posts SET title='Allowed' WHERE id=pg_temp.k(82);
RESET ROLE;
SELECT is((SELECT title FROM events WHERE id=pg_temp.k(63)),'Event 13','foreign event unchanged');
SELECT is((SELECT title FROM job_posts WHERE id=pg_temp.k(83)),'Drive 13','foreign drive unchanged');
SELECT is((SELECT title FROM events WHERE id=pg_temp.k(62)),'Allowed','own event editable');
SELECT is((SELECT title FROM job_posts WHERE id=pg_temp.k(82)),'Allowed','own drive editable');

SET LOCAL ROLE authenticated;
DO $$
DECLARE actor_id int;
BEGIN
  FOREACH actor_id IN ARRAY ARRAY[22,25,21,26,20] LOOP
    PERFORM pg_temp.actor(actor_id);
    UPDATE leave_applications SET status='APPROVED' WHERE id IN (pg_temp.k(91),pg_temp.k(92));
    IF FOUND THEN RAISE EXCEPTION 'Unauthorized leave decision by %',actor_id; END IF;
  END LOOP;
END $$;
SELECT pg_temp.actor(25);
SELECT is((SELECT count(*)::int FROM leave_applications),0,'unassigned faculty cannot read reasons even with stale advisor id');
SELECT pg_temp.actor(24);
SELECT is((SELECT count(*)::int FROM leave_applications WHERE status='PENDING' AND approved_by IS NULL),3,'denials leave all decisions untouched');
SELECT throws_ok($$UPDATE leave_applications SET reason='changed'$$,'42501',NULL,'advisor cannot edit reason');
SELECT throws_ok($$UPDATE leave_applications SET approved_by=pg_temp.k(25)$$,'42501',NULL,'advisor cannot forge actor');
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(91);
UPDATE leave_applications SET status='REJECTED' WHERE id=pg_temp.k(92);
UPDATE leave_applications SET status='REJECTED' WHERE id=pg_temp.k(91);
SELECT pg_temp.actor(22);
SELECT is((SELECT status FROM leave_applications WHERE id=pg_temp.k(91)),'APPROVED','approval persists and cannot be reversed');
SELECT is((SELECT status FROM leave_applications WHERE id=pg_temp.k(92)),'REJECTED','student sees rejection');
SELECT is((SELECT count(*)::int FROM leave_applications WHERE approved_by=pg_temp.k(24) AND approved_at IS NOT NULL),2,'both decisions stamped');
RESET ROLE;
UPDATE sections SET faculty_advisor_id=pg_temp.k(25) WHERE id=pg_temp.k(51);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(24);
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(93);
SELECT pg_temp.actor(25);
SELECT is((SELECT status FROM leave_applications WHERE id=pg_temp.k(93)),'PENDING','previous advisor loses permission immediately');
UPDATE leave_applications SET status='REJECTED' WHERE id=pg_temp.k(93);
SELECT is((SELECT approved_by FROM leave_applications WHERE id=pg_temp.k(93)),pg_temp.k(25),'new advisor may decide');
SELECT * FROM finish();
ROLLBACK;
