BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT ('93840000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'First organization'),(pg_temp.k(2),'Second organization');
INSERT INTO institutions(id,organization_id,name) VALUES
 (pg_temp.k(3),pg_temp.k(1),'First campus'),(pg_temp.k(4),pg_temp.k(2),'Second campus');
INSERT INTO users(id,name,role,email,organization_id,institution_id,is_active)
SELECT pg_temp.k(n),'Member '||n,role_name,n||'@profile.invalid',pg_temp.k(o),pg_temp.k(i),active
FROM (VALUES
 (10,'SUPER_ADMIN',NULL,NULL,true),(11,'ORG_ADMIN',1,NULL,true),
 (12,'INSTITUTION_ADMIN',1,3,true),(13,'STUDENT',1,3,true),(14,'STUDENT',1,3,true),
 (15,'STUDENT',2,4,true),(16,'STUDENT',1,3,false),(17,'FACULTY',1,3,true),
 (18,'HOD',1,3,true),(19,'PROGRAM_HEAD',1,3,true),(20,'PARENT',1,3,true),
 (21,'INSTITUTION_ADMIN',2,4,true),(22,'INSTITUTION_ADMIN',1,3,false)
) v(n,role_name,o,i,active);
CREATE FUNCTION pg_temp.snapshot(kind text DEFAULT 'profile',who int DEFAULT 13)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT read_account(pg_temp.k(who),kind)
$$;
CREATE FUNCTION pg_temp.change_profile(change jsonb DEFAULT '{}',ver int DEFAULT 0,r int DEFAULT 100,who int DEFAULT 13)
RETURNS jsonb LANGUAGE sql AS $$
 SELECT save_account(pg_temp.k(who),'profile',
   jsonb_build_object('name','Sample','phone','+91 00000 00000','bio','Private introduction','pronouns','they/them',
     'links','[{"label":"Site","url":"https://example.invalid/page"}]'::jsonb,
     'request',pg_temp.k(r),'revision',ver)||change)
$$;
CREATE FUNCTION pg_temp.prefs(change jsonb DEFAULT '{}',ver int DEFAULT 0,r int DEFAULT 101)
RETURNS jsonb LANGUAGE sql AS $$
 SELECT save_account(pg_temp.k(13),'preferences',
   jsonb_build_object('display_name','Preferred','sortable_name','Sortable','language','en-GB','timezone','Asia/Kolkata',
     'request',pg_temp.k(r),'revision',ver)||change)
$$;
CREATE FUNCTION pg_temp.image(r int DEFAULT 102,ver int DEFAULT 0,contents jsonb DEFAULT '{"acknowledge_public":true,"content":"UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"}')
RETURNS jsonb LANGUAGE sql AS $$
 SELECT save_account(pg_temp.k(13),'picture',jsonb_build_object('request',pg_temp.k(r),'revision',ver)||contents)
$$;

SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT pg_temp.snapshot()$$,'42501',NULL,'no anonymous account');
SELECT throws_ok($$SELECT pg_temp.change_profile()$$,'42501',NULL,'no anonymous save');
SELECT throws_ok($$SELECT read_account_picture(pg_temp.k(88))$$,'42501',NULL,'no anonymous image');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
SELECT throws_ok($$SELECT pg_temp.snapshot()$$,'42501',NULL,'caller cannot supply account id');
SELECT throws_ok($$SELECT pg_temp.change_profile()$$,'42501',NULL,'no direct edits through service interface');
SELECT throws_ok($$UPDATE users SET profile_image_url='https://example.invalid' WHERE id=pg_temp.k(13)$$,'42501',NULL,'no raw avatar edit');
SELECT throws_ok($$INSERT INTO user_account_settings(user_id,language) VALUES(pg_temp.k(13),'unavailable')$$,'42501',NULL,'settings validation required');
SELECT throws_ok($$UPDATE user_profile_details SET links='{}'$$,'42501',NULL,'profile validation required');
SELECT throws_ok($$SELECT * FROM skillarc_private.account_receipts$$,'42501',NULL,'private acknowledgements');
SELECT throws_ok($$SELECT * FROM skillarc_private.account_versions$$,'42501',NULL,'private version table');
SET LOCAL ROLE service_role;
SELECT is(pg_temp.snapshot('profile',16),NULL,'inactive account concealed');
SELECT throws_ok($$SELECT pg_temp.change_profile('{}',0,100,16)$$,'42501',NULL,'inactive account unchanged');
SELECT is(pg_temp.snapshot('preferences')->>'display_name','Member 13','current name default');
SELECT is(pg_temp.snapshot('preferences')->>'timezone','America/New_York','schema time zone default');
SELECT is(pg_temp.snapshot('preferences')->>'language','en-US','schema language default');
SELECT ok(NOT (pg_temp.snapshot('preferences') ?| ARRAY['phone','bio','links','role']),'minimized settings');
SELECT is(pg_temp.snapshot()->>'revision','0','new profile');
SELECT is(pg_temp.snapshot()->'links','[]'::jsonb,'no existing links');

