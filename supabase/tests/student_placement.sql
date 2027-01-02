BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95500000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;

INSERT INTO organizations(id,name) VALUES (pg_temp.k(1),'Test transfers');
INSERT INTO institutions(id,organization_id,name)
  SELECT pg_temp.k(n),pg_temp.k(1),'Test campus '||n FROM generate_series(11,12) n;
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(31),'Department',pg_temp.k(11));
INSERT INTO users(id,role,organization_id,institution_id,is_active)
VALUES (pg_temp.k(20),'ORG_ADMIN',pg_temp.k(1),NULL,true),
 (pg_temp.k(21),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(11),true),
 (pg_temp.k(22),'STUDENT',pg_temp.k(1),pg_temp.k(11),true),
 (pg_temp.k(23),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(12),true),
 (pg_temp.k(24),'FACULTY',pg_temp.k(1),pg_temp.k(11),true),
 (pg_temp.k(25),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(11),false);
INSERT INTO programs(id,name,institution_id,department_id)
  SELECT pg_temp.k(n),'Program '||n,pg_temp.k(11),pg_temp.k(31) FROM generate_series(41,42) n;
INSERT INTO sections(id,name,semester,institution_id,program_id)
  SELECT pg_temp.k(n),'Test '||n,1,pg_temp.k(11),pg_temp.k(CASE WHEN n=53 THEN 42 ELSE 41 END)
  FROM generate_series(51,53) n;
INSERT INTO students(id,institution_id,program_id,section_id,semester)
  VALUES(pg_temp.k(22),pg_temp.k(11),pg_temp.k(41),pg_temp.k(51),1);
INSERT INTO enrolments(id,student_id,institution_id,program_id,section_id,status,started_at,ended_at)
  VALUES(pg_temp.k(61),pg_temp.k(22),pg_temp.k(11),pg_temp.k(41),pg_temp.k(51),'ACTIVE',current_date-14,current_date+30);
INSERT INTO subjects(id,institution_id,program_id,name,code,semester)
  VALUES(pg_temp.k(71),pg_temp.k(11),pg_temp.k(41),'Test content','TC',1);
INSERT INTO faculty_subjects(institution_id,faculty_id,subject_id,section_id)
  VALUES(pg_temp.k(11),pg_temp.k(24),pg_temp.k(71),pg_temp.k(51));
INSERT INTO enrolment_units(enrolment_id,subject_id,status,trainer_id,planned_start,planned_end)
  VALUES(pg_temp.k(61),pg_temp.k(71),'ACTIVE',pg_temp.k(24),current_date-5,current_date+15);
CREATE FUNCTION pg_temp.roster(actor int, section int, day_offset int) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT public.attendance_roster(pg_temp.k(actor),pg_temp.k(section),pg_temp.k(71),
    (now() AT TIME ZONE 'Pacific/Kiritimati')::date+day_offset)
