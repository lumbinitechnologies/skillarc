BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('97000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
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
UPDATE organizations SET features = ARRAY['video_call'] WHERE id = pg_temp.k(1);
UPDATE users SET name = 'Class member' WHERE id = pg_temp.k(22);
INSERT INTO faculty_subjects(institution_id,faculty_id,subject_id,section_id)
  VALUES (pg_temp.k(11),pg_temp.k(24),pg_temp.k(151),pg_temp.k(51));
INSERT INTO enrolments(id,student_id,institution_id,program_id,section_id,status,started_at,ended_at)
  VALUES (pg_temp.k(81),pg_temp.k(22),pg_temp.k(11),pg_temp.k(41),pg_temp.k(51),'ENROLLED',current_date-3,current_date+3);
INSERT INTO enrolment_units(enrolment_id,subject_id,status,trainer_id,planned_start,planned_end)
  VALUES (pg_temp.k(81),pg_temp.k(151),'ACTIVE',pg_temp.k(24),current_date-3,current_date+3);
CREATE FUNCTION pg_temp.host(n int, section int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO meetings(institution_id,subject_id,section_id,faculty_id,meeting_code,title)
  VALUES(pg_temp.k(11),pg_temp.k(151),pg_temp.k(section),pg_temp.k(n),'room-'||n,'Test class')
$$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(25);
SELECT throws_ok('SELECT pg_temp.host(25,51)','42501',NULL,'unassigned teacher denied');
SELECT throws_ok('SELECT pg_temp.host(24,51)','42501',NULL,'cannot impersonate host');
SELECT pg_temp.actor(24);
SELECT throws_ok('SELECT pg_temp.host(24,52)','42501',NULL,'wrong section denied');
SELECT lives_ok('SELECT pg_temp.host(24,51)','assigned teacher starts class');
SELECT set_config('test.room',(SELECT id::text FROM meetings WHERE meeting_code='room-24'),true);
CREATE FUNCTION pg_temp.room() RETURNS uuid LANGUAGE sql AS $$
  SELECT current_setting('test.room')::uuid
$$;
SELECT throws_ok('INSERT INTO meeting_messages(meeting_id,message) VALUES(pg_temp.room(),''host outside'')',
  '42501',NULL,'even host must join to post');
SELECT pg_temp.actor(26);
SELECT is((SELECT count(*)::int FROM meetings),0,'admin is not a participant');
SELECT pg_temp.actor(23);
SELECT is((SELECT count(*)::int FROM meetings),0,'another section has no access');
SELECT throws_ok('INSERT INTO meeting_participants(meeting_id,user_id) VALUES(pg_temp.room(),pg_temp.k(23))',
  '42501',NULL,'cannot join by room id');
SELECT pg_temp.actor(22);
SELECT is((SELECT count(*)::int FROM meetings),1,'current unit and section can join');
SELECT throws_ok('INSERT INTO meeting_participants(meeting_id,user_id) VALUES(pg_temp.room(),pg_temp.k(24))',
  '42501',NULL,'cannot join for another person');
INSERT INTO meeting_participants(meeting_id,user_id) VALUES(pg_temp.room(),pg_temp.k(22));
INSERT INTO meeting_messages(meeting_id,message) VALUES(pg_temp.room(),'Present');
SELECT is((SELECT sender_name FROM meeting_messages),'Class member','profile owns the name');
SELECT is((SELECT sender_id FROM meeting_messages),pg_temp.k(22),'profile owns the message');
SELECT throws_ok('INSERT INTO meeting_messages(meeting_id,message,sender_name) VALUES(pg_temp.room(),''spoof'',''other'')',
  '42501',NULL,'cannot supply a different author');
UPDATE meetings SET is_active = false WHERE id = pg_temp.room();
SELECT ok((SELECT is_active FROM meetings WHERE id=pg_temp.room()),'student cannot end class');
UPDATE meeting_participants SET is_present=false WHERE meeting_id=pg_temp.room();
SELECT is((SELECT count(*)::int FROM meeting_messages),0,'leave removes read access');
SELECT throws_ok('INSERT INTO meeting_messages(meeting_id,message) VALUES(pg_temp.room(),''after leaving'')',
  '42501',NULL,'leave removes post access');
UPDATE meeting_participants SET is_present=true WHERE meeting_id=pg_temp.room();
SELECT is((SELECT count(*)::int FROM meeting_messages),1,'rejoining restores classroom chat');
RESET ROLE;
UPDATE enrolments SET status='WITHDRAWN' WHERE id=pg_temp.k(81);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM meetings),0,'withdrawn student has no class');
SELECT is((SELECT count(*)::int FROM meeting_messages),0,'withdrawal during participation revokes messages');
RESET ROLE;
UPDATE enrolments SET status='ACTIVE' WHERE id=pg_temp.k(81);
UPDATE organizations SET features = '{}' WHERE id=pg_temp.k(1);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM meetings),0,'disabled feature hides classroom from student');
SELECT pg_temp.actor(24);
SELECT is((SELECT count(*)::int FROM meetings),0,'disabled feature hides classroom from host');
RESET ROLE;
UPDATE organizations SET features = ARRAY['video_call'] WHERE id=pg_temp.k(1);
UPDATE faculty_subjects SET faculty_id=pg_temp.k(25) WHERE subject_id=pg_temp.k(151);
SET LOCAL ROLE authenticated;
UPDATE meetings SET is_active=false WHERE id=pg_temp.room();
SELECT is((SELECT count(*)::int FROM meetings),0,'revoked faculty cannot access classroom');
SELECT pg_temp.actor(25);
UPDATE meetings SET is_active=false WHERE id=pg_temp.room();
RESET ROLE;
UPDATE faculty_subjects SET faculty_id=pg_temp.k(24) WHERE subject_id=pg_temp.k(151);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(24);
SELECT ok((SELECT is_active FROM meetings WHERE id=pg_temp.room()),'another assigned teacher cannot end existing meeting');
INSERT INTO meeting_participants(meeting_id,user_id) VALUES(pg_temp.room(),pg_temp.k(24));
SELECT is((SELECT count(*)::int FROM meeting_messages),1,'participating teacher can read chat');
UPDATE meetings SET is_active=false WHERE id=pg_temp.room();
SELECT ok((SELECT NOT is_active AND ended_at IS NOT NULL FROM meetings WHERE id=pg_temp.room()),'host ends class');
SELECT is((SELECT count(*)::int FROM meeting_participants WHERE is_present OR left_at IS NULL),0,'end closes participation');
SELECT is((SELECT count(*)::int FROM meeting_messages),0,'chat closed for host');
SELECT pg_temp.actor(22);
SELECT is((SELECT count(*)::int FROM meetings),0,'ended meeting is unavailable');
-- Scheduled start retains the same room and checks live authority each time.
RESET ROLE;
INSERT INTO meetings(id,institution_id,subject_id,section_id,faculty_id,meeting_code,title,meeting_type,is_active,scheduled_start,scheduled_end)
VALUES (pg_temp.k(201),pg_temp.k(11),pg_temp.k(151),pg_temp.k(51),pg_temp.k(24),'scheduled-now','Scheduled', 'scheduled',false,now()-interval '1 minute',now()+interval '10 minutes'),
 (pg_temp.k(202),pg_temp.k(11),pg_temp.k(151),pg_temp.k(51),pg_temp.k(24),'scheduled-early','Future', 'scheduled',false,now()+interval '1 hour',now()+interval '2 hours'),
 (pg_temp.k(203),pg_temp.k(11),pg_temp.k(151),pg_temp.k(51),pg_temp.k(24),'scheduled-late','Expired', 'scheduled',false,now()-interval '2 hours',now()-interval '1 hour');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(22);
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(201))','42501',NULL,'student cannot start');
SELECT pg_temp.actor(25);
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(201))','42501',NULL,'other teacher cannot start');
SELECT pg_temp.actor(24);
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(202))','22023',NULL,'early start denied');
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(203))','22023',NULL,'late start denied');
RESET ROLE;
UPDATE organizations SET features='{}' WHERE id=pg_temp.k(1);
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(201))','42501',NULL,'disabled feature denies start');
RESET ROLE;
UPDATE organizations SET features=ARRAY['video_call'] WHERE id=pg_temp.k(1);
DELETE FROM faculty_subjects WHERE faculty_id=pg_temp.k(24) AND subject_id=pg_temp.k(151);
SET LOCAL ROLE authenticated;
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(201))','42501',NULL,'revoked assignment denies start');
RESET ROLE;
INSERT INTO faculty_subjects(institution_id,faculty_id,subject_id,section_id)
 VALUES (pg_temp.k(11),pg_temp.k(24),pg_temp.k(151),pg_temp.k(51));
