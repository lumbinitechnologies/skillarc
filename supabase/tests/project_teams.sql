BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.q(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95920000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.q(1),'Project allocations');
INSERT INTO institutions(id,name,organization_id,academic_time_zone)
 VALUES(pg_temp.q(2),'Teaching',pg_temp.q(1),'Asia/Kolkata');
INSERT INTO users(id,role,organization_id,institution_id,is_active)
 SELECT pg_temp.q(n),CASE WHEN n=3 THEN 'FACULTY' ELSE 'STUDENT' END,pg_temp.q(1),pg_temp.q(2),n<>6
   FROM generate_series(3,6) n;
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.q(7),'Surveys',pg_temp.q(2));
INSERT INTO programs(id,name,department_id,institution_id) VALUES(pg_temp.q(8),'Surveyors',pg_temp.q(7),pg_temp.q(2));
INSERT INTO sections(id,name,institution_id,program_id,semester) VALUES(pg_temp.q(9),'Group',pg_temp.q(2),pg_temp.q(8),1);
INSERT INTO subjects(id,name,code,semester,institution_id,program_id)
 VALUES(pg_temp.q(10),'Navigation','NAV',1,pg_temp.q(2),pg_temp.q(8));
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id)
 VALUES(pg_temp.q(3),pg_temp.q(2),pg_temp.q(9),pg_temp.q(10));
INSERT INTO students(id,program_id,institution_id,section_id,semester)
 SELECT pg_temp.q(n),pg_temp.q(8),pg_temp.q(2),pg_temp.q(9),1 FROM generate_series(4,6) n;
INSERT INTO subjects(id,name,code,semester,institution_id,program_id)
 VALUES(pg_temp.q(11),'Elevation','HGT',1,pg_temp.q(2),pg_temp.q(8));
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id)
 VALUES(pg_temp.q(3),pg_temp.q(2),pg_temp.q(9),pg_temp.q(11));
INSERT INTO projects(id,title,faculty_id)
 VALUES (pg_temp.q(12),'Historic project',pg_temp.q(3));
INSERT INTO project_groups(id,project_id,group_name) VALUES(pg_temp.q(13),pg_temp.q(12),'Historic team');
INSERT INTO group_members(group_id,student_id) VALUES(pg_temp.q(13),pg_temp.q(4));

CREATE FUNCTION pg_temp.team(name text,student int) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
 SELECT jsonb_build_object('name',name,'memberIds',jsonb_build_array(pg_temp.q(student)))
$$;
CREATE FUNCTION pg_temp.save(groups jsonb) RETURNS uuid LANGUAGE sql AS $$
 SELECT publish_project_teams(pg_temp.q(10),pg_temp.q(9),pg_temp.q(20),'Survey','Watch water',groups)
$$;
CREATE FUNCTION pg_temp.save() RETURNS uuid LANGUAGE sql AS $$
 SELECT pg_temp.save(jsonb_build_array(pg_temp.team('West',4),pg_temp.team('East',5)))
$$;
CREATE FUNCTION pg_temp.notice(team uuid,version int) RETURNS integer LANGUAGE sql AS $$
 SELECT send_team_notice(pg_temp.q(10),team,version,pg_temp.q(21),'Plan','Before class')
$$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.q(3)::text,true);
SELECT is(jsonb_array_length(my_project_classes()),2,'two subjects in one section stay distinct');
SELECT is(jsonb_array_length(project_team_roster(pg_temp.q(11),pg_temp.q(9))),2,'only active current students');
SELECT is((SELECT count(*) FROM projects WHERE subject_id IS NULL),1::bigint,'owner retains unlinked history');
SELECT throws_ok($$SELECT revise_project_team(pg_temp.q(10),pg_temp.q(13),1,'Inferred',ARRAY[pg_temp.q(4)])$$,
 '42501',NULL,'no guessed subject for a legacy edit');
SELECT throws_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.team('A',4),pg_temp.team('B',6)))$$,
 '23514',NULL,'inactive last member refuses entire publication');
SELECT is((SELECT count(*) FROM projects WHERE subject_id IS NOT NULL),0::bigint,'no partial publication');
SELECT throws_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.team('A',4),pg_temp.team('B',4)))$$,
 '23514',NULL,'one learner cannot be assigned twice');
SELECT throws_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.team('A',4),pg_temp.team('a ',5)))$$,
 '23514',NULL,'duplicate normalized group names refused');
