BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95700000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Timetable checks');
INSERT INTO institutions(id,name,organization_id,academic_time_zone) SELECT
  pg_temp.k(n),'Campus '||n,pg_temp.k(1),'UTC' FROM generate_series(2,3) n;
INSERT INTO users(id,role,organization_id,institution_id,is_active)
 SELECT pg_temp.k(n),CASE WHEN n IN (10,11,12) THEN 'FACULTY' WHEN n IN (13,14) THEN 'INSTITUTION_ADMIN'
   ELSE 'STUDENT' END,pg_temp.k(1),pg_temp.k(CASE WHEN n=14 THEN 3 ELSE 2 END),true
   FROM generate_series(10,17) n;
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(19),'Testing',pg_temp.k(2));
INSERT INTO programs(id,name,department_id,institution_id) VALUES(pg_temp.k(20),'Class',pg_temp.k(19),pg_temp.k(2));
INSERT INTO sections(id,name,institution_id,program_id,semester) SELECT
  pg_temp.k(n),'Group '||n,pg_temp.k(2),pg_temp.k(20),1 FROM generate_series(21,22) n;
INSERT INTO subjects(id,name,code,semester,institution_id,program_id)
 VALUES(pg_temp.k(23),'Drawing','DRAW',1,pg_temp.k(2),pg_temp.k(20));
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id) SELECT
  pg_temp.k(n),pg_temp.k(2),pg_temp.k(CASE WHEN n=11 THEN 22 ELSE 21 END),pg_temp.k(23)
  FROM generate_series(10,12) n;
INSERT INTO students(id,institution_id,section_id,program_id,semester,withdrawn_on) SELECT
  pg_temp.k(n),pg_temp.k(2),pg_temp.k(CASE WHEN n<17 THEN 21 ELSE 22 END),pg_temp.k(20),1,
  CASE WHEN n=16 THEN CURRENT_DATE END FROM generate_series(15,17) n;
INSERT INTO permissions(name) VALUES('timetable_builder') ON CONFLICT DO NOTHING;
INSERT INTO user_permissions(user_id,permission_id) SELECT pg_temp.k(10),id FROM permissions WHERE name='timetable_builder';

CREATE FUNCTION pg_temp.cell(n integer,teacher integer) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('section_id',pg_temp.k(n),'subject_id',pg_temp.k(23),'semester',1,
    'faculty_id',pg_temp.k(teacher),'day','Monday','period',2,'room','Library hall','updated_by',pg_temp.k(17))
$$;
CREATE FUNCTION pg_temp.booked() RETURNS jsonb LANGUAGE sql AS $$
  SELECT current_setting('test.booked')::jsonb
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(11)::text,true);
SELECT is(can_build_timetable(pg_temp.k(22)),false,'ordinary subject assignment cannot edit the timetable');
SELECT throws_ok($$SELECT change_timetable_slot(pg_temp.cell(22,11))$$,'42501',NULL,'ordinary faculty cannot book');
SELECT throws_ok($$INSERT INTO timetable_slots(day) VALUES ('Monday')$$,'42501',NULL,'direct inserts unavailable');
SELECT throws_ok($$UPDATE timetable_slots SET room='Change'$$,'42501',NULL,'direct changes unavailable');
SELECT throws_ok($$DELETE FROM timetable_slots$$,'42501',NULL,'direct deletes unavailable');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(14)::text,true);
SELECT throws_ok($$SELECT change_timetable_slot(pg_temp.cell(21,10))$$,'42501',NULL,'peer campus cannot change a class');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT is(can_build_timetable(pg_temp.k(21)),true,'designated faculty builder recognized');
SELECT throws_ok($$SELECT change_timetable_slot(pg_temp.cell(21,12))$$,'42501',NULL,'personal builder cannot book for others');
SELECT set_config('test.booked',change_timetable_slot(pg_temp.cell(21,10))::text,true);
SELECT is(pg_temp.booked()->>'updated_by',pg_temp.k(10)::text,'actor from session');
SELECT is(pg_temp.booked()->>'organization_id',pg_temp.k(1)::text,'organization from section');
SELECT throws_ok($$SELECT change_timetable_slot(pg_temp.cell(21,10))$$,'40001',NULL,'stale insert never overwrites');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
SELECT throws_ok($$SELECT change_timetable_slot(pg_temp.cell(22,10))$$,'42501',NULL,'teacher assigned to a different section');
SELECT throws_ok($$SELECT change_timetable_slot(pg_temp.cell(22,11)||'{"room":" LIBRARY   hall "}')$$,
  '23505','Room is already booked','case and spacing do not permit a double booking');
SELECT lives_ok($$SELECT change_timetable_slot(pg_temp.cell(22,11)||'{"delivery_mode":"ONLINE"}')$$,
  'online session takes no physical room');
