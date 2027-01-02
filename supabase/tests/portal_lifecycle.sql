BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('96000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES (pg_temp.k(1),'Portal test');
INSERT INTO institutions(id,organization_id,name) VALUES (pg_temp.k(2),pg_temp.k(1),'Portal campus');
INSERT INTO users(id,role,organization_id,institution_id,is_active) VALUES
 (pg_temp.k(3),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(2),true),
 (pg_temp.k(4),'STUDENT',pg_temp.k(1),pg_temp.k(2),true),
 (pg_temp.k(5),'STUDENT',pg_temp.k(1),pg_temp.k(2),true),
 (pg_temp.k(6),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(2),false);
INSERT INTO students(id,institution_id) VALUES (pg_temp.k(4),pg_temp.k(2)),(pg_temp.k(5),pg_temp.k(2));
SELECT ok(NOT has_function_privilege('authenticated','public.change_student_portal(uuid,uuid,uuid,text,uuid,text)','EXECUTE'),'browser role cannot call privileged transition');
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(3),'invite',NULL,repeat('a',64))).status,'INVITED','invite is saved');
CREATE TEMP TABLE initial_version AS SELECT lifecycle_version AS v FROM student_portal_access WHERE student_id=pg_temp.k(4);
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(4),'bootstrap',NULL,NULL)).status,'INVITED','old session cannot activate new invitation');
SELECT throws_ok($$SELECT public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(4),'activate',NULL,repeat('b',64))$$,'42501',NULL,'wrong proof cannot activate');
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(3),'deactivate',NULL,NULL)).status,'DEACTIVATED','administrator deactivates');
SELECT ok(NOT (SELECT is_active FROM users WHERE id=pg_temp.k(4)),'deactivation disables account');
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(4),'activate',NULL,repeat('a',64))).status,NULL,'old callback cannot activate disabled account');
SELECT throws_ok($$SELECT public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(3),'invite',(SELECT v FROM initial_version),repeat('c',64))$$,'40001',NULL,'stale prepared invitation cannot reverse deactivation');
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(3),'deactivate',NULL,NULL)).status,'DEACTIVATED','deactivation retry is idempotent');
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(3),'invite',(SELECT lifecycle_version FROM student_portal_access WHERE student_id=pg_temp.k(4)),repeat('c',64))).status,'INVITED','explicit reinvitation restores invited state');
SELECT ok(NOT (SELECT is_active FROM users WHERE id=pg_temp.k(4)),'reinvitation does not enable old session');
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(4),'bootstrap',NULL,NULL)).status,NULL,'old session cannot activate reinvitation');
SELECT throws_ok($$SELECT public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(4),'activate',NULL,repeat('a',64))$$,'42501',NULL,'old proof cannot activate reinvitation');
UPDATE student_portal_setup_proofs SET expires_at=clock_timestamp()-interval '1 second' WHERE student_id=pg_temp.k(4);
SELECT throws_ok($$SELECT public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(4),'activate',NULL,repeat('c',64))$$,'42501',NULL,'expired proof cannot activate');
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(3),'invite',(SELECT lifecycle_version FROM student_portal_access WHERE student_id=pg_temp.k(4)),repeat('d',64))).status,'INVITED','resend replaces expired proof');
SELECT throws_ok($$SELECT public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(4),'activate',NULL,repeat('c',64))$$,'42501',NULL,'resend invalidates previous proof');
SELECT is((public.change_student_portal(pg_temp.k(4),pg_temp.k(2),pg_temp.k(4),'activate',NULL,repeat('d',64))).status,'ACTIVE','current proof activates');
SELECT ok((SELECT is_active FROM users WHERE id=pg_temp.k(4)),'activated profile remains active');
SELECT is((SELECT count(*)::int FROM student_portal_setup_proofs WHERE student_id=pg_temp.k(4)),0,'activation consumes proof');
SELECT is((SELECT count(*)::int FROM audit_logs WHERE entity_id=pg_temp.k(4) AND action='STUDENT_PORTAL_DEACTIVATED'),1,'retry produces one audit event');
SELECT throws_ok($$SELECT public.change_student_portal(pg_temp.k(5),pg_temp.k(2),pg_temp.k(6),'invite',NULL,repeat('d',64))$$,'42501',NULL,'inactive administrator denied');
SELECT throws_ok($$SELECT public.change_student_portal(pg_temp.k(5),pg_temp.k(2),pg_temp.k(4),'bootstrap',NULL,NULL)$$,'42501',NULL,'different student cannot bootstrap');
SELECT is((public.change_student_portal(pg_temp.k(5),pg_temp.k(2),pg_temp.k(5),'bootstrap',NULL,NULL)).status,'ACTIVE','active legacy student without row can bootstrap');
-- A failing audit insert must roll back both state and account update.
CREATE FUNCTION pg_temp.reject_portal_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.entity_id=pg_temp.k(5) THEN RAISE EXCEPTION 'synthetic audit failure'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reject_portal_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_portal_audit();
SELECT throws_ok($$SELECT public.change_student_portal(pg_temp.k(5),pg_temp.k(2),pg_temp.k(3),'deactivate',NULL,NULL)$$,'P0001','synthetic audit failure','audit failure aborts transition');
SELECT is((SELECT status FROM student_portal_access WHERE student_id=pg_temp.k(5)),'ACTIVE','portal state rolls back on audit failure');
SELECT ok((SELECT is_active FROM users WHERE id=pg_temp.k(5)),'profile rolls back on audit failure');
SELECT * FROM finish();
ROLLBACK;