SET LOCAL ROLE authenticated;
SELECT lives_ok('SELECT public.start_scheduled_classroom(pg_temp.k(201))','assigned host starts');
SELECT ok((SELECT is_active AND started_at IS NOT NULL AND ended_at IS NULL FROM meetings WHERE id=pg_temp.k(201)),'same scheduled row is live');
SELECT set_config('test.started',(SELECT started_at::text FROM meetings WHERE id=pg_temp.k(201)),true);
SELECT lives_ok('SELECT public.start_scheduled_classroom(pg_temp.k(201))','repeated start is idempotent');
SELECT is((SELECT started_at::text FROM meetings WHERE id=pg_temp.k(201)),current_setting('test.started'),'repeated start preserves timestamp');
UPDATE meetings SET is_active=false WHERE id=pg_temp.k(201);
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(201))','22023',NULL,'ended class cannot restart');

-- Preserve the existing Program Head restriction even in a privileged RPC.
RESET ROLE;
INSERT INTO users(id,role,organization_id,institution_id,department_id,is_active)
  VALUES (pg_temp.k(28),'PROGRAM_HEAD',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true);
INSERT INTO subjects(id,institution_id,program_id,name,code,semester)
  VALUES (pg_temp.k(153),pg_temp.k(11),NULL,'Shared course','TEST53',1);
