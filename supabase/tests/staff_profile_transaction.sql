BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95990000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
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
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(30),'Other campus',pg_temp.k(3));
SELECT throws_ok($$SELECT public.update_staff_profile(pg_temp.k(15),pg_temp.k(12),'{}')$$,'42501',NULL,'inactive actor denied');
SELECT throws_ok($$SELECT public.update_staff_profile(pg_temp.k(11),pg_temp.k(12),'{}')$$,'P0002',NULL,'cross campus target denied');
SELECT throws_ok($$SELECT public.update_staff_profile(pg_temp.k(10),pg_temp.k(12),'{"role":"STUDENT"}')$$,'22023',NULL,'invalid role denied');
SELECT throws_ok(format('SELECT public.update_staff_profile(%L,%L,%L)',pg_temp.k(10),pg_temp.k(12),jsonb_build_object('department_id',pg_temp.k(30))),'22023',NULL,'cross campus department denied');
CREATE FUNCTION pg_temp.fail_staff_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic storage failure'; END $$;
CREATE TRIGGER fail_staff_write BEFORE INSERT OR UPDATE ON public.staff FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_staff_write();
SELECT throws_ok($$SELECT public.update_staff_profile(pg_temp.k(10),pg_temp.k(12),'{"name":"Changed","employee_id":"E123","is_timetable_builder":true}')$$,'P0001','synthetic storage failure','storage failure aborts entire update');
SELECT isnt((SELECT name FROM users WHERE id=pg_temp.k(12)),'Changed','failed write rolls back profile');
SELECT is((SELECT count(*)::int FROM user_permissions up JOIN permissions p ON p.id=up.permission_id WHERE up.user_id=pg_temp.k(12) AND p.name='timetable_builder'),0,'failed write grants nothing');
DROP TRIGGER fail_staff_write ON public.staff;
SELECT lives_ok($$SELECT public.update_staff_profile(pg_temp.k(10),pg_temp.k(12),'{"name":"Changed","employee_id":" E123 ","is_timetable_builder":true}')$$,'combined update succeeds');
SELECT is((SELECT employee_id FROM staff WHERE id=pg_temp.k(12)),'E123','employee id stored');
SELECT is((SELECT count(*)::int FROM user_permissions up JOIN permissions p ON p.id=up.permission_id WHERE up.user_id=pg_temp.k(12) AND p.name='timetable_builder'),1,'one timetable grant');
SELECT lives_ok($$SELECT public.update_staff_profile(pg_temp.k(10),pg_temp.k(12),'{"is_timetable_builder":true}')$$,'repeat grant is safe');
SELECT is((SELECT count(*)::int FROM user_permissions up JOIN permissions p ON p.id=up.permission_id WHERE up.user_id=pg_temp.k(12) AND p.name='timetable_builder'),1,'repeat does not duplicate grant');
SELECT ok((SELECT membership_revision > 1 FROM users WHERE id=pg_temp.k(12)),'changes advance staff revision');
SELECT throws_ok($$SELECT public.suspend_staff(pg_temp.k(10),pg_temp.k(12),1)$$,'23505',NULL,'old suspension review is stale');
SELECT * FROM finish(); ROLLBACK;
