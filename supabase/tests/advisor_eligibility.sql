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
-- A second section in the same program for a valid transfer.
INSERT INTO sections(id,name,semester,institution_id,program_id,faculty_advisor_id)
VALUES (pg_temp.k(53),'Transfer section',1,pg_temp.k(11),pg_temp.k(41),pg_temp.k(25));
SELECT throws_ok($$UPDATE sections SET faculty_advisor_id=pg_temp.k(21) WHERE id=pg_temp.k(51)$$,
  '23514',NULL,'new HOD appointment denied');
UPDATE users SET is_active=false WHERE id=pg_temp.k(25);
SELECT throws_ok($$UPDATE sections SET faculty_advisor_id=pg_temp.k(25) WHERE id=pg_temp.k(51)$$,
  '23514',NULL,'inactive faculty appointment denied');
UPDATE users SET is_active=true WHERE id=pg_temp.k(25);
INSERT INTO users(id,role,organization_id,institution_id,is_active)
VALUES (pg_temp.k(27),'FACULTY',pg_temp.k(1),pg_temp.k(12),true);
SELECT throws_ok($$UPDATE sections SET faculty_advisor_id=pg_temp.k(27) WHERE id=pg_temp.k(51)$$,
  '23514',NULL,'cross-campus Faculty appointment denied');
INSERT INTO leave_applications(id,institution_id,student_id,section_id,advisor_id,from_date,to_date)
VALUES (pg_temp.k(91),pg_temp.k(11),pg_temp.k(22),pg_temp.k(51),pg_temp.k(24),current_date,current_date),
       (pg_temp.k(92),pg_temp.k(11),pg_temp.k(22),pg_temp.k(51),pg_temp.k(24),current_date,current_date),
       (pg_temp.k(93),pg_temp.k(11),pg_temp.k(22),pg_temp.k(51),pg_temp.k(24),current_date,current_date);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(22);
