BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('99110000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name,features) VALUES(pg_temp.k(1),'Synthetic',ARRAY['admissions_workflow']);
INSERT INTO institutions(id,organization_id,name) VALUES(pg_temp.k(2),pg_temp.k(1),'Synthetic');
SELECT ok(NOT has_table_privilege('anon','public.applicant_upload_slots','SELECT'),'slot secrets are private');
SELECT ok(NOT has_function_privilege('authenticated','public.finish_applicant_upload_slot(uuid,text,jsonb,jsonb)','EXECUTE'),'finalization is service-only');
SET LOCAL ROLE service_role;
SELECT ok(create_applicant_upload_slot(pg_temp.k(3),pg_temp.k(2),repeat('a',64),
  jsonb_build_array(jsonb_build_object('path','one'))),'slot allocated');
UPDATE applicant_upload_slots SET state='ready',ready_expires_at=now()+interval '1 hour',grant_expires_at=now()+interval '2 hours' WHERE id=pg_temp.k(3);
SELECT throws_ok($test$ SELECT finish_applicant_upload_slot(pg_temp.k(3),repeat('b',64),
  jsonb_build_object('id',pg_temp.k(3),'institution_id',pg_temp.k(2)),'[]') $test$,
  '23514','Slot unavailable','wrong capability denied');
SELECT throws_ok($test$ SELECT finish_applicant_upload_slot(pg_temp.k(3),repeat('a',64),
  jsonb_build_object('id',pg_temp.k(3),'institution_id',pg_temp.k(2)),
  jsonb_build_array(jsonb_build_object('file_url','other'))) $test$,
  '23514','Slot unavailable','foreign object denied');
SELECT is(finish_applicant_upload_slot(pg_temp.k(3),repeat('a',64),
  jsonb_build_object('id',pg_temp.k(3),'institution_id',pg_temp.k(2),'first_name','Synthetic','last_name','Upload','email','upload@example.invalid'),
  jsonb_build_array(jsonb_build_object('file_url','one','document_name','Synthetic')))->>'id',pg_temp.k(3)::text,'one application committed');
SELECT is(finish_applicant_upload_slot(pg_temp.k(3),repeat('a',64),'{}','[]')->>'id',pg_temp.k(3)::text,'retry returns same application');
SELECT is((SELECT count(*) FROM admissions_applications WHERE id=pg_temp.k(3)),1::bigint,'retry did not duplicate application');
SELECT is((SELECT count(*) FROM admission_documents WHERE application_id=pg_temp.k(3)),1::bigint,'one document registered');
SELECT ok(create_applicant_upload_slot(pg_temp.k(4),pg_temp.k(2),repeat('c',64),
  jsonb_build_array(jsonb_build_object('path','two'))),'another slot allocated');
UPDATE applicant_upload_slots SET state='cancelled',ready_expires_at=now()-interval '3 hours',grant_expires_at=now()-interval '2 hours' WHERE id=pg_temp.k(4);
SELECT is((SELECT id FROM claim_applicant_upload_cleanup()),pg_temp.k(4),'cleanup claims only expired uncommitted slot');
INSERT INTO applicant_upload_slots(id,institution_id,secret_hash,files,state,grant_expires_at)
  VALUES(pg_temp.k(6),pg_temp.k(2),repeat('f',64),'[]','cancelled',now()-interval '1 hour');
SELECT is((SELECT id FROM claim_applicant_upload_cleanup()),pg_temp.k(6),'other eligible cleanup proceeds during a lease');
SELECT is((SELECT count(*) FROM claim_applicant_upload_cleanup()),0::bigint,'fresh cleanup claim cannot immediately starve other work');
UPDATE applicant_upload_slots SET state='cleaned',cleanup_claimed_at=NULL,last_cleanup_at=now() WHERE id=pg_temp.k(6);
UPDATE applicant_upload_slots SET cleanup_claimed_at=now()-interval '6 minutes' WHERE id=pg_temp.k(4);
SELECT is((SELECT id FROM claim_applicant_upload_cleanup()),pg_temp.k(4),'failed cleanup becomes eligible after its lease');
SELECT throws_ok($test$ SELECT finish_applicant_upload_slot(pg_temp.k(4),repeat('c',64),
  jsonb_build_object('id',pg_temp.k(4),'institution_id',pg_temp.k(2)),
  jsonb_build_array(jsonb_build_object('file_url','two'))) $test$,
  '23514','Slot unavailable','claimed slot cannot finalize');
SELECT is((SELECT state FROM applicant_upload_slots WHERE id=pg_temp.k(3)),'committed','committed slot remains protected');
UPDATE applicant_upload_slots SET state='cleaned',cleanup_claimed_at=NULL,last_cleanup_at=now()-interval '2 hours' WHERE id=pg_temp.k(4);
SELECT is((SELECT id FROM claim_applicant_upload_cleanup()),pg_temp.k(4),'old tombstone is swept again for late arrivals');
UPDATE applicant_upload_slots SET state='cleaned',cleanup_claimed_at=NULL,last_cleanup_at=now() WHERE id=pg_temp.k(4);
SELECT ok(create_applicant_upload_slot(pg_temp.k(5),pg_temp.k(2),repeat('d',64),
  jsonb_build_array(jsonb_build_object('path','three'))),'third slot allocated');
UPDATE applicant_upload_slots SET state='ready',ready_expires_at=now()-interval '1 minute',grant_expires_at=now()-interval '1 minute' WHERE id=pg_temp.k(5);
SELECT is((SELECT count(*) FROM claim_applicant_upload_cleanup()),0::bigint,'expired grant receives cleanup grace');
UPDATE applicant_upload_slots SET grant_expires_at=now()-interval '11 minutes' WHERE id=pg_temp.k(5);
UPDATE applicant_upload_slots SET last_cleanup_at=now()-interval '2 hours' WHERE id=pg_temp.k(4);
SELECT is((SELECT id FROM claim_applicant_upload_cleanup()),pg_temp.k(5),'expired uncommitted slot is cleaned before an older tombstone');
SELECT is((SELECT state FROM applicant_upload_slots WHERE id=pg_temp.k(4)),'cleaned','deferred tombstone does not take up active capacity');
SELECT is((SELECT state FROM applicant_upload_slots WHERE id=pg_temp.k(3)),'committed','prior successful commit remains protected');
INSERT INTO applicant_upload_slots(id,institution_id,secret_hash,files,state)
  SELECT pg_temp.k(1000+n),pg_temp.k(2),repeat('e',64),'[]','signing' FROM generate_series(1,24) n;
SELECT ok(NOT create_applicant_upload_slot(pg_temp.k(2001),pg_temp.k(2),repeat('f',64),'[]'),'campus active-slot cap is enforced');
SELECT ok(create_applicant_upload_slot(pg_temp.k(2002),pg_temp.k(20),repeat('f',64),'[]'),'another campus can still allocate');
INSERT INTO applicant_upload_slots(id,institution_id,secret_hash,files,state)
  SELECT pg_temp.k(3000+n),pg_temp.k(30),repeat('e',64),'[]','committed' FROM generate_series(1,60) n;
SELECT ok(NOT create_applicant_upload_slot(pg_temp.k(4001),pg_temp.k(30),repeat('f',64),'[]'),'campus issuance bound applies after slots are committed');
INSERT INTO applicant_upload_slots(id,institution_id,secret_hash,files,state)
  SELECT pg_temp.k(100+n),pg_temp.k(2),repeat('e',64),'[]','signing' FROM generate_series(1,99) n;
SELECT ok(NOT create_applicant_upload_slot(pg_temp.k(999),pg_temp.k(2),repeat('f',64),'[]'),'active slot cap is enforced');
SELECT * FROM finish();
ROLLBACK;