SELECT throws_ok(format('SELECT pg_temp.change_profile(%L::jsonb)',bad),'22023',NULL,'invalid profile '||idx)
 FROM jsonb_array_elements('[
   {"role":"FACULTY"},{"name":"   "},{"phone":"wrong"},{"bio":false},{"pronouns":[]},{"links":"text"},
   {"links":[{"label":"Sample","url":"http://example.invalid"}]},
   {"links":[{"label":"Sample","url":"https://secret@site.invalid"}]},
   {"links":[{"label":"Sample","url":"https://site.invalid","extra":true}]},
   {"links":[{"label":"","url":"https://site.invalid"}]},
   {"links":[{"label":"Sample","url":null}]},{"request":null},{"revision":-1},{"user_id":1}
 ]') WITH ORDINALITY AS x(bad,idx);
SELECT throws_ok(format('SELECT pg_temp.prefs(%L::jsonb)',bad),'22023',NULL,'invalid settings '||idx)
 FROM jsonb_array_elements('[
   {"full_name":"Replacement"},{"email":"test@other.invalid"},{"display_name":""},{"language":"xx"},
   {"sortable_name":false},{"timezone":"invalid/region"},{"revision":0.5}
 ]') WITH ORDINALITY AS x(bad,idx);
SELECT is(pg_temp.snapshot()->>'name','Member 13','no partial identity edit');
SELECT is(pg_temp.snapshot()->>'revision','0','no partial version');
SELECT is(pg_temp.snapshot('preferences')->>'revision','0','no preference change');
SELECT is(pg_temp.change_profile()->>'revision','1','details and name as one edit');
SELECT is(pg_temp.change_profile()->>'revision','1','same request, same result');
SELECT is(pg_temp.snapshot()->>'role','STUDENT','role unchanged');
SELECT is(pg_temp.snapshot()->>'phone','+91 00000 00000','phone persisted');
SELECT is(pg_temp.snapshot()->>'pronouns','they/them','pronouns persisted');
SELECT is(pg_temp.snapshot()->'links'->0->>'label','Site','link persisted');
SELECT is(pg_temp.snapshot('preferences')->>'full_name','Sample','settings reflect saved name');
SELECT throws_ok($$SELECT pg_temp.change_profile('{"name":"Updated"}')$$,'P4090',NULL,'mismatched replay');
SELECT throws_ok($$SELECT pg_temp.change_profile('{}',0,103)$$,'P4090',NULL,'stale version');
SELECT throws_ok($$SELECT pg_temp.prefs('{}',0,100)$$,'P4090',NULL,'idempotency key scoped to one operation');
SELECT is(pg_temp.prefs()->>'revision','1','settings have own revision');
SELECT is(pg_temp.prefs()->>'revision','1','same settings retry');
SELECT is(pg_temp.snapshot('preferences')->>'language','en-GB','language persisted');
SELECT is(pg_temp.snapshot('preferences')->>'timezone','Asia/Kolkata','zone persisted');
SELECT throws_ok($$SELECT pg_temp.prefs('{}',0,105)$$,'P4090',NULL,'stale settings');
SELECT is(pg_temp.change_profile('{"bio":"Second"}',1,106)->>'revision','2','details only');
SELECT throws_ok($$SELECT pg_temp.change_profile()$$,'P4090',NULL,'superseded request');
SELECT is(pg_temp.snapshot()->>'bio','Second','new version retained');
UPDATE users SET name='Changed by authorized staff' WHERE id=pg_temp.k(13);
SELECT is(pg_temp.snapshot()->>'revision','3','outside changes obsolete any open editor');
SELECT throws_ok($$SELECT pg_temp.change_profile('{}',2,107)$$,'P4090',NULL,'cannot overwrite a roster edit');
SELECT is(pg_temp.snapshot()->>'name','Changed by authorized staff','preserved');
SELECT is(pg_temp.snapshot('preferences')->>'display_name','Preferred','display preference independent');
SELECT is(pg_temp.snapshot()->>'picture_revision','0','picture independent');
SELECT is(pg_temp.snapshot('profile',14)->>'name','Member 14','other account unchanged');