$$;
SELECT is((SELECT department_id FROM users WHERE id=pg_temp.k(22)),pg_temp.k(31),'department comes from placement');
CREATE FUNCTION pg_temp.move(actor int, target int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.change_student_placement(pg_temp.k(actor),pg_temp.k(22),'TRANSFER',pg_temp.k(101),0,
    pg_temp.k(51),pg_temp.k(61),pg_temp.k(target),false,NULL)
$$;
SELECT throws_ok('SELECT pg_temp.move(21,52)','23514',NULL,'no effective date without zone');
UPDATE institutions SET academic_time_zone='Pacific/Kiritimati' WHERE id=pg_temp.k(11);
SELECT throws_ok('SELECT pg_temp.move(20,52)','42501',NULL,'no organization-wide authority');
SELECT throws_ok('SELECT pg_temp.move(23,52)','42501',NULL,'separate campus in same organization denied');
SELECT throws_ok('SELECT pg_temp.move(24,52)','42501',NULL,'faculty cannot move a learner');
SELECT throws_ok('SELECT pg_temp.move(25,52)','42501',NULL,'inactive officer denied');
SELECT throws_ok('SELECT pg_temp.move(21,53)','23514',NULL,'no transfer across programs in one department');
SELECT throws_ok('SELECT pg_temp.move(21,51)','22023',NULL,'reject identical section');
UPDATE enrolments SET status='COMPLETED' WHERE id=pg_temp.k(61);
SELECT throws_ok('SELECT pg_temp.move(21,52)','23514',NULL,'completed record is historical');
UPDATE enrolments SET status='ACTIVE',started_at=current_date+3 WHERE id=pg_temp.k(61);
SELECT throws_ok('SELECT pg_temp.move(21,52)','23514',NULL,'future enrolment is not current');
UPDATE enrolments SET started_at=current_date-10 WHERE id=pg_temp.k(61);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(21)::text,true);
SELECT throws_ok('SELECT pg_temp.roster(21,51,0)','42501',NULL,'client cannot supply its own actor');
SELECT throws_ok('SELECT pg_temp.move(21,52)','42501',NULL,'no direct invocation as authenticated client');
SELECT throws_ok('SELECT * FROM public.student_placement_events','42501',NULL,'private reason is server-only');
SELECT throws_ok('DELETE FROM public.students','42501',NULL,'no direct student deletion');
SELECT throws_ok('UPDATE public.students SET section_id=NULL','42501',NULL,'no direct placement edits');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM student_placement_events),0,'denials produced no history');
SELECT is((SELECT section_id FROM students WHERE id=pg_temp.k(22)),pg_temp.k(51),'denials preserve placement');
SET LOCAL ROLE service_role;
SELECT throws_ok('SELECT pg_temp.roster(23,51,0)','42501',NULL,'no read from another campus');
SELECT throws_ok('SELECT pg_temp.roster(25,51,0)','42501',NULL,'inactive campus admin denied');
SELECT throws_ok('SELECT pg_temp.roster(20,51,0)','42501',NULL,'organization role cannot open the register');
SELECT throws_ok('SELECT pg_temp.roster(24,52,0)','42501',NULL,'unassigned section denied');
SELECT is(pg_temp.roster(24,51,0)->0->>'id',pg_temp.k(22)::text,'assigned register before transfer');
SELECT is(pg_temp.roster(21,51,-7),'[]'::jsonb,'no attendance before unit starts');
SELECT is(pg_temp.roster(21,51,16),'[]'::jsonb,'no attendance after unit ends');
SELECT is(pg_temp.move(21,52)->>'replayed','false','first transfer');
SELECT is(pg_temp.move(21,52)->>'replayed','true','retry returns original result');
SELECT throws_ok('SELECT pg_temp.move(21,53)','23505',NULL,'request id cannot be reused for another action');
SELECT is((SELECT count(*)::int FROM student_placement_events),1,'only one event');
SELECT throws_ok('UPDATE student_placement_events SET actor_id=NULL','42501',NULL,'service role cannot rewrite history');
SELECT is((SELECT section_id FROM enrolments WHERE id=pg_temp.k(61)),pg_temp.k(52),'formal placement follows profile');
SELECT is((SELECT effective_on FROM student_placement_events),
 (SELECT (created_at AT TIME ZONE 'Pacific/Kiritimati')::date FROM student_placement_events),'campus-local date');
SELECT throws_ok($$SELECT change_student_placement(pg_temp.k(21),pg_temp.k(22),'WITHDRAW',pg_temp.k(102),1,
  pg_temp.k(52),pg_temp.k(61),NULL,true,E' \n\t ')$$,'22023',NULL,'meaningful reason required');
SELECT throws_ok($$SELECT change_student_placement(pg_temp.k(21),pg_temp.k(22),'WITHDRAW',pg_temp.k(102),1,
  pg_temp.k(52),pg_temp.k(61),NULL,false,'Example')$$,'22023',NULL,'explicit confirmation required');
SELECT is(change_student_placement(pg_temp.k(21),pg_temp.k(22),'WITHDRAW',pg_temp.k(102),1,
  pg_temp.k(52),pg_temp.k(61),NULL,true,'Example')->>'revision','2','withdraw on current revision');
SELECT is(pg_temp.roster(24,51,-1)->0->>'id',pg_temp.k(22)::text,'past register uses original placement');
SELECT is(pg_temp.roster(21,52,-1),'[]'::jsonb,'intermediate placement is not backdated');
SELECT is(pg_temp.roster(24,51,0),'[]'::jsonb,'former section loses current register access');
SELECT is(pg_temp.roster(21,52,0),'[]'::jsonb,'same-day withdrawal removes second section access');
SELECT is(pg_temp.roster(24,51,-7),'[]'::jsonb,'earlier unit eligibility preserved during transfer');
SELECT is((SELECT status FROM enrolments WHERE id=pg_temp.k(61)),'WITHDRAWN','history retained');
SELECT is((SELECT section_id FROM students WHERE id=pg_temp.k(22)),NULL,'no active section');
SELECT is((SELECT previous_state->>'section_id' FROM student_placement_events WHERE revision=2),
  pg_temp.k(52)::text,'previous section retained');
SELECT is((SELECT resulting_state->>'status' FROM student_placement_events WHERE revision=2),
  'WITHDRAWN','resulting state retained');
SELECT is((SELECT count(*)::int FROM audit_logs WHERE entity_id=pg_temp.k(22) AND user_id=pg_temp.k(21)),2,'audit without duplicate');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
