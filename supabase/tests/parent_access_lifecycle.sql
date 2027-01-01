BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();

CREATE FUNCTION pg_temp.k(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('79be6da7-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Parent lifecycle institution');
INSERT INTO institutions(id,name,organization_id)
  VALUES(pg_temp.k(2),'Local campus',pg_temp.k(1)),(pg_temp.k(3),'Other campus',pg_temp.k(1));
INSERT INTO auth.users(id,email) VALUES(pg_temp.k(12),'guardian@parents-fixture.invalid');
INSERT INTO users(id,name,email,role,organization_id,institution_id,is_active)
  VALUES(pg_temp.k(10),'Local admin','lifecycle-admin@parents-fixture.invalid','INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(2),true),
        (pg_temp.k(11),'Foreign admin','foreign-campus@parents-fixture.invalid','INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(3),true),
        (pg_temp.k(12),'Guardian','guardian@parents-fixture.invalid','PARENT',pg_temp.k(1),pg_temp.k(2),true),
        (pg_temp.k(13),'Learner','learner@parents-fixture.invalid','STUDENT',pg_temp.k(1),pg_temp.k(2),true),
        (pg_temp.k(14),'Unbound parent','unbound@parents-fixture.invalid','PARENT',pg_temp.k(1),pg_temp.k(2),false);
INSERT INTO students(id,institution_id) VALUES(pg_temp.k(13),pg_temp.k(2));
INSERT INTO parent_student_relations(parent_id,student_id,relationship)
  VALUES(pg_temp.k(12),pg_temp.k(13),'Guardian');

SELECT ok(NOT has_function_privilege('authenticated','public.set_parent_access(uuid,uuid,integer,boolean)','EXECUTE'),'browser cannot bypass direct role and account checks');
SELECT throws_ok('SELECT set_parent_access(pg_temp.k(11),pg_temp.k(12),1,false)','P0002',NULL,'foreign campus holder cannot suspend');
SELECT throws_ok('SELECT set_parent_access(pg_temp.k(12),pg_temp.k(12),1,false)','42501',NULL,'guardian cannot manage membership');
SELECT throws_ok('SELECT set_parent_access(pg_temp.k(10),pg_temp.k(14),1,true)','23514',NULL,'identity without Auth proof cannot restore');
SELECT is(set_parent_access(pg_temp.k(10),pg_temp.k(12),1,false),'{"is_active":false,"membership_revision":2}'::jsonb,'suspend exactly once');
SELECT is(set_parent_access(pg_temp.k(10),pg_temp.k(12),1,false),'{"is_active":false,"membership_revision":2}'::jsonb,'repeat a committed suspension without changing revision');
SELECT throws_ok('SELECT set_parent_access(pg_temp.k(10),pg_temp.k(12),1,true)','23505',NULL,'stale review cannot restore');
SELECT is((SELECT count(*)::int FROM auth.users WHERE id=pg_temp.k(12)),1,'keep the original Auth user');
SELECT is((SELECT count(*)::int FROM parent_student_relations WHERE parent_id=pg_temp.k(12)),1,'retain reviewed relationship');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(12)::text,true);
SELECT ok(NOT public.user_is_linked_student(pg_temp.k(13)),'suspended account loses linked learner right');
SELECT is(set_parent_access(pg_temp.k(10),pg_temp.k(12),2,true),'{"is_active":true,"membership_revision":3}'::jsonb,'restore original membership');
SELECT ok(public.user_is_linked_student(pg_temp.k(13)),'current original relation authorizes restored guardian');
SELECT results_eq(
  'SELECT action FROM audit_logs WHERE entity_id=pg_temp.k(12) AND user_id=pg_temp.k(10) ORDER BY action',
  ARRAY['parent_access_restored','parent_access_suspended']::text[],'audit each real change once');
SELECT * FROM finish();
ROLLBACK;
