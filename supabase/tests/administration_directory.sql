BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95970000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claim.sub',pg_temp.k(n)::text,true)
$$;
CREATE FUNCTION pg_temp.act(who int,r int,op text,p jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT change_directory(pg_temp.k(who),jsonb_build_object('request',pg_temp.k(r),'action',op)||p)
$$;
CREATE FUNCTION pg_temp.school(name text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('name',name,'org_type','school','features',jsonb_build_array('report_cards'))
$$;
CREATE FUNCTION pg_temp.site(owned int,name text,domain text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('organization',pg_temp.k(owned),'name',name,'domain',domain)
$$;
CREATE FUNCTION pg_temp.entry(n int,v int DEFAULT 1) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id',pg_temp.k(n),'version',v)
$$;
CREATE FUNCTION pg_temp.invitation(n int,v text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('campus',pg_temp.k(n),'name','Office','email',v,'role','INSTITUTION_ADMIN')
$$;
CREATE FUNCTION pg_temp.revoke_administrator(who int,r int,n int,v int DEFAULT 1) RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.act(who,r,'revoke',pg_temp.entry(n,v)||'{"reason":"Changed assignment"}')
$$;
INSERT INTO organizations(id,name,features) VALUES
  (pg_temp.k(1),'First group',ARRAY['legacy','placements']),(pg_temp.k(2),'Second group',ARRAY['billing']);
INSERT INTO institutions(id,organization_id,name,domain)
  SELECT pg_temp.k(n),pg_temp.k(CASE WHEN n=5 THEN 2 ELSE 1 END),'Campus '||n,n||'.invalid' FROM generate_series(3,5) n;
INSERT INTO users(id,name,email,role,organization_id,institution_id,is_active)
  SELECT pg_temp.k(n),'Member '||n,n||'@directory.invalid',r,pg_temp.k(o),pg_temp.k(c),n NOT IN (19,20)
  FROM (VALUES(10,'SUPER_ADMIN',NULL,NULL),(11,'ORG_ADMIN',1,NULL),(12,'ORG_ADMIN',2,NULL),
    (13,'INSTITUTION_ADMIN',1,3),(14,'INSTITUTION_ADMIN',1,4),(15,'INSTITUTION_ADMIN',2,5),
    (16,'FACULTY',1,3),(17,'PARENT',1,3),(18,'STUDENT',1,3),(19,'ORG_ADMIN',1,NULL),
    (20,'SUPER_ADMIN',NULL,NULL),(21,'ORG_ADMIN',NULL,NULL),(22,'INSTITUTION_ADMIN',1,5),
    (23,'PROGRAM_HEAD',1,3),(24,'HOD',1,3)) p(n,r,o,c);

SET LOCAL ROLE anon;
SELECT throws_ok('SELECT administration_directory()','42501',NULL,'anonymous access denied');
SELECT throws_ok($$SELECT pg_temp.act(10,101,'organization',pg_temp.school('Private'))$$,'42501',NULL,'anonymous write denied');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is(jsonb_array_length(administration_directory()->'organizations'),2,'platform organizations');
SELECT is(jsonb_array_length(administration_directory()->'campuses'),3,'platform institutions');
SELECT ok(NOT EXISTS(SELECT FROM jsonb_array_elements(administration_directory()->'administrators') u
  WHERE u->>'role'<>'ORG_ADMIN'),'platform active directory manages only organization officers');
SELECT throws_ok($$SELECT pg_temp.act(10,101,'organization',pg_temp.school('Private'))$$,'42501',NULL,'no raw service procedure');
SELECT throws_ok($$SELECT complete_directory_invite(pg_temp.k(10),NULL,NULL,NULL,'sent')$$,'42501',NULL,'no direct delivery changes');
SELECT throws_ok($$SELECT * FROM skillarc_private.directory_invites$$,'42501',NULL,'no invitation ledger');
SELECT throws_ok($$SELECT * FROM skillarc_private.directory_changes$$,'42501',NULL,'no request ledger');
SELECT throws_ok($$DELETE FROM institutions WHERE id=pg_temp.k(3)$$,'42501',NULL,'no cascade deletion');
SELECT throws_ok($$UPDATE organizations SET features='{}' WHERE id=pg_temp.k(1)$$,'42501',NULL,'no arbitrary feature changes');
SELECT pg_temp.actor(11);
SELECT is(jsonb_array_length(administration_directory()->'campuses'),2,'both owned campuses');
SELECT is(jsonb_array_length(administration_directory()->'organizations'),1,'only own organization');
SELECT is(jsonb_array_length(administration_directory()->'administrators'),2,'no unowned or mismatched memberships');
SELECT is(administration_directory()#>>'{totals,students}','1','student count');
SELECT is(administration_directory()#>>'{totals,faculty}','3','includes teaching roles');
SELECT throws_ok($$UPDATE users SET role='INSTITUTION_ADMIN' WHERE id=pg_temp.k(16)$$,'42501',NULL,'raw role escalation denied');
SELECT throws_ok($$UPDATE users SET is_active=false WHERE id=pg_temp.k(13)$$,'42501',NULL,'raw revocation denied');
SELECT throws_ok($$UPDATE users SET organization_id=pg_temp.k(2) WHERE id=pg_temp.k(13)$$,'42501',NULL,'membership transfer denied');
SELECT throws_ok($$UPDATE users SET email='other@directory.invalid' WHERE id=pg_temp.k(13)$$,'42501',NULL,'identity changes denied');
SELECT throws_ok($$UPDATE institutions SET organization_id=pg_temp.k(2) WHERE id=pg_temp.k(3)$$,'42501',NULL,'tenant ownership immutable');
UPDATE users SET name='Denied' WHERE id=pg_temp.k(13);
SELECT is((SELECT name FROM users WHERE id=pg_temp.k(13)),'Member 13','profile changes cannot edit an officer');
SELECT pg_temp.actor(13);
SELECT is(administration_directory(),NULL,'campus officers do not see administrator controls');
SELECT throws_ok($$UPDATE users SET role='ORG_ADMIN' WHERE id=pg_temp.k(13)$$,'42501',NULL,'campus self promotion denied');
SELECT pg_temp.actor(19);
SELECT is(administration_directory(),NULL,'inactive officer denied');
SELECT pg_temp.actor(21);
SELECT is(administration_directory(),NULL,'no organization denied');
SELECT pg_temp.actor(16);
SELECT is(administration_directory(),NULL,'teacher denied');
SELECT pg_temp.actor(17);
SELECT is(administration_directory(),NULL,'parent denied');
SELECT pg_temp.actor(18);
SELECT is(administration_directory(),NULL,'student denied');
SELECT pg_temp.actor(23);
SELECT is(administration_directory(),NULL,'program head denied');
SELECT pg_temp.actor(24);
SELECT is(administration_directory(),NULL,'department head denied');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT pg_temp.act(20,100,'organization',pg_temp.school('Absent'))$$,'42501',NULL,'inactive global role denied');
SELECT throws_ok($$SELECT pg_temp.act(11,100,'organization',pg_temp.school('Absent'))$$,'42501',NULL,'organization officer cannot create tenants');
SELECT throws_ok($$SELECT pg_temp.act(10,100,'delete')$$,'22023',NULL,'no irreversible action');
SELECT throws_ok($$SELECT pg_temp.act(10,100,'organization',pg_temp.school('  '))$$,'22023',NULL,'blank name');
SELECT throws_ok($$SELECT pg_temp.act(10,100,'organization',pg_temp.school('Other')||'{"features":["placements"]}')$$,'22023',NULL,'disabled school feature');
SELECT throws_ok($$SELECT pg_temp.act(10,100,'organization',pg_temp.school('Other')||'{"features":["unknown"]}')$$,'22023',NULL,'unknown feature');
SELECT throws_ok($$SELECT pg_temp.act(10,100,'organization',pg_temp.school(' FIRST Group '))$$,'23505',NULL,'duplicate organization');
SELECT is(pg_temp.act(10,101,'organization',pg_temp.school('New school'))->>'status','201','created');
SELECT is(pg_temp.act(10,101,'organization',pg_temp.school('New school'))->>'status','201','retry replays receipt');
SELECT is((SELECT count(*) FROM organizations WHERE name='New school'),1::bigint,'one school after retry');
SELECT throws_ok($$SELECT pg_temp.act(10,101,'organization',pg_temp.school('Second school'))$$,'23505',NULL,'conflicting reuse');
SELECT is(pg_temp.act(10,102,'organization',pg_temp.school('First renamed')||pg_temp.entry(1))->>'revision','2','update school');
SELECT is((SELECT features FROM organizations WHERE id=pg_temp.k(1)),ARRAY['report_cards','legacy'],'unknown feature preserved');
SELECT throws_ok($$SELECT pg_temp.act(10,103,'organization',pg_temp.school('Overwrite')||pg_temp.entry(1))$$,'23505',NULL,'stale module edits rejected');
SELECT is((SELECT name FROM organizations WHERE id=pg_temp.k(1)),'First renamed','earlier update retained');
SELECT throws_ok($$SELECT pg_temp.act(13,104,'campus',pg_temp.site(1,'Denied'))$$,'42501',NULL,'campus level cannot add a campus');
SELECT throws_ok($$SELECT pg_temp.act(11,104,'campus',pg_temp.site(2,'Denied'))$$,'42501',NULL,'other organization');
SELECT throws_ok($$SELECT pg_temp.act(11,104,'campus',pg_temp.site(1,'Denied')||pg_temp.entry(5))$$,'P0002',NULL,'unowned campus');
SELECT throws_ok($$SELECT pg_temp.act(10,104,'campus',pg_temp.site(2,'Move')||pg_temp.entry(3))$$,'P0002',NULL,'no cross-owner transfer');
SELECT throws_ok($$SELECT pg_temp.act(11,104,'campus',pg_temp.site(1,'Denied','3.invalid'))$$,'23505',NULL,'reused domain');
SELECT throws_ok($$SELECT pg_temp.act(11,104,'campus',pg_temp.site(1,'Denied','https://host.invalid'))$$,'22023',NULL,'reject URL');
SELECT is(pg_temp.act(11,105,'campus',pg_temp.site(1,'New studio','STUDIO.INVALID'))->>'status','201','new institution');
SELECT is((SELECT domain FROM institutions WHERE name='New studio'),'studio.invalid','lowercase domain');
SELECT is((SELECT academic_time_zone FROM institutions WHERE name='New studio'),NULL,'no assumed campus clock');
SELECT is(pg_temp.act(11,106,'campus',pg_temp.site(1,'Third')||pg_temp.entry(3))->>'revision','2','campus update');
SELECT throws_ok($$SELECT pg_temp.act(11,107,'campus',pg_temp.site(1,'Stale')||pg_temp.entry(3))$$,'23505',NULL,'stale campus update');
SELECT is((SELECT name FROM institutions WHERE id=pg_temp.k(3)),'Third','stale write had no effect');
SELECT is((SELECT count(*) FROM audit_logs WHERE action='INSTITUTION_UPDATED' AND entity_id=pg_temp.k(3)
  AND user_id=pg_temp.k(11)),1::bigint,'single audit event');
SELECT throws_ok($$SELECT pg_temp.act(11,110,'invite',pg_temp.invitation(5,'case@directory.invalid'))$$,'P0002',NULL,'cannot invite outside organization');
SELECT throws_ok($$SELECT pg_temp.act(10,110,'invite',pg_temp.invitation(3,'case@directory.invalid'))$$,'42501',NULL,'direct platform officer cannot bypass organization assignment');
SELECT throws_ok($$SELECT pg_temp.act(11,110,'invite',pg_temp.invitation(3,'18@DIRECTORY.invalid'))$$,'23505',NULL,'no reassignment');
SELECT throws_ok($$SELECT pg_temp.act(11,110,'invite',pg_temp.invitation(3,'wrong'))$$,'22023',NULL,'invalid address');
SELECT ok(set_config('test.invite',pg_temp.act(11,111,'invite',pg_temp.invitation(3,'case@directory.invalid'))->>'binding',true) IS NOT NULL,'invite request reserved');
SELECT is(pg_temp.act(11,111,'invite',pg_temp.invitation(3,'case@directory.invalid'))->>'status','102','only the original caller may deliver');
SELECT throws_ok($$SELECT pg_temp.act(12,112,'invite',pg_temp.invitation(5,'case@directory.invalid'))$$,'23505',NULL,'pending address cannot be reserved twice');
SELECT throws_ok($$SELECT complete_directory_invite(pg_temp.k(11),pg_temp.k(111),pg_temp.k(301),pg_temp.k(30),'bind')$$,'42501',NULL,'binding required');
SELECT throws_ok($$SELECT complete_directory_invite(pg_temp.k(11),pg_temp.k(111),current_setting('test.invite')::uuid,pg_temp.k(30),'bind')$$,'23505',NULL,'no trusted profile until verified identity exists');
RESET ROLE;
INSERT INTO auth.users(id,email,created_at,invited_at,raw_user_meta_data)
  VALUES(pg_temp.k(30),'case@directory.invalid',clock_timestamp(),clock_timestamp(),'{}');
SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT complete_directory_invite(pg_temp.k(11),pg_temp.k(111),current_setting('test.invite')::uuid,pg_temp.k(30),'bind')$$,'23505',NULL,'unrelated identity cannot be claimed');
RESET ROLE;
UPDATE auth.users SET raw_user_meta_data=jsonb_build_object('directory_reservation',current_setting('test.invite')) WHERE id=pg_temp.k(30);
SET LOCAL ROLE service_role;
SELECT is(complete_directory_invite(pg_temp.k(11),pg_temp.k(111),current_setting('test.invite')::uuid,pg_temp.k(30),'bind')->>'role','INSTITUTION_ADMIN','invitation bound');
SELECT is((SELECT institution_id FROM users WHERE id=pg_temp.k(30)),pg_temp.k(3),'precise campus');
SELECT is(complete_directory_invite(pg_temp.k(11),pg_temp.k(111),current_setting('test.invite')::uuid,pg_temp.k(30),'failed')->>'status','202','mail disruption retains profile');
SELECT is(pg_temp.act(11,111,'invite',pg_temp.invitation(3,'case@directory.invalid'))->>'delivery','failed','replay failed delivery truthfully');
SELECT ok(set_config('test.retry',pg_temp.act(11,113,'resend',pg_temp.entry(30))->>'binding',true) IS NOT NULL,'retry request reserved');
SELECT is(complete_directory_invite(pg_temp.k(11),pg_temp.k(113),current_setting('test.retry')::uuid,pg_temp.k(30),'bind')->>'email','case@directory.invalid','retry to original verified destination');
SELECT is(complete_directory_invite(pg_temp.k(11),pg_temp.k(113),current_setting('test.retry')::uuid,pg_temp.k(30),'sent')->>'status','200','retry succeeded');
SELECT throws_ok($$SELECT pg_temp.act(11,114,'resend',pg_temp.entry(30))$$,'P0429',NULL,'cooldown applies');
SELECT throws_ok($$SELECT pg_temp.revoke_administrator(12,120,30)$$,'P0002',NULL,'unowned campus');
SELECT throws_ok($$SELECT pg_temp.revoke_administrator(11,120,22)$$,'P0002',NULL,'inconsistent assignment');
SELECT throws_ok($$SELECT pg_temp.revoke_administrator(11,120,30,2)$$,'23505',NULL,'stale revocation');
SELECT throws_ok($$SELECT pg_temp.revoke_administrator(10,120,30)$$,'P0002',NULL,'wrong hierarchy');
SELECT throws_ok($$SELECT pg_temp.revoke_administrator(11,120,16)$$,'P0002',NULL,'faculty identity retained');
SELECT throws_ok($$SELECT pg_temp.revoke_administrator(11,120,11)$$,'P0002',NULL,'no self revoke');
SELECT throws_ok($$SELECT pg_temp.act(11,120,'revoke',pg_temp.entry(30))$$,'22023',NULL,'reason required');
SELECT is(pg_temp.revoke_administrator(11,120,30)->>'revision','2','membership version increments');
SELECT is(pg_temp.revoke_administrator(11,120,30)->>'revision','2','replay identical request');
SELECT throws_ok($$SELECT pg_temp.revoke_administrator(11,121,30,2)$$,'23505',NULL,'already revoked');
SELECT is((SELECT is_active FROM users WHERE id=pg_temp.k(30)),false,'access disabled');
SELECT is((SELECT count(*) FROM audit_logs WHERE action='ADMINISTRATOR_REVOKED' AND entity_id=pg_temp.k(30)
  AND user_id=pg_temp.k(11) AND metadata->>'reason'='Changed assignment'),1::bigint,'one revocation with actor and reason');
SELECT throws_ok($$SELECT pg_temp.act(11,122,'resend',pg_temp.entry(30,2))$$,'23505',NULL,'no resend after revoke');
SELECT is(pg_temp.revoke_administrator(10,123,11)->>'status','200','platform officer can remove organization access');
SELECT throws_ok($$SELECT pg_temp.act(11,105,'campus',pg_temp.site(1,'New studio','STUDIO.INVALID'))$$,'42501',NULL,'no stale authority on retry');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(11);
SELECT is(administration_directory(),NULL,'current session loses directory');
SELECT is((SELECT count(*) FROM institutions),0::bigint,'current session loses campuses');
SELECT is((SELECT count(*) FROM audit_logs WHERE entity_id=pg_temp.k(30)),0::bigint,'current session loses change history');
SELECT pg_temp.actor(30);
SELECT is(public.current_user_role(),NULL,'revoked campus administrator loses privileges');
SELECT is((SELECT count(*) FROM institutions),0::bigint,'revoked campus administrator loses directory data');
SELECT pg_temp.actor(12);
SELECT is((SELECT count(*) FROM audit_logs WHERE entity_id=pg_temp.k(30)),0::bigint,'other organization cannot see change history');
SELECT pg_temp.actor(10);
SELECT is((SELECT count(*) FROM audit_logs WHERE entity_id=pg_temp.k(30)),3::bigint,'audit trail preserved');
RESET ROLE;
UPDATE users SET name='Officer revised' WHERE id=pg_temp.k(15);
SELECT is((SELECT membership_revision FROM users WHERE id=pg_temp.k(15)),2,'officer identity correction advances version');
UPDATE users SET name='Officer revised',phone='5551234' WHERE id=pg_temp.k(15);
SELECT is((SELECT membership_revision FROM users WHERE id=pg_temp.k(15)),2,'unrelated change leaves membership intact');
SELECT throws_ok($$SELECT pg_temp.revoke_administrator(12,124,15,1)$$,'23505',NULL,'re-read the new identity before revoking');
SELECT is((SELECT is_active FROM users WHERE id=pg_temp.k(15)),true,'stale revocation has no effect');
SELECT is(pg_temp.revoke_administrator(12,125,15,2)->>'revision','3','current state authorizes one revision change');
SELECT is((SELECT membership_revision FROM users WHERE id=pg_temp.k(15)),3,'confirmed revocation persisted once');
SELECT * FROM finish();
ROLLBACK;
