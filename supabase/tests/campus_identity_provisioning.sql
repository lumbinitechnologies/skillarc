BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('ad660000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name,features) VALUES (pg_temp.k(1),'Test group',ARRAY['direct_onboarding']);
INSERT INTO institutions(id,name,organization_id) VALUES
  (pg_temp.k(2),'Test campus',pg_temp.k(1)),(pg_temp.k(3),'Other campus',pg_temp.k(1));
INSERT INTO users(id,role,organization_id,institution_id,is_active) VALUES
  (pg_temp.k(4),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(2),true),
  (pg_temp.k(5),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(2),true),
  (pg_temp.k(6),'ORG_ADMIN',pg_temp.k(1),NULL,true);
CREATE FUNCTION pg_temp.apply(details jsonb, done jsonb DEFAULT NULL, actor int DEFAULT 4, campus int DEFAULT 2)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT provision_campus_identity(pg_temp.k(actor),pg_temp.k(1),pg_temp.k(campus),details,done)
$$;
CREATE FUNCTION pg_temp.invited(n int,address text,marker text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO auth.users(id,email,created_at,invited_at,raw_user_meta_data)
    VALUES (pg_temp.k(n),address,clock_timestamp(),clock_timestamp(),jsonb_build_object('campus_reservation',marker))
$$;
CREATE FUNCTION pg_temp.learner() RETURNS jsonb LANGUAGE sql AS $$
  SELECT '{"source":"create","role":"STUDENT","name":"Learner","email":"learner@campus.invalid",
    "placement":{"registration_number":"RETRY-1","semester":2},
    "guardian":{"name":"Guardian","email":"guardian@campus.invalid","relationship":"Mother"}}'::jsonb
$$;
CREATE FUNCTION pg_temp.done() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id',pg_temp.k(20),'guardian_id',pg_temp.k(21))
$$;
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner())$$,'42501',NULL,'browser cannot supply a trusted actor');
RESET ROLE;
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner(),NULL,6)$$,'42501',NULL,'direct creation is campus-admin only');
SELECT set_config('test.reservation',pg_temp.apply(pg_temp.learner())::text,true);
SELECT pg_temp.invited(20,'learner@campus.invalid',current_setting('test.reservation')::jsonb->>'binding');
SELECT is(pg_temp.apply(pg_temp.learner())->>'id',pg_temp.k(20)::text,'retry after lost provider acknowledgement finds exact subject');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner(),pg_temp.done())$$,'23505',NULL,'guardian must also be verified');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner(),NULL,5)$$,'23505',NULL,'another authorized actor cannot take over');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner()||'{"guardian":null}'::jsonb)$$,'23505',NULL,'changed descriptor cannot abandon the guardian');
SELECT throws_ok($$SELECT pg_temp.apply('{"name":"Other","email":"guardian@campus.invalid","role":"PARENT","source":"create"}')$$,
  '23505',NULL,'pending guardian cannot be claimed by a second operation');
SELECT pg_temp.invited(21,'guardian@campus.invalid',current_setting('test.reservation')::jsonb->>'guardian_binding');
SELECT is(pg_temp.apply(pg_temp.learner())->>'guardian_id',pg_temp.k(21)::text,'second interrupted Auth commit reuses one guardian');
UPDATE organizations SET features='{}' WHERE id=pg_temp.k(1);
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner(),pg_temp.done())$$,'42501',NULL,'feature checked at commit');
UPDATE organizations SET features=ARRAY['direct_onboarding'] WHERE id=pg_temp.k(1);
UPDATE auth.users SET last_sign_in_at=clock_timestamp() WHERE id=pg_temp.k(21);
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner(),pg_temp.done())$$,'23505',NULL,'used guardian identity is rejected');
UPDATE auth.users SET last_sign_in_at=NULL WHERE id=pg_temp.k(21);
CREATE FUNCTION pg_temp.reject_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'synthetic dependent failure'; END $$;
CREATE TRIGGER block_link BEFORE INSERT ON parent_student_relations FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_insert();
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner(),pg_temp.done())$$,'P0001','synthetic dependent failure','last write fails');
SELECT is((SELECT count(*) FROM users WHERE id IN (pg_temp.k(20),pg_temp.k(21))),0::bigint,'neither profile escaped');
SELECT is((SELECT count(*) FROM students WHERE id=pg_temp.k(20)),0::bigint,'placement rolled back');
DROP TRIGGER block_link ON parent_student_relations;
SELECT is(pg_temp.apply(pg_temp.learner(),pg_temp.done())->>'linked','true','exact retry commits both identities and relationship');
SELECT is((SELECT registration_number FROM students WHERE id=pg_temp.k(20)),'RETRY-1','student details intact');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.learner(),pg_temp.done())$$,'23505',NULL,'completed reservation cannot write twice');
SELECT is((SELECT count(*) FROM parent_student_relations WHERE parent_id=pg_temp.k(21) AND student_id=pg_temp.k(20)),1::bigint,'only one relation');

