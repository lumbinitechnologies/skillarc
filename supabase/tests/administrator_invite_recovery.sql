BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95990000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES (pg_temp.k(1),'Group A'),(pg_temp.k(2),'Group B');
INSERT INTO institutions(id,name,organization_id) VALUES (pg_temp.k(3),'Campus A',pg_temp.k(1));
INSERT INTO users(id,role,organization_id,is_active) VALUES
 (pg_temp.k(10),'ORG_ADMIN',pg_temp.k(1),true), (pg_temp.k(11),'ORG_ADMIN',pg_temp.k(2),true),
 (pg_temp.k(12),'ORG_ADMIN',pg_temp.k(1),false);
CREATE FUNCTION pg_temp.reserve(n int) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.change_directory(pg_temp.k(10),jsonb_build_object('action','invite','request',pg_temp.k(n),
    'campus',pg_temp.k(3),'name','Administrator','email','staff'||n||'@recovery.invalid','role','INSTITUTION_ADMIN'))
$$;
SELECT set_config('test.binding',pg_temp.reserve(20)->>'binding',true);
SELECT set_config('test.binding2',pg_temp.reserve(21)->>'binding',true);
INSERT INTO auth.users(id,email,created_at,invited_at,raw_user_meta_data) VALUES
 (pg_temp.k(30),'staff20@recovery.invalid',clock_timestamp(),clock_timestamp(),jsonb_build_object('directory_reservation',current_setting('test.binding'))),
 (pg_temp.k(31),'staff21@recovery.invalid',clock_timestamp(),clock_timestamp(),'{}');
SELECT throws_ok($$SELECT public.recover_directory_invite(pg_temp.k(10),pg_temp.k(20))$$,'23505',NULL,'in flight request cannot be recovered');
UPDATE skillarc_private.directory_invites SET reserved_at=clock_timestamp()-interval '6 minutes' WHERE actor=pg_temp.k(10);
SELECT throws_ok($$SELECT public.recover_directory_invite(pg_temp.k(11),pg_temp.k(20))$$,'42501',NULL,'different actor cannot recover');
SELECT throws_ok($$SELECT public.recover_directory_invite(pg_temp.k(12),pg_temp.k(20))$$,'42501',NULL,'inactive actor cannot recover');
SELECT throws_ok($$SELECT public.recover_directory_invite(pg_temp.k(10),pg_temp.k(21))$$,'23505',NULL,'matching email without marker cannot be recovered');
SELECT is(jsonb_array_length(public.pending_directory_recoveries(pg_temp.k(10))),1,'only verified reservation listed');
SELECT is(jsonb_array_length(public.pending_directory_recoveries(pg_temp.k(11))),0,'other actor sees no reservations');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT public.recover_directory_invite(pg_temp.k(10),pg_temp.k(20))$$,'42501',NULL,'direct client cannot pass actor');
RESET ROLE;
SELECT is(public.recover_directory_invite(pg_temp.k(10),pg_temp.k(20))->>'delivery','failed','recovery does not claim delivery');
SELECT is((SELECT institution_id FROM users WHERE id=pg_temp.k(30)),pg_temp.k(3),'membership bound to reserved campus');
SELECT is((SELECT status FROM skillarc_private.directory_invites WHERE request_id=pg_temp.k(20)),'FAILED','explicit resend becomes available');
SELECT is((SELECT count(*) FROM audit_logs WHERE entity_id=pg_temp.k(30) AND action='ADMINISTRATOR_INVITED'),1::bigint,'recovery audited once');
SELECT throws_ok($$SELECT public.recover_directory_invite(pg_temp.k(10),pg_temp.k(20))$$,'23505',NULL,'recovery cannot repeat');
SELECT is(jsonb_array_length(public.pending_directory_recoveries(pg_temp.k(10))),0,'completed reservation no longer listed');
SELECT is(public.change_directory(pg_temp.k(10),jsonb_build_object('action','resend','request',pg_temp.k(22),'id',pg_temp.k(30),'version',1))->>'status','100','separate explicit resend remains available');
SELECT set_config('test.legacy_binding',pg_temp.reserve(23)->>'binding',true);
INSERT INTO auth.users(id,email,created_at,invited_at,raw_user_meta_data) VALUES
 (pg_temp.k(32),'staff23@recovery.invalid',clock_timestamp(),clock_timestamp(),
  jsonb_build_object('directory_reservation',current_setting('test.legacy_binding')));
SELECT is(public.complete_directory_invite(pg_temp.k(10),pg_temp.k(23),
  current_setting('test.legacy_binding')::uuid,NULL,'abort')->>'status','409','legacy route can record aborted after Auth commit');
UPDATE skillarc_private.directory_invites SET reserved_at=clock_timestamp()-interval '6 minutes' WHERE request_id=pg_temp.k(23);
SELECT is(jsonb_array_length(public.pending_directory_recoveries(pg_temp.k(10))),1,'untouched marker-bound aborted invitation can be recovered');
SELECT is(public.recover_directory_invite(pg_temp.k(10),pg_temp.k(23))->>'delivery','failed','legacy recovery binds without sending');
SELECT is((SELECT count(*) FROM audit_logs WHERE entity_id=pg_temp.k(32) AND action='ADMINISTRATOR_INVITED'),1::bigint,'legacy recovery audited once');
UPDATE skillarc_private.directory_invites SET reserved_at=clock_timestamp()-interval '6 minutes' WHERE request_id=pg_temp.k(22);
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT member->>'delivery' FROM jsonb_array_elements(public.administration_directory()->'administrators') member
  WHERE member->>'id'=pg_temp.k(30)::text),'failed','interrupted resend remains retryable in the normal directory');
RESET ROLE;
SELECT is(public.change_directory(pg_temp.k(10),jsonb_build_object('action','resend','request',pg_temp.k(24),
  'id',pg_temp.k(30),'version',1))->>'status','100','operator can explicitly reserve a retry');
SELECT * FROM finish();
ROLLBACK;
