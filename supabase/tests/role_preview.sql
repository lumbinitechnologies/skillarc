BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT ('95990000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.choice(role_name text DEFAULT 'STUDENT',person int DEFAULT 14,site int DEFAULT 3,owner_id int DEFAULT 1)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('role',role_name,'organization_id',pg_temp.k(owner_id),'institution_id',pg_temp.k(site),'user_id',pg_temp.k(person))
$$;
CREATE FUNCTION pg_temp.begin_view(p jsonb DEFAULT pg_temp.choice(),who int DEFAULT 10,signin text DEFAULT '1',token text DEFAULT 'a')
RETURNS boolean LANGUAGE sql AS $$
  SELECT begin_role_preview(pg_temp.k(who),repeat(signin,64),repeat(token,64),p)
$$;
CREATE FUNCTION pg_temp.snapshot(who int DEFAULT 10,signin text DEFAULT '1',token text DEFAULT 'a')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT read_role_preview(pg_temp.k(who),repeat(signin,64),repeat(token,64))
$$;
CREATE FUNCTION pg_temp.leave_view(who int DEFAULT 10,signin text DEFAULT '1',token text DEFAULT 'a')
RETURNS boolean LANGUAGE sql AS $$
  SELECT end_role_preview(pg_temp.k(who),repeat(signin,64),repeat(token,64))
$$;
INSERT INTO organizations(id,name) VALUES (pg_temp.k(1),'First organization'),(pg_temp.k(2),'Second organization');
INSERT INTO institutions(id,organization_id,name) VALUES
 (pg_temp.k(3),pg_temp.k(1),'Delta'),(pg_temp.k(4),pg_temp.k(1),'Cedar'),(pg_temp.k(5),pg_temp.k(2),'Other campus');
INSERT INTO departments(id,institution_id,name) VALUES(pg_temp.k(6),pg_temp.k(3),'Local department');
INSERT INTO users(id,name,role,email,organization_id,institution_id,is_active)
SELECT pg_temp.k(n),'Profile '||n,role_name,n||'@preview.invalid',pg_temp.k(o),pg_temp.k(i),active
FROM (VALUES
 (10,'SUPER_ADMIN',NULL,NULL,true),(11,'SUPER_ADMIN',NULL,NULL,false),(12,'ORG_ADMIN',1,NULL,true),
 (13,'INSTITUTION_ADMIN',1,3,true),(14,'STUDENT',1,3,true),(15,'STUDENT',1,4,true),(16,'STUDENT',2,5,true),
 (17,'STUDENT',1,3,false),(18,'FACULTY',1,3,true),(19,'HOD',1,3,true),(20,'PROGRAM_HEAD',1,3,true),
 (21,'PARENT',1,3,true),(22,'SUPER_ADMIN',NULL,NULL,true)
) v(n,role_name,o,i,active);
UPDATE users SET department_id=pg_temp.k(6) WHERE id=pg_temp.k(18);
INSERT INTO permissions (id,name) VALUES (pg_temp.k(60),'timetable_builder') ON CONFLICT (name) DO NOTHING;
INSERT INTO user_permissions(user_id,permission_id)
 SELECT pg_temp.k(n),id FROM permissions CROSS JOIN (VALUES(10),(18)) v(n) WHERE name='timetable_builder';

SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT pg_temp.begin_view()$$,'42501',NULL,'anonymous preview denied');
SELECT throws_ok($$SELECT pg_temp.snapshot()$$,'42501',NULL,'anonymous read denied');
SELECT throws_ok($$SELECT pg_temp.leave_view()$$,'42501',NULL,'anonymous exit denied');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT throws_ok($$SELECT pg_temp.begin_view()$$,'42501',NULL,'no direct database start');
SELECT throws_ok($$SELECT pg_temp.snapshot()$$,'42501',NULL,'no direct database resolution');
SELECT throws_ok($$SELECT pg_temp.leave_view()$$,'42501',NULL,'no direct database close');
SELECT throws_ok($$SELECT * FROM skillarc_private.role_previews$$,'42501',NULL,'no private session table reads');
SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT * FROM skillarc_private.role_previews$$,'42501',NULL,'only approved server operations');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice(),11)$$,'42501',NULL,'no inactive operator');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice(),12)$$,'42501',NULL,'organization officer denied');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice(),13)$$,'42501',NULL,'campus officer denied');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice(),14)$$,'42501',NULL,'learner denied');
SELECT throws_ok($$SELECT pg_temp.leave_view(13)$$,'42501',NULL,'other actor cannot close');
SELECT throws_ok($$SELECT pg_temp.begin_view('{}')$$,'22023',NULL,'missing scope');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('SUPER_ADMIN'))$$,'22023',NULL,'cannot preview super administrator');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('FACULTY',NULL))$$,'22023',NULL,'no anonymous teaching identity');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('PARENT',21,NULL))$$,'22023',NULL,'parent needs a campus');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('ORG_ADMIN',12,3))$$,'22023',NULL,'no fabricated org campus');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice()||'{"actor":"unknown"}')$$,'22023',NULL,'no client actor');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice(),10,'1','')$$,'22023',NULL,'invalid selector');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('STUDENT',99))$$,'P0002',NULL,'unknown learner');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('STUDENT',15))$$,'P0002',NULL,'same owner other campus');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('STUDENT',16))$$,'P0002',NULL,'other owner');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('STUDENT',17))$$,'P0002',NULL,'inactive target');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('STUDENT',18))$$,'P0002',NULL,'wrong role');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('STUDENT',16,5,1))$$,'P0002',NULL,'inconsistent owner');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('ORG_ADMIN',NULL,NULL,98))$$,'P0002',NULL,'missing organization');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('INSTITUTION_ADMIN',NULL,99,1))$$,'P0002',NULL,'unknown institution');
SELECT is(pg_temp.snapshot(),NULL,'no session after denied attempts');
SELECT is((SELECT count(*) FROM audit_logs WHERE user_id=pg_temp.k(10)),0::bigint,'no successful transition logged');
SELECT ok(pg_temp.begin_view(),'start valid student support');
SELECT is(pg_temp.snapshot()->>'role','STUDENT','current learner profile');
SELECT is(pg_temp.snapshot()->>'user_id',pg_temp.k(14)::text,'real account');
SELECT is(pg_temp.snapshot()->>'institution','Delta','matching campus');
SELECT is(pg_temp.snapshot()->>'organization','First organization','matching owner');
SELECT is(pg_temp.snapshot()->>'is_timetable_builder','false','no operator permissions inherited');
SELECT is(pg_temp.snapshot()->'campuses','[]'::jsonb,'no other campus list');
SELECT ok(NOT pg_temp.snapshot() ?| ARRAY['credential','sign_in','email','phone','actor','profile_image_url'],'no technical or contact fields');
SELECT is(pg_temp.snapshot(22),NULL,'a second administrator cannot replay this selection');
SELECT is(pg_temp.snapshot(10,'2'),NULL,'cannot cross sign-ins');
SELECT is(pg_temp.snapshot(10,'1','b'),NULL,'no guessed preview');
SELECT ok(pg_temp.leave_view(22),'different operator close harmless');
SELECT ok(pg_temp.leave_view(10,'2'),'other browser close harmless');
SELECT ok(pg_temp.leave_view(10,'1','b'),'old selection close harmless');
SELECT is(pg_temp.snapshot()->>'role','STUDENT','unrelated exits do not clear the original');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('FACULTY',18))$$,'23505',NULL,'cannot rebind the same credential');
SELECT throws_ok($$SELECT pg_temp.begin_view(pg_temp.choice('STUDENT',15),10,'1','f')$$,'P0002',NULL,'invalid target does not replace a preview');
SELECT is(pg_temp.snapshot()->>'role','STUDENT','failed updates leave prior context');
SELECT ok(pg_temp.leave_view(),'exit');
SELECT is(pg_temp.snapshot(),NULL,'ended credential invalid immediately');
SELECT ok(pg_temp.leave_view(),'duplicate exit safe');
SELECT is((SELECT count(*) FROM audit_logs WHERE user_id=pg_temp.k(10)),2::bigint,'one start and one exit');
SELECT is((SELECT count(*) FROM audit_logs WHERE user_id=pg_temp.k(10) AND entity_id=pg_temp.k(14)
  AND entity_type='IMPERSONATION' AND action IN ('PREVIEW_STARTED','PREVIEW_ENDED')
  AND metadata->>'role'='STUDENT' AND (metadata->>'institution_id')::uuid=pg_temp.k(3)
  AND (metadata->>'organization_id')::uuid=pg_temp.k(1) AND created_at IS NOT NULL
  AND metadata::text NOT LIKE '%'||repeat('a',64)||'%'),2::bigint,'audit has actor, target, scope, time and no credentials');