CREATE FUNCTION pg_temp.staff_details() RETURNS jsonb LANGUAGE sql AS $$
  SELECT '{"source":"import","role":"HOD","name":"Teacher","email":"teacher@campus.invalid",
    "faculty":{"employee":"RETRY-EMP","builder":true}}'::jsonb
$$;
SELECT pg_temp.invited(30,'teacher@campus.invalid','unrelated');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.staff_details())$$,'23505',NULL,'unrelated email-only Auth account never adopted');
DELETE FROM auth.users WHERE id=pg_temp.k(30);
SELECT pg_temp.invited(30,'teacher@campus.invalid',pg_temp.apply(pg_temp.staff_details(),NULL,6)->>'binding');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.staff_details(),NULL,6,3)$$,'23505',NULL,'same org admin cannot move the reservation');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.staff_details()||'{"role":"FACULTY"}'::jsonb,NULL,6)$$,'23505',NULL,'role bound');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.staff_details()||'{"faculty":{"builder":false}}'::jsonb,NULL,6)$$,'23505',NULL,'permissions bound');
SELECT pg_temp.invited(31,'ambiguous@campus.invalid',pg_temp.apply(pg_temp.staff_details(),NULL,6)->>'binding');
SELECT throws_ok($$SELECT pg_temp.apply(pg_temp.staff_details(),NULL,6)$$,'23505',NULL,'a duplicate marker at another email fails closed');
DELETE FROM auth.users WHERE id=pg_temp.k(31);
CREATE FUNCTION pg_temp.complete_staff() RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.apply(pg_temp.staff_details(),jsonb_build_object('id',pg_temp.k(30)),6)
$$;
CREATE TRIGGER block_grant BEFORE INSERT ON user_permissions FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_insert();
SELECT throws_ok($$SELECT pg_temp.complete_staff()$$,'P0001','synthetic dependent failure','grant failure aborts import');
SELECT is((SELECT count(*) FROM users WHERE id=pg_temp.k(30)),0::bigint,'faculty profile rolled back');
SELECT is((SELECT count(*) FROM staff WHERE id=pg_temp.k(30)),0::bigint,'employee detail rolled back');
DROP TRIGGER block_grant ON user_permissions;
SELECT is(pg_temp.complete_staff()->>'id',pg_temp.k(30)::text,'exact staff retry succeeds');
SELECT is((SELECT employee_id FROM staff WHERE id=pg_temp.k(30)),'RETRY-EMP','employee identifier saved');
SELECT is((SELECT count(*) FROM user_permissions WHERE user_id=pg_temp.k(30)),1::bigint,'permission granted once');
DELETE FROM user_permissions WHERE user_id=pg_temp.k(30);
SELECT throws_ok($$SELECT pg_temp.complete_staff()$$,'23505',NULL,'stale completion cannot restore permission');
SELECT is((SELECT count(*) FROM user_permissions WHERE user_id=pg_temp.k(30)),0::bigint,'grant remains revoked');

INSERT INTO users(id,role,organization_id,institution_id,is_active) VALUES
  (pg_temp.k(40),'STUDENT',pg_temp.k(1),pg_temp.k(2),true);
INSERT INTO students(id,institution_id) VALUES (pg_temp.k(40),pg_temp.k(2));
CREATE FUNCTION pg_temp.link() RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.apply(jsonb_build_object('source','import','role','PARENT','email','guardian@campus.invalid',
    'name','Guardian','existing_id',pg_temp.k(21),'relationship','Guardian','child',pg_temp.k(40)))
$$;
SELECT is(pg_temp.link()->>'linked','true','existing parent can add a sibling');
SELECT is(pg_temp.link()->>'linked','false','same relation is skipped');
DELETE FROM parent_student_relations WHERE parent_id=pg_temp.k(21) AND student_id=pg_temp.k(40);
SELECT throws_ok($$SELECT pg_temp.link()$$,'23505',NULL,'a repeat cannot restore a removed relation');

CREATE FUNCTION pg_temp.pending() RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.apply('{"source":"invite","name":"Pending","email":"pending@campus.invalid","role":"FACULTY"}')
$$;
SELECT pg_temp.invited(50,'pending@campus.invalid',pg_temp.pending()->>'binding');
UPDATE users SET is_active=false WHERE id=pg_temp.k(4);
SELECT throws_ok($$SELECT pg_temp.pending()$$,'42501',NULL,'inactive actor denied');
UPDATE users SET is_active=true WHERE id=pg_temp.k(4);
SELECT throws_ok($$SELECT pg_temp.pending()$$,'23505',NULL,'a changed membership cannot resume the old reservation');
SELECT * FROM finish();
ROLLBACK;