INSERT INTO faculty_subjects(institution_id,faculty_id,subject_id,section_id)
  VALUES (pg_temp.k(11),pg_temp.k(28),pg_temp.k(151),pg_temp.k(51)),
    (pg_temp.k(11),pg_temp.k(28),pg_temp.k(153),pg_temp.k(51));
INSERT INTO meetings(id,institution_id,subject_id,section_id,faculty_id,meeting_code,title,meeting_type,is_active,scheduled_start,scheduled_end)
  VALUES (pg_temp.k(204),pg_temp.k(11),pg_temp.k(151),pg_temp.k(51),pg_temp.k(28),'scheduled-head','Program class','scheduled',false,now()-interval '1 minute',now()+interval '10 minutes'),
    (pg_temp.k(205),pg_temp.k(11),pg_temp.k(153),pg_temp.k(51),pg_temp.k(28),'scheduled-shared','Shared class','scheduled',false,now()-interval '1 minute',now()+interval '10 minutes');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(28);
SELECT is((SELECT count(*)::int FROM meetings WHERE id=pg_temp.k(205)),0,'Program Head cannot see program-neutral reserved room');
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(205))','42501',NULL,'start preserves Program Head room restrictions');
SELECT lives_ok('SELECT public.start_scheduled_classroom(pg_temp.k(204))','Program Head with teaching duty can start scoped room');
SELECT ok((SELECT is_active AND started_at IS NOT NULL FROM meetings WHERE id=pg_temp.k(204)),'scoped Program Head room is visible and live');
RESET ROLE;
SELECT ok((SELECT NOT is_active AND started_at IS NULL FROM meetings WHERE id=pg_temp.k(205)),'denied start did not alter the reserved room');

-- The faculty subject route reads the actor's mapping and matching timetable
-- slot separately. A readable mapping alone does not authorize a classroom.
SELECT set_config('request.jwt.claim.sub','',true), set_config('request.jwt.claims','{}',true);
UPDATE users SET name='Department host' WHERE id=pg_temp.k(21);
INSERT INTO users(id,role,organization_id,institution_id,department_id,is_active)
  VALUES (pg_temp.k(27),'FACULTY',pg_temp.k(1),pg_temp.k(11),pg_temp.k(31),true);
INSERT INTO faculty_subjects(id,institution_id,faculty_id,subject_id,section_id)
  VALUES (pg_temp.k(211),pg_temp.k(11),pg_temp.k(21),pg_temp.k(151),NULL),
    (pg_temp.k(212),pg_temp.k(11),pg_temp.k(25),pg_temp.k(151),NULL),
    (pg_temp.k(213),pg_temp.k(11),pg_temp.k(21),pg_temp.k(153),pg_temp.k(51));
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester)
  VALUES (pg_temp.k(214),pg_temp.k(11),pg_temp.k(51),pg_temp.k(151),pg_temp.k(25),'Monday',1,1);