INSERT INTO leave_applications(id,institution_id,student_id,section_id,advisor_id,from_date,to_date,approved_at)
VALUES (pg_temp.k(94),pg_temp.k(11),pg_temp.k(22),pg_temp.k(53),pg_temp.k(25),current_date,current_date,now());
SELECT is((SELECT section_id FROM leave_applications WHERE id=pg_temp.k(94)),pg_temp.k(51),'submission section is derived');
SELECT is((SELECT advisor_id FROM leave_applications WHERE id=pg_temp.k(94)),pg_temp.k(24),'submission advisor is derived');
SELECT ok((SELECT approved_at IS NULL FROM leave_applications WHERE id=pg_temp.k(94)),'submission cannot forge decision time');
SELECT pg_temp.actor(24);
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(91);
RESET ROLE;
UPDATE students SET section_id=pg_temp.k(53) WHERE id=pg_temp.k(22);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(24);
SELECT is((SELECT count(*)::int FROM leave_applications WHERE id=pg_temp.k(92)),0,'old advisor loses pending request after transfer');
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(92);
SELECT pg_temp.actor(25);
SELECT is((SELECT status FROM leave_applications WHERE id=pg_temp.k(92)),'PENDING','new advisor sees pending request');
SELECT is((SELECT count(*)::int FROM leave_applications WHERE id=pg_temp.k(91)),0,'finalized request does not move');
UPDATE leave_applications SET status='REJECTED' WHERE id=pg_temp.k(92);
SELECT is((SELECT approved_by FROM leave_applications WHERE id=pg_temp.k(92)),pg_temp.k(25),'rejection records current advisor');
SELECT ok((SELECT approved_at IS NOT NULL FROM leave_applications WHERE id=pg_temp.k(92)),'rejection records time');
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(92);
SELECT is((SELECT status FROM leave_applications WHERE id=pg_temp.k(92)),'REJECTED','final decision cannot change');
SELECT pg_temp.actor(22);
SELECT is((SELECT section_id FROM leave_applications WHERE id=pg_temp.k(92)),pg_temp.k(51),'submission section is retained');
SELECT is((SELECT advisor_id FROM leave_applications WHERE id=pg_temp.k(92)),pg_temp.k(24),'submission advisor is retained');
SELECT is((SELECT approved_by FROM leave_applications WHERE id=pg_temp.k(91)),pg_temp.k(24),'approval records actor');
SELECT ok((SELECT approved_at IS NOT NULL FROM leave_applications WHERE id=pg_temp.k(91)),'approval records time');
RESET ROLE;
UPDATE users SET role='HOD' WHERE id=pg_temp.k(25);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(25);
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(93);
RESET ROLE;
SELECT is((SELECT status FROM leave_applications WHERE id=pg_temp.k(93)),'PENDING','current advisor with legacy HOD role cannot decide');
UPDATE users SET role='FACULTY', is_active=false WHERE id=pg_temp.k(25);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(25);
SELECT is((SELECT count(*)::int FROM leave_applications WHERE id=pg_temp.k(93)),0,'deactivation revokes advisor access');
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(93);
RESET ROLE;
UPDATE users SET is_active=true WHERE id=pg_temp.k(25);
UPDATE sections SET faculty_advisor_id=pg_temp.k(24) WHERE id=pg_temp.k(53);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(25);
SELECT is((SELECT count(*)::int FROM leave_applications WHERE id=pg_temp.k(93)),0,'revoked appointment loses access');
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(93);
RESET ROLE;
UPDATE sections SET faculty_advisor_id=pg_temp.k(25) WHERE id=pg_temp.k(53);
UPDATE students SET institution_id=pg_temp.k(12) WHERE id=pg_temp.k(22);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(25);
SELECT is((SELECT count(*)::int FROM leave_applications WHERE id=pg_temp.k(93)),0,'cross-campus placement cannot expand access');
RESET ROLE;
UPDATE students SET institution_id=pg_temp.k(11), withdrawn_on=current_date WHERE id=pg_temp.k(22);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(25);
SELECT is((SELECT count(*)::int FROM leave_applications WHERE id=pg_temp.k(93)),0,'withdrawal revokes pending access');
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(93);
RESET ROLE;
SELECT is((SELECT status FROM leave_applications WHERE id=pg_temp.k(93)),'PENDING','withdrawn request remains undecided');
UPDATE users SET role='PROGRAM_HEAD' WHERE id=pg_temp.k(24);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(24);
SELECT is((SELECT count(*)::int FROM leave_applications WHERE id=pg_temp.k(93)),0,
  'historical advisor promoted to Program Head cannot read a pending record for a withdrawn learner');
RESET ROLE;
UPDATE students SET withdrawn_on=NULL WHERE id=pg_temp.k(22);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(24);
SELECT is((SELECT count(*)::int FROM leave_applications WHERE id=pg_temp.k(93)),0,
  'historical advisor with a different current appointment cannot read private leave');
RESET ROLE;
-- A legacy assignment made incompatible by a later role change is retained.
UPDATE users SET role='HOD' WHERE id=pg_temp.k(24);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(24);
UPDATE leave_applications SET status='APPROVED' WHERE id=pg_temp.k(93);
RESET ROLE;
SELECT is((SELECT status FROM leave_applications WHERE id=pg_temp.k(93)),'PENDING','legacy HOD cannot decide');
UPDATE sections SET name='Retained' WHERE id=pg_temp.k(51);
SELECT is((SELECT faculty_advisor_id FROM sections WHERE id=pg_temp.k(51)),pg_temp.k(24),'legacy assignment survives unrelated edit');
SELECT throws_ok($$UPDATE sections SET faculty_advisor_id=pg_temp.k(24) WHERE id=pg_temp.k(53)$$,
  '23514',NULL,'legacy HOD cannot be newly appointed');
SELECT * FROM finish();
ROLLBACK;