SELECT ok(pg_temp.begin_view(pg_temp.choice('ORG_ADMIN',NULL,NULL),10,'1','b'),'organization view');
SELECT is(pg_temp.snapshot(10,'1','b')->'campuses','["Cedar","Delta"]'::jsonb,'only matching institutions');
SELECT is(pg_temp.snapshot(10,'1','b')->>'user_id',NULL,'no invented target');
SELECT ok(pg_temp.begin_view(pg_temp.choice('INSTITUTION_ADMIN',NULL),10,'1','c'),'campus view');
SELECT is(pg_temp.snapshot(10,'1','b'),NULL,'replaced token unusable');
SELECT is(pg_temp.snapshot(10,'1','c')->>'institution_id',pg_temp.k(3)::text,'correct campus');
SELECT ok(pg_temp.begin_view(pg_temp.choice('FACULTY',18),10,'2','d'),'another sign-in with a faculty assignment');
SELECT is(pg_temp.snapshot(10,'2','d')->>'is_timetable_builder','true','effective permission');
SELECT is(pg_temp.snapshot(10,'2','d')->>'department_id',pg_temp.k(6)::text,'effective department');
SELECT is(pg_temp.snapshot(10,'1','c')->>'role','INSTITUTION_ADMIN','other browser remains separate');
RESET ROLE;
DELETE FROM user_permissions WHERE user_id=pg_temp.k(18);
SELECT is(pg_temp.snapshot(10,'2','d')->>'is_timetable_builder','false','permission revocation is immediate');
UPDATE users SET is_active=false WHERE id=pg_temp.k(18);
UPDATE users SET is_active=true WHERE id=pg_temp.k(18);
SELECT is(pg_temp.snapshot(10,'2','d'),NULL,'restored target does not restore preview');
SELECT is((SELECT count(*) FROM audit_logs WHERE action='PREVIEW_REVOKED' AND entity_id=pg_temp.k(18)),1::bigint,'revocation recorded');
SELECT is(pg_temp.snapshot(10,'1','c')->>'role','INSTITUTION_ADMIN','unrelated sign-in retained');
SELECT ok((SELECT abs(extract(epoch FROM expires_at-started_at)-900)<1 FROM skillarc_private.role_previews
  WHERE actor=pg_temp.k(10) AND sign_in=repeat('1',64)),'fixed fifteen minute expiry');