INSERT INTO meetings(id,institution_id,subject_id,section_id,faculty_id,meeting_code,title,meeting_type,is_active,scheduled_start,scheduled_end)
  VALUES (pg_temp.k(206),pg_temp.k(11),pg_temp.k(151),pg_temp.k(51),pg_temp.k(21),'hod-live','Department class','scheduled',false,now()-interval '1 minute',now()+interval '10 minutes'),
    (pg_temp.k(207),pg_temp.k(11),pg_temp.k(151),pg_temp.k(51),pg_temp.k(21),'hod-reserved','Reserved department class','scheduled',false,now()-interval '1 minute',now()+interval '10 minutes');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(21);
SELECT is((SELECT array_agg(id ORDER BY id) FROM faculty_subjects WHERE subject_id=pg_temp.k(151) AND section_id IS NULL),
  ARRAY[pg_temp.k(211)],'HOD can read their own sectionless mapping for the subject route');
SELECT throws_ok('SELECT pg_temp.host(21,51)','42501',NULL,'another teacher''s matching slot does not confer HOD teaching duty');
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(206))','42501',NULL,'HOD cannot start a reserved room without their own matching slot');
SELECT throws_ok($$INSERT INTO faculty_subjects(institution_id,faculty_id,subject_id,section_id)
  VALUES (pg_temp.k(11),pg_temp.k(27),pg_temp.k(151),NULL)$$,'42501',NULL,'sectionless mapping writes stay restricted');
WITH changed AS (
  UPDATE faculty_subjects SET faculty_id=pg_temp.k(27), section_id=pg_temp.k(51)
  WHERE id=pg_temp.k(211) RETURNING id
)
SELECT is((SELECT count(*) FROM changed),0::bigint,'HOD cannot convert the readable mapping to a section assignment');
WITH removed AS (DELETE FROM faculty_subjects WHERE id=pg_temp.k(211) RETURNING id)
SELECT is((SELECT count(*) FROM removed),0::bigint,'HOD cannot delete the readable sectionless mapping');

RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true), set_config('request.jwt.claims','{}',true);
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester)
  VALUES (pg_temp.k(215),pg_temp.k(11),pg_temp.k(51),pg_temp.k(151),pg_temp.k(21),'Monday',2,1);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(21);
SELECT is((SELECT array_agg(s.id) FROM sections s WHERE s.id IN (
  SELECT t.section_id FROM timetable_slots t WHERE t.faculty_id=pg_temp.k(21) AND t.subject_id=pg_temp.k(151)
    AND EXISTS (SELECT FROM faculty_subjects f WHERE f.faculty_id=t.faculty_id
      AND f.subject_id=t.subject_id AND f.section_id IS NULL)
)),ARRAY[pg_temp.k(51)],'subject route can resolve the exact class from the HOD mapping and duty');
SELECT lives_ok('SELECT pg_temp.host(21,51)','HOD with sectionless mapping and matching slot can create a classroom');
SELECT lives_ok($$INSERT INTO meetings(institution_id,subject_id,section_id,faculty_id,meeting_code,title)
  VALUES (pg_temp.k(11),pg_temp.k(153),pg_temp.k(51),pg_temp.k(21),'hod-shared','Shared department class')$$,
  'HOD with an explicit in-department class assignment can host a shared subject without a slot');
SELECT lives_ok('SELECT public.start_scheduled_classroom(pg_temp.k(206))','timetabled HOD can start a reserved room');
SELECT ok((SELECT is_active FROM meetings WHERE id=pg_temp.k(206)),'active classroom is visible to the HOD host');
INSERT INTO meeting_participants(meeting_id,user_id) VALUES(pg_temp.k(206),pg_temp.k(21));
INSERT INTO meeting_messages(meeting_id,message) VALUES(pg_temp.k(206),'Host joined');
SELECT pg_temp.actor(22);
SELECT ok((SELECT is_active FROM meetings WHERE id=pg_temp.k(206)),'enrolled learner can see the active HOD classroom');
INSERT INTO meeting_participants(meeting_id,user_id) VALUES(pg_temp.k(206),pg_temp.k(22));
INSERT INTO meeting_messages(meeting_id,message) VALUES(pg_temp.k(206),'Learner joined');
SELECT is((SELECT count(*) FROM meeting_messages WHERE meeting_id=pg_temp.k(206)),2::bigint,'enrolled participant can read active HOD classroom chat');
SELECT pg_temp.actor(21);
SELECT is((SELECT count(*) FROM meeting_messages WHERE meeting_id=pg_temp.k(206)),2::bigint,'HOD host can read chat after joining');

RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true), set_config('request.jwt.claims','{}',true);
DELETE FROM timetable_slots WHERE id=pg_temp.k(215);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(21);
SELECT is((SELECT count(*) FROM faculty_subjects WHERE id=pg_temp.k(211)),1::bigint,'timetable revocation leaves the in-scope subject mapping readable');
SELECT is((SELECT count(*) FROM meetings WHERE id=pg_temp.k(206)),0::bigint,'timetable revocation hides the active room from its HOD host');
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(207))','42501',NULL,'timetable revocation prevents another scheduled start');
SELECT pg_temp.actor(22);
SELECT is((SELECT count(*) FROM meetings WHERE id=pg_temp.k(206)),0::bigint,'host timetable revocation hides the active room from the learner');

RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',true), set_config('request.jwt.claims','{}',true);
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester)
  VALUES (pg_temp.k(215),pg_temp.k(11),pg_temp.k(51),pg_temp.k(151),pg_temp.k(21),'Monday',2,1);
UPDATE programs SET department_id=pg_temp.k(32) WHERE id=pg_temp.k(41);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(21);
SELECT is((SELECT count(*) FROM faculty_subjects WHERE id=pg_temp.k(211)),0::bigint,'moving the program hides the former HOD''s sectionless mapping');
SELECT is((SELECT count(*) FROM meetings WHERE faculty_id=pg_temp.k(21)),0::bigint,'program move hides all former HOD rooms including the shared class');
SELECT throws_ok($$INSERT INTO meetings(institution_id,subject_id,section_id,faculty_id,meeting_code,title)
  VALUES (pg_temp.k(11),pg_temp.k(151),pg_temp.k(51),pg_temp.k(21),'hod-moved','Moved department class')$$,
  '42501',NULL,'stale matching duty cannot create a classroom after a program move');
SELECT throws_ok('SELECT public.start_scheduled_classroom(pg_temp.k(207))','42501',NULL,'stale matching duty cannot start a reserved room after a program move');
WITH ended AS (UPDATE meetings SET is_active=false WHERE id=pg_temp.k(206) RETURNING id)
SELECT is((SELECT count(*) FROM ended),0::bigint,'the former HOD cannot end the classroom after a program move');
SELECT is((SELECT count(*) FROM meeting_messages WHERE meeting_id=pg_temp.k(206)),0::bigint,'program move hides chat from the former HOD host');
SELECT throws_ok($$INSERT INTO meeting_messages(meeting_id,message) VALUES(pg_temp.k(206),'Former host')$$,
  '42501',NULL,'existing host participation cannot bypass current department scope for chat');
SELECT pg_temp.actor(22);
SELECT is((SELECT count(*) FROM meetings WHERE id=pg_temp.k(206)),0::bigint,'program move hides the active room from its still-enrolled learner');
SELECT is((SELECT count(*) FROM meeting_participants WHERE meeting_id=pg_temp.k(206)),0::bigint,'program move hides learner participation');
SELECT is((SELECT count(*) FROM meeting_messages WHERE meeting_id=pg_temp.k(206)),0::bigint,'program move hides chat from the enrolled learner');
SELECT throws_ok($$INSERT INTO meeting_messages(meeting_id,message) VALUES(pg_temp.k(206),'Still enrolled')$$,
  '42501',NULL,'existing learner participation cannot bypass host scope for chat');
RESET ROLE;
SELECT ok((SELECT is_active FROM meetings WHERE id=pg_temp.k(206)),'revocation leaves the stored active room intact');
SELECT ok((SELECT NOT is_active AND started_at IS NULL FROM meetings WHERE id=pg_temp.k(207)),'denied former HOD start leaves the reserved room intact');
SELECT * FROM finish();
ROLLBACK;