SELECT throws_ok($$INSERT INTO timetable_weeks(institution_id,section_id,semester,week_number,start_date,end_date)
    VALUES(pg_temp.k(2),pg_temp.k(21),1,1,'2027-01-04','2027-01-10')$$,'42501',NULL,'disabled weeks rejected');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM notifications WHERE user_id=pg_temp.k(15)),1,'exactly one notice to active section member');
SELECT is((SELECT count(*)::int FROM notifications WHERE user_id=pg_temp.k(16)),0,'withdrawn student receives no change');
SELECT is((SELECT count(*)::int FROM notifications WHERE user_id=pg_temp.k(17)),1,'only their own section change');
UPDATE users SET is_active=false WHERE id=pg_temp.k(10);
INSERT INTO enrolments(id,student_id,institution_id,program_id,section_id)
 VALUES(pg_temp.k(31),pg_temp.k(15),pg_temp.k(2),pg_temp.k(20),pg_temp.k(21));
INSERT INTO enrolment_units(id,enrolment_id,subject_id,planned_start,planned_end)
 VALUES(pg_temp.k(32),pg_temp.k(31),pg_temp.k(23),CURRENT_DATE,CURRENT_DATE+90);
INSERT INTO enrolment_timetable_slots(enrolment_id,enrolment_unit_id,timetable_slot_id,assigned_by,retired_at)
 VALUES(pg_temp.k(31),pg_temp.k(32),(pg_temp.booked()->>'id')::uuid,pg_temp.k(13),now());
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT is(can_build_timetable(pg_temp.k(21)),false,'inactive builder loses access immediately');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
SELECT throws_ok($$SELECT change_timetable_slot(pg_temp.booked()||'{"remove":true}')$$,'23503',NULL,'cannot erase past enrolment references');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM enrolment_timetable_slots WHERE enrolment_id=pg_temp.k(31)),1,'linked history intact');
UPDATE users SET is_active=true WHERE id=pg_temp.k(10);
UPDATE organizations SET features=ARRAY['multi_week_timetable'] WHERE id=pg_temp.k(1);
SET LOCAL ROLE authenticated;
INSERT INTO timetable_weeks(id,institution_id,section_id,semester,week_number,start_date,end_date)
  VALUES(pg_temp.k(40),pg_temp.k(2),pg_temp.k(21),1,1,'2027-01-04','2027-01-10');
SELECT is(copy_timetable_week(NULL,pg_temp.k(40),'[]'),1,'static template copied after activating dated weeks');
SELECT throws_ok($$SELECT copy_timetable_week(NULL,pg_temp.k(40),'[]')$$,'40001',NULL,'stale copy cannot replace a saved class');
SELECT throws_ok($$UPDATE timetable_weeks SET start_date='2027-01-05' WHERE id=pg_temp.k(40)$$,
  '22023',NULL,'cannot move a populated schedule with unchecked conflicts');
SELECT throws_ok($$DELETE FROM timetable_weeks WHERE id=pg_temp.k(40)$$,'42501',NULL,'week cascade cannot bypass safeguards');
SELECT is(remove_timetable_week(pg_temp.k(40),
   (SELECT jsonb_agg(jsonb_build_object('id',id,'updated_at',updated_at)) FROM timetable_slots WHERE week_id=pg_temp.k(40)),
   (SELECT updated_at FROM timetable_weeks WHERE id=pg_temp.k(40))),0,'confirmed deletion of the exact displayed week');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM timetable_slots WHERE section_id=pg_temp.k(21)),1,'base class survives week deletion');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
INSERT INTO institution_timetable_settings(institution_id,start_time,end_time,period_duration_minutes,number_of_periods,period_timings)
 VALUES(pg_temp.k(2),'09:00','12:00',60,2,
   '[{"id":"P1","label":"Period 1","time":"09:00 – 10:00"},{"id":"P2","label":"Period 2","time":"10:00 – 11:00"}]');
SELECT throws_ok($$UPDATE institution_timetable_settings SET period_timings=period_timings-1,number_of_periods=1
    WHERE institution_id=pg_temp.k(2)$$,'23503',NULL,'cannot hide an existing class');
SELECT throws_ok($$UPDATE institution_timetable_settings SET period_timings=jsonb_set(period_timings,'{1,time}','"09:55 - 11:00"')
    WHERE institution_id=pg_temp.k(2)$$,'22023',NULL,'overlapping periods rejected');
SELECT throws_ok($$DELETE FROM institution_timetable_settings WHERE institution_id=pg_temp.k(2)$$,
  '42501',NULL,'periods cannot be cleared under a schedule');
SELECT is((SELECT period_timings#>>'{1,time}' FROM institution_timetable_settings WHERE institution_id=pg_temp.k(2)),
  '10:00 – 11:00','original timing retained');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