UPDATE skillarc_private.role_previews SET expires_at=clock_timestamp()-interval '1 second' WHERE actor=pg_temp.k(10);
SELECT is(pg_temp.snapshot(10,'1','c'),NULL,'expired views unavailable');
SELECT ok(pg_temp.begin_view(pg_temp.choice('PARENT',21),10,'2','e'),'parent view');
SELECT is((SELECT count(*) FROM skillarc_private.role_previews WHERE actor=pg_temp.k(10)),1::bigint,'expired material removed on next start');
UPDATE users SET role='FACULTY' WHERE id=pg_temp.k(21);
UPDATE users SET role='PARENT' WHERE id=pg_temp.k(21);
SELECT is(pg_temp.snapshot(10,'2','e'),NULL,'role correction cannot revive session');
SELECT ok(pg_temp.begin_view(pg_temp.choice('PROGRAM_HEAD',20),10,'2','f'),'program view');
UPDATE users SET institution_id=pg_temp.k(4) WHERE id=pg_temp.k(20);
SELECT is(pg_temp.snapshot(10,'2','f'),NULL,'campus correction cannot follow the user');
SELECT ok(pg_temp.begin_view(pg_temp.choice('HOD',19),10,'2','1'),'department view');
UPDATE users SET is_active=false WHERE id=pg_temp.k(10);
SELECT is(pg_temp.snapshot(10,'2','1'),NULL,'inactive operator no longer has preview');
UPDATE users SET is_active=true WHERE id=pg_temp.k(10);
SELECT is(pg_temp.snapshot(10,'2','1'),NULL,'no resumed operator privileges');
SELECT is((SELECT count(*) FROM skillarc_private.role_previews WHERE actor=pg_temp.k(10)),0::bigint,'no credential left');
SELECT * FROM finish();
ROLLBACK;