SELECT throws_ok($$SELECT pg_temp.image(102,0,'{"url":"https://example.invalid"}')$$,'22023',NULL,'remote picture rejected');
SELECT throws_ok($$SELECT pg_temp.image(102,0,jsonb_build_object('acknowledge_public',true,'content',repeat('A',100)))$$,'23514',NULL,'malformed bytes rejected');
SELECT throws_ok($$SELECT pg_temp.image(102,0,jsonb_build_object('acknowledge_public',true,'content',repeat('A',699053)))$$,'22023',NULL,'oversized bytes rejected');
SELECT throws_ok($$SELECT pg_temp.image(102,0,'{"content":"UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"}')$$,'22023',NULL,'no publication without acknowledgement');
SELECT is(pg_temp.snapshot()->>'picture_revision','0','failed pictures did not change the version');
SELECT is(pg_temp.image()->>'picture_revision','1','valid picture');
SELECT is(pg_temp.image()->>'picture_revision','1','retry without duplicate version');
SELECT set_config('profile_test.saved_image',split_part(pg_temp.snapshot()->>'profile_image_url','?image=',2),true);
CREATE FUNCTION pg_temp.read_photo() RETURNS text LANGUAGE sql AS $$
 SELECT read_account_picture(current_setting('profile_test.saved_image')::uuid)
$$;
SELECT ok(pg_temp.read_photo() IS NOT NULL,'server can return exact current image');
SELECT is(read_account_picture(pg_temp.k(13)),NULL,'owner id cannot fetch an image');
SELECT is(read_account_picture(pg_temp.k(500)),NULL,'unknown id has no data');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
SELECT throws_ok($$SELECT pg_temp.read_photo()$$,'42501',NULL,'not a direct data API');
SELECT throws_ok($$SELECT * FROM skillarc_private.account_pictures$$,'42501',NULL,'not a picture directory');
SELECT is((SELECT count(*)::int FROM user_account_settings WHERE user_id=pg_temp.k(13)),1,'ordinary access to own preferences');
SELECT is((SELECT count(*)::int FROM user_profile_details WHERE user_id=pg_temp.k(13)),1,'ordinary access to own biography');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(12)::text,true);
SELECT throws_ok($$SELECT * FROM skillarc_private.account_pictures$$,'42501',NULL,'not an administrator gallery');
SELECT is((SELECT count(*)::int FROM user_account_settings WHERE user_id=pg_temp.k(13)),0,'no administrator preferences disclosure');
SELECT is((SELECT count(*)::int FROM user_profile_details WHERE user_id=pg_temp.k(13)),0,'no administrator biography disclosure');
RESET ROLE;
UPDATE users SET is_active=false WHERE id=pg_temp.k(13);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);

SELECT is((SELECT count(*)::int FROM user_account_settings WHERE user_id=pg_temp.k(13)),0,'no preferences after deactivation');
SELECT is((SELECT count(*)::int FROM user_profile_details WHERE user_id=pg_temp.k(13)),0,'no details after deactivation');
SET LOCAL ROLE service_role;
SELECT is(pg_temp.read_photo(),NULL,'account no longer active');
RESET ROLE;
UPDATE users SET is_active=true WHERE id=pg_temp.k(13);
SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT pg_temp.image(103,0,'{"remove":true}')$$,'P4090',NULL,'stale removal');
SELECT is(pg_temp.image(103,1)->>'picture_revision','2','replacement');
SELECT is(pg_temp.read_photo(),NULL,'superseded link unreadable');
SET LOCAL ROLE service_role;
SELECT is(pg_temp.image(104,2,'{"remove":true}')->>'profile_image_url',NULL,'removed');
SELECT is(pg_temp.image(104,2,'{"remove":true}')->>'picture_revision','3','removal retry');
SELECT is(pg_temp.snapshot()->>'revision','3','picture changes do not overwrite pending biography drafts');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM skillarc_private.account_pictures),0,'no removed bytes');
SELECT is((SELECT count(*)::int FROM skillarc_private.account_receipts WHERE owner_id=pg_temp.k(13)),6,'one receipt per committed change');
SELECT ok(NOT EXISTS(SELECT FROM skillarc_private.account_receipts r
  WHERE to_jsonb(r)::text LIKE '%Private introduction%' OR octet_length(fingerprint)<>32),'receipts omit message and picture bytes');

-- Simulate an unrelated failure on the second write and check transaction
-- rollback, including the identity, receipt and version changes.
ALTER TABLE public.user_profile_details ADD CONSTRAINT reject_synthetic_detail CHECK (bio<>'Simulated failure') NOT VALID;
SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT pg_temp.change_profile('{"name":"Temporary edit","bio":"Simulated failure"}',3,108)$$,
 '23514',NULL,'simulate details write failure');
SELECT is(pg_temp.snapshot()->>'name','Changed by authorized staff','rolled back name');
SELECT is(pg_temp.snapshot()->>'bio','Second','rolled back biography');
SELECT is(pg_temp.snapshot()->>'revision','3','rolled back revision');
SELECT is(pg_temp.change_profile('{"name":"Recovered"}',3,108)->>'revision','4','same key works after rollback');
SELECT is(pg_temp.snapshot()->>'name','Recovered','new confirmed edit');
SELECT is(pg_temp.change_profile('{}',0,110,12)->>'revision','1','administrator self edit');
SELECT is((SELECT membership_revision::int FROM users WHERE id=pg_temp.k(12)),2,'invalidated old directory selection');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
