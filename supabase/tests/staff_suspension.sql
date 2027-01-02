BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95980000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Staff test');
INSERT INTO institutions(id,name,organization_id) VALUES
  (pg_temp.k(2),'Campus A',pg_temp.k(1)),(pg_temp.k(3),'Campus B',pg_temp.k(1));
INSERT INTO users(id,role,organization_id,institution_id,is_active) VALUES
  (pg_temp.k(10),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(2),true),
  (pg_temp.k(11),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(3),true),
  (pg_temp.k(12),'FACULTY',pg_temp.k(1),pg_temp.k(2),true),
  (pg_temp.k(13),'PROGRAM_HEAD',pg_temp.k(1),pg_temp.k(2),true),
  (pg_temp.k(14),'STUDENT',pg_temp.k(1),pg_temp.k(2),true),
  (pg_temp.k(15),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(2),false),
  (pg_temp.k(16),'FACULTY',pg_temp.k(1),pg_temp.k(2),NULL);
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(20),'Department',pg_temp.k(2));
INSERT INTO programs(id,name,department_id,institution_id) VALUES(pg_temp.k(21),'Program',pg_temp.k(20),pg_temp.k(2));
INSERT INTO sections(id,name,institution_id,program_id,semester) VALUES(pg_temp.k(22),'Section',pg_temp.k(2),pg_temp.k(21),1);
INSERT INTO subjects(id,name,code,semester,institution_id,program_id) VALUES(pg_temp.k(23),'Subject','STF',1,pg_temp.k(2),pg_temp.k(21));
INSERT INTO faculty_subjects(faculty_id,institution_id,section_id,subject_id) VALUES(pg_temp.k(12),pg_temp.k(2),pg_temp.k(22),pg_temp.k(23));
INSERT INTO timetable_slots(id,institution_id,faculty_id,subject_id,section_id,day,period) VALUES(pg_temp.k(25),pg_temp.k(2),pg_temp.k(12),pg_temp.k(23),pg_temp.k(22),'Monday',1);
INSERT INTO assignments(id,title,faculty_id,subject_id,section_ids) VALUES(pg_temp.k(24),'Retained',pg_temp.k(12),pg_temp.k(23),ARRAY[pg_temp.k(22)]);
INSERT INTO program_head_assignments(head_id,program_id,institution_id) VALUES(pg_temp.k(13),pg_temp.k(21),pg_temp.k(2));
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT public.suspend_staff(pg_temp.k(10),pg_temp.k(12),1)$$,'42501',NULL,'direct clients cannot supply an actor');
RESET ROLE;
SELECT throws_ok($$SELECT public.suspend_staff(pg_temp.k(15),pg_temp.k(12),1)$$,'42501',NULL,'inactive administrator denied');
SELECT throws_ok($$SELECT public.suspend_staff(pg_temp.k(11),pg_temp.k(12),1)$$,'P0002',NULL,'cross campus denied');
SELECT throws_ok($$SELECT public.suspend_staff(pg_temp.k(10),pg_temp.k(14),1)$$,'P0002',NULL,'student target denied');
SELECT throws_ok($$SELECT public.suspend_staff(pg_temp.k(10),pg_temp.k(12),2)$$,'23505',NULL,'stale review denied');
SELECT ok((SELECT is_active FROM users WHERE id=pg_temp.k(12)),'denied requests leave account active');
CREATE FUNCTION pg_temp.fail_staff_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN IF NEW.action='staff_suspended' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$;
CREATE TRIGGER fail_staff_audit BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_staff_audit();
SELECT throws_ok($$SELECT public.suspend_staff(pg_temp.k(10),pg_temp.k(12),1)$$,'P0001','synthetic audit failure','audit failure aborts suspension');
SELECT ok((SELECT is_active FROM users WHERE id=pg_temp.k(12)),'audit failure rolls back status');
DROP TRIGGER fail_staff_audit ON public.audit_logs;
SELECT lives_ok($$SELECT public.suspend_staff(pg_temp.k(10),pg_temp.k(12),1)$$,'staff suspension succeeds');
SELECT ok(NOT (SELECT is_active FROM users WHERE id=pg_temp.k(12)),'account suspended');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(12)::text,true);
SET LOCAL ROLE authenticated;
SELECT is(public.current_user_role(),NULL::text,'existing session loses active role on suspension');
SELECT is(public.current_user_can_manage_subject(pg_temp.k(23),pg_temp.k(22)),false,'existing session loses teaching authority');
RESET ROLE;
SELECT is((SELECT membership_revision FROM users WHERE id=pg_temp.k(12)),2,'revision advanced');
SELECT is((SELECT count(*) FROM faculty_subjects WHERE faculty_id=pg_temp.k(12)),1::bigint,'teaching assignment retained');
SELECT is((SELECT count(*) FROM assignments WHERE faculty_id=pg_temp.k(12)),1::bigint,'academic history retained');
SELECT is((SELECT faculty_id FROM timetable_slots WHERE id=pg_temp.k(25)),pg_temp.k(12),'actual timetable faculty reference retained');
SELECT is((SELECT count(*) FROM audit_logs WHERE user_id=pg_temp.k(10) AND entity_id=pg_temp.k(12) AND action='staff_suspended'),1::bigint,'one audit entry');
SELECT throws_ok($$SELECT public.suspend_staff(pg_temp.k(10),pg_temp.k(12),1)$$,'23505',NULL,'retry cannot repeat suspension');
SELECT is((SELECT count(*) FROM audit_logs WHERE entity_id=pg_temp.k(12) AND action='staff_suspended'),1::bigint,'retry does not duplicate audit');
SELECT lives_ok($$SELECT public.suspend_staff(pg_temp.k(10),pg_temp.k(13),1)$$,'program head suspension succeeds');
SELECT is((SELECT count(*) FROM program_head_assignments WHERE head_id=pg_temp.k(13)),0::bigint,'program oversight revoked by existing rule');
SELECT throws_ok($$SELECT public.restore_staff(pg_temp.k(11),pg_temp.k(13),2)$$,'P0002',NULL,'cross campus restoration denied');
SELECT throws_ok($$SELECT public.restore_staff(pg_temp.k(10),pg_temp.k(13),1)$$,'23505',NULL,'stale restoration denied');
SELECT lives_ok($$SELECT public.restore_staff(pg_temp.k(10),pg_temp.k(13),2)$$,'staff restoration succeeds');
SELECT ok((SELECT is_active FROM users WHERE id=pg_temp.k(13)),'restored status persisted');
SELECT is((SELECT count(*) FROM audit_logs WHERE entity_id=pg_temp.k(13) AND action='staff_restored'),1::bigint,'restoration audited');
INSERT INTO permissions(id,name) VALUES(pg_temp.k(26),'timetable_builder') ON CONFLICT (name) DO NOTHING;
INSERT INTO user_permissions(user_id,permission_id)
SELECT pg_temp.k(12),id FROM permissions WHERE name='timetable_builder';
SELECT is((SELECT membership_revision FROM users WHERE id=pg_temp.k(12)),3,'retained timetable permission advances staff revision');
SELECT throws_ok($$SELECT public.restore_staff(pg_temp.k(10),pg_temp.k(12),2)$$,'23505',NULL,'previous review cannot restore after a timetable grant');
SELECT lives_ok($$SELECT public.restore_staff(pg_temp.k(10),pg_temp.k(12),3)$$,'fresh faculty review can restore');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(16)::text,true);
SET LOCAL ROLE authenticated;
SELECT is(public.current_user_role(),NULL::text,'legacy unset staff state denies ordinary access');
RESET ROLE;
SELECT lives_ok($$SELECT public.restore_staff(pg_temp.k(10),pg_temp.k(16),1)$$,'legacy staff can be explicitly restored');
SELECT ok((SELECT is_active FROM users WHERE id=pg_temp.k(16)),'restore sets an explicit active marker');
SELECT is((SELECT metadata->'previous_active' FROM audit_logs WHERE entity_id=pg_temp.k(16)
  AND action='staff_restored'),'null'::jsonb,'legacy prior status retained in audit');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(12)::text,true);
SELECT is((SELECT count(*) FROM faculty_subjects WHERE faculty_id=pg_temp.k(12)),1::bigint,'retained teaching duty remains after restoration');
SET LOCAL ROLE authenticated;
SELECT is(public.current_user_role(),'FACULTY','restored role applies to existing session');
SELECT is(public.current_user_can_manage_subject(pg_temp.k(23),pg_temp.k(22)),true,'retained teaching authority resumes');
RESET ROLE;
SELECT is((SELECT count(*) FROM program_head_assignments WHERE head_id=pg_temp.k(13)),0::bigint,'restoration does not restore oversight');
SELECT * FROM finish();
ROLLBACK;