SELECT lives_ok('SELECT pg_temp.save()','owner publishes');
SELECT lives_ok('SELECT pg_temp.save()','intentional retry is idempotent');
SELECT is((SELECT count(*) FROM projects WHERE subject_id IS NOT NULL),1::bigint,'one project');
SELECT is((SELECT count(*) FROM project_groups WHERE project_id=pg_temp.save()),2::bigint,'both groups');
SELECT throws_ok($$SELECT pg_temp.save(jsonb_build_array(pg_temp.team('New',4)))$$,'23505',NULL,'request key cannot change body');
SELECT set_config('team.west',(SELECT id::text FROM project_groups WHERE group_name='West'),true);
SELECT set_config('team.east',(SELECT id::text FROM project_groups WHERE group_name='East'),true);
SELECT throws_ok($$SELECT revise_project_team(pg_temp.q(10),current_setting('team.west')::uuid,1,'Both',ARRAY[pg_temp.q(4),pg_temp.q(5)])$$,
 '23514',NULL,'other team membership preserved on error');
SELECT is(revise_project_team(pg_temp.q(10),current_setting('team.west')::uuid,1,'Delta',ARRAY[pg_temp.q(4)]),
 2,'revision advances on successful edit');
SELECT throws_ok($$SELECT revise_project_team(pg_temp.q(10),current_setting('team.west')::uuid,1,'Old',ARRAY[pg_temp.q(4)])$$,
 '40001',NULL,'stale write refused');
SELECT throws_ok($$SELECT pg_temp.notice(current_setting('team.west')::uuid,1)$$,'40001',NULL,'cannot use stale recipients');
SELECT is(pg_temp.notice(current_setting('team.west')::uuid,2),1,'one current recipient');
SELECT is(pg_temp.notice(current_setting('team.west')::uuid,2),1,'same result on retry');
SELECT throws_ok('DELETE FROM group_members','42501',NULL,'no raw membership changes');
SELECT throws_ok('SELECT * FROM skillarc_private.team_requests','42501',NULL,'private requests');

SELECT set_config('request.jwt.claim.sub',pg_temp.q(4)::text,true);
SELECT is((SELECT count(*) FROM projects),1::bigint,'learner sees only linked project, not unclassified history');
SELECT is((SELECT count(*) FROM project_groups),1::bigint,'only own team');
SELECT is((SELECT count(*) FROM group_members),1::bigint,'only current teammates');
SELECT is(my_project_teams()#>>'{0,group,group_name}','Delta','new name visible to member');
SELECT ok(my_project_teams()::text NOT LIKE '%email%','minimal projection');
SELECT is((SELECT count(*) FROM notifications WHERE title='Plan'),1::bigint,'only one notification');
SELECT is(my_project_classes(),'[]'::jsonb,'learner cannot assign');
SELECT throws_ok('SELECT pg_temp.save()','42501',NULL,'student cannot create a project');
SELECT throws_ok('SELECT project_team_roster(pg_temp.q(10),pg_temp.q(9))','42501',NULL,'no roster for learner');
SELECT throws_ok($$SELECT pg_temp.notice(current_setting('team.west')::uuid,2)$$,'42501',NULL,'no student notices');
SELECT throws_ok($$UPDATE project_groups SET group_name='Changed'$$,'42501',NULL,'no raw name edit');
SELECT set_config('request.jwt.claim.sub',pg_temp.q(5)::text,true);
SELECT is(my_project_teams()#>>'{0,group,group_name}','East','different member of same project');
SELECT is((SELECT count(*) FROM notifications WHERE title='Plan'),0::bigint,'no notice for other team');
SELECT set_config('request.jwt.claim.sub',pg_temp.q(6)::text,true);
SELECT is(my_project_teams(),'[]'::jsonb,'inactive account has no access');
RESET ROLE;
UPDATE users SET is_active=false WHERE id=pg_temp.q(4);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.q(4)::text,true);
SELECT is(my_project_teams(),'[]'::jsonb,'revocation immediate');
SELECT is((SELECT count(*) FROM group_members),0::bigint,'raw view follows revocation');
RESET ROLE;
DELETE FROM faculty_subjects WHERE faculty_id=pg_temp.q(3) AND subject_id=pg_temp.q(10);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.q(3)::text,true);
SELECT throws_ok('SELECT pg_temp.save()','42501',NULL,'reassignment removes publication and replay access');
SELECT is((SELECT count(*) FROM projects WHERE subject_id IS NOT NULL),0::bigint,'reassignment removes previous project');
SELECT is(jsonb_array_length(my_project_classes()),1,'unrelated teaching duty remains');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
