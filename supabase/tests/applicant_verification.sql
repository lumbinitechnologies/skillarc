BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('99000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES (pg_temp.k(1),'Test A'),(pg_temp.k(2),'Test B');
INSERT INTO institutions(id,organization_id,name)
SELECT pg_temp.k(n), pg_temp.k(CASE WHEN n=13 THEN 2 ELSE 1 END), 'Campus '||n FROM generate_series(11,13) n;
UPDATE organizations SET features=ARRAY['admissions_workflow'] WHERE id=pg_temp.k(1);
INSERT INTO users(id,role,organization_id,institution_id,is_active,email)
  VALUES (pg_temp.k(52),'INSTITUTION_ADMIN',pg_temp.k(1),pg_temp.k(11),true,'case13@example.invalid');
INSERT INTO admissions_applications(id,institution_id,first_name,last_name,email,reference_number,status)
 SELECT pg_temp.k(n),pg_temp.k(11),'Synthetic','Applicant','case'||n||'@example.invalid',
   'APP-2026-'||CASE WHEN n=19 THEN 1018 ELSE 1000+n END,'OFFER_SENT' FROM generate_series(1,19) n;
INSERT INTO offer_letters(id,application_id,term_start,status)
 SELECT pg_temp.k(100+n),pg_temp.k(n),current_date+10, CASE WHEN n=9 THEN 'EXPIRED' ELSE 'SENT' END
 FROM generate_series(1,19) n;

INSERT INTO admission_documents_v2(id,application_id,institution_id,document_type,version,rendered_html,created_by)
  VALUES(pg_temp.k(61),pg_temp.k(1),pg_temp.k(11),'AGREEMENT',1,'Reviewed terms',pg_temp.k(52));
UPDATE offer_letters SET rendered_html='Reviewed offer', agreement_document_id=pg_temp.k(61),
  term_end=current_date+40,course_fees=725 WHERE id=pg_temp.k(101);
SELECT ok(NOT has_table_privilege('anon','skillarc_private.applicant_codes','SELECT'), 'no public proof reads');
SELECT ok(NOT has_table_privilege('authenticated','skillarc_private.applicant_codes','INSERT'), 'no user proof forgery');
SELECT ok(NOT has_function_privilege('anon','public.issue_applicant_code(text,text,uuid,text)','EXECUTE'), 'no public address lookup');
SELECT ok(NOT has_function_privilege('authenticated','public.verify_applicant_code(text,text,uuid,text,text)','EXECUTE'), 'no direct verification');
SELECT ok(NOT has_function_privilege('authenticated','public.submit_public_application(jsonb,jsonb)','EXECUTE'), 'no direct submission');
SELECT ok(NOT has_function_privilege('authenticated','public.admissions_transition(uuid,text,uuid,text)','EXECUTE'), 'no direct status change');

SET LOCAL ROLE service_role;
SELECT is(issue_applicant_code('APP-2026-100', 'track',NULL,repeat('a',64)),NULL,'partial reference rejected');
SELECT is(issue_applicant_code('APP-2026-1018','track',NULL,repeat('a',64)),NULL,'duplicate old references fail closed');
SELECT is(issue_applicant_code('APP-2026-1001','track',NULL,repeat('a',64)),'case1@example.invalid','registered address only');
SELECT is(issue_applicant_code('APP-2026-1001','track',NULL,repeat('b',64)),NULL,'resend cooldown');
SELECT is(verify_applicant_code('APP-2026-1001','decline',pg_temp.k(101),repeat('a',64),NULL),NULL,'code cannot authorize a different purpose');
SELECT is(verify_applicant_code('APP-2026-1001','track',NULL,repeat('a',64),NULL)->>'id',pg_temp.k(1)::text,'tracking succeeds once');
SELECT is(verify_applicant_code('APP-2026-1001','track',NULL,repeat('a',64),NULL),NULL,'replay denied');
SELECT is(issue_applicant_code('APP-2026-1001','accept',pg_temp.k(101),repeat('b',64)),'case1@example.invalid','verified tracking permits immediate new offer code');
SELECT is(verify_applicant_code('APP-2026-1001','accept',pg_temp.k(102),repeat('b',64),'signature'),NULL,'different offer refused');
SELECT is(verify_applicant_code('APP-2026-1001','accept',pg_temp.k(101),repeat('b',64),'signature')->>'status','OFFER_ACCEPTED','accept once');
SELECT is(verify_applicant_code('APP-2026-1001','accept',pg_temp.k(101),repeat('b',64),'signature'),NULL,'decision replay denied');
SELECT is((SELECT count(*) FROM admission_status_history WHERE application_id=pg_temp.k(1) AND actor_kind='VERIFIED_APPLICANT' AND actor_id IS NULL),1::bigint,'one attributed transition');
SELECT is((SELECT count(*) FROM audit_logs WHERE entity_id=pg_temp.k(1) AND metadata->>'new_status'='OFFER_ACCEPTED'),1::bigint,'one audit entry');
SELECT ok((SELECT signed_at IS NOT NULL AND status='ACCEPTED' FROM offer_letters WHERE id=pg_temp.k(101)), 'signed offer recorded');
SELECT is(issue_applicant_code('APP-2026-1002','decline',pg_temp.k(102),repeat('e',64)),'case2@example.invalid','decline code issued');
SELECT is(verify_applicant_code('APP-2026-1002','decline',pg_temp.k(102),repeat('e',64),NULL)->>'status','DECLINED','decline');
SELECT ok((SELECT signed_at IS NULL AND status='DECLINED' FROM offer_letters WHERE id=pg_temp.k(102)), 'decline never signs');
SELECT is(issue_applicant_code('APP-2026-1003','track',NULL,repeat('a',64)),'case3@example.invalid','issue before expiry');
UPDATE skillarc_private.applicant_codes SET expires_at=now() WHERE application_id=pg_temp.k(3);
SELECT is(verify_applicant_code('APP-2026-1003','track',NULL,repeat('a',64),NULL),NULL,'expired code refused');
SELECT is(issue_applicant_code('APP-2026-1004','track',NULL,repeat('a',64)),'case4@example.invalid','issue before failures');
DO $$ BEGIN FOR i IN 1..5 LOOP
 PERFORM public.verify_applicant_code('APP-2026-1004','track',NULL,repeat('b',64),NULL);
END LOOP; END $$;
SELECT ok((SELECT failures=5 AND locked_until > now() AND proof IS NULL FROM skillarc_private.applicant_codes WHERE application_id=pg_temp.k(4)), 'five failures lock and invalidate');
SELECT is(verify_applicant_code('APP-2026-1004','track',NULL,repeat('a',64),NULL),NULL,'correct code after limit denied');
UPDATE skillarc_private.applicant_codes SET issued_at=now()-interval '2 minutes' WHERE application_id=pg_temp.k(4);
SELECT is(issue_applicant_code('APP-2026-1004','track',NULL,repeat('c',64)),NULL,'resend cannot bypass lock');
UPDATE skillarc_private.applicant_codes SET locked_until=now(),window_start=now()-interval '16 minutes' WHERE application_id=pg_temp.k(4);
SELECT is(issue_applicant_code('APP-2026-1004','track',NULL,repeat('c',64)),'case4@example.invalid','recovery after lock expiry');
SELECT is(verify_applicant_code('APP-2026-1004','track',NULL,repeat('c',64),NULL)->>'id',pg_temp.k(4)::text,'replacement works after recovery');
SELECT is(issue_applicant_code('APP-2026-1005','track',NULL,repeat('a',64)),'case5@example.invalid','send one');
UPDATE skillarc_private.applicant_codes SET issued_at=now()-interval '2 minutes' WHERE application_id=pg_temp.k(5);
SELECT is(issue_applicant_code('APP-2026-1005','track',NULL,repeat('b',64)),'case5@example.invalid','send two');
SELECT is(verify_applicant_code('APP-2026-1005','track',NULL,repeat('a',64),NULL),NULL,'old code refused');
UPDATE skillarc_private.applicant_codes SET issued_at=now()-interval '2 minutes' WHERE application_id=pg_temp.k(5);
SELECT is(issue_applicant_code('APP-2026-1005','track',NULL,repeat('c',64)),'case5@example.invalid','send three');
UPDATE skillarc_private.applicant_codes SET issued_at=now()-interval '2 minutes' WHERE application_id=pg_temp.k(5);
SELECT is(issue_applicant_code('APP-2026-1005','track',NULL,repeat('d',64)),NULL,'rolling burst capped');
SELECT is(issue_applicant_code('APP-2026-1006','track',NULL,repeat('a',64)),'case6@example.invalid','issue before correction');
UPDATE admissions_applications SET email='corrected@example.invalid' WHERE id=pg_temp.k(6);
SELECT is(verify_applicant_code('APP-2026-1006','track',NULL,repeat('a',64),NULL),NULL,'changed inbox invalidates');
SELECT is(issue_applicant_code('APP-2026-1007','accept',pg_temp.k(107),repeat('a',64)),'case7@example.invalid','issue before supersession');
INSERT INTO offer_letters(application_id,version,term_start,status) VALUES(pg_temp.k(7),2,current_date+30,'SENT');
SELECT is(verify_applicant_code('APP-2026-1007','accept',pg_temp.k(107),repeat('a',64),'signature'),NULL,'superseded offer refused');
SELECT is(issue_applicant_code('APP-2026-1008','accept',pg_temp.k(108),repeat('a',64)),'case8@example.invalid','issue before signature check');
SELECT is(verify_applicant_code('APP-2026-1008','accept',pg_temp.k(108),repeat('a',64),NULL),NULL,'empty signature refused');
SELECT is(issue_applicant_code('APP-2026-1009','accept',pg_temp.k(109),repeat('a',64)),NULL,'expired offer refused');
SELECT is(issue_applicant_code('APP-2026-1010','accept',pg_temp.k(109),repeat('a',64)),NULL,'foreign offer refused');
SELECT ok((SELECT bool_and(status='OFFER_SENT') FROM admissions_applications WHERE id NOT IN (pg_temp.k(1),pg_temp.k(2))),'denied transitions preserve status');
SELECT matches(submit_public_application(jsonb_build_object('institution_id',pg_temp.k(11),'first_name','Synthetic',
 'last_name','Submit','email','submit@example.invalid','status','ENROLLED','reference_number','forged'),'[]')->>'reference_number',
 '^APP-[0-9]{4}-[0-9A-F]{32}$','new submission has server-generated reference');
SELECT is((SELECT count(*) FROM admission_status_history h JOIN admissions_applications a ON a.id=h.application_id
 WHERE a.email='submit@example.invalid' AND a.status='APPLIED' AND h.actor_id IS NULL AND h.actor_kind='PUBLIC_APPLICATION'),1::bigint,'public attribution without staff impersonation');
SELECT is((SELECT status FROM admission_documents_v2 WHERE id=pg_temp.k(61)),'SIGNED','only accepted version is signed');
SELECT is(issue_applicant_code('APP-2026-1011','accept',pg_temp.k(111),repeat('a',64)),'case11@example.invalid','issue before agreement check');
SELECT is(verify_applicant_code('APP-2026-1011','accept',pg_temp.k(111),repeat('a',64),'signature'),NULL,'do not sign absent terms');
SELECT is(issue_applicant_code('APP-2026-1014','track',NULL,repeat('a',64)),'case14@example.invalid','old offer tracker remains available');
SELECT is((verify_applicant_code('APP-2026-1014','track',NULL,repeat('a',64),NULL)
  #>>'{application,offer,can_sign}')::boolean,false,'incomplete legacy terms need a renewed offer before signing');
SELECT is(issue_applicant_code('APP-2026-1012','track',NULL,repeat('a',64)),'case12@example.invalid','issue before flag change');
UPDATE organizations SET features='{}' WHERE id=pg_temp.k(1);
SELECT is(verify_applicant_code('APP-2026-1012','track',NULL,repeat('a',64),NULL),NULL,'flag checked again at redemption');
SELECT is(issue_applicant_code('APP-2026-1013','track',NULL,repeat('a',64)),NULL,'disabled institution sends no code');
SELECT throws_ok($test$ SELECT submit_public_application(jsonb_build_object('institution_id',pg_temp.k(11),
  'first_name','Offline','last_name','Applicant','email','paused@example.invalid'),'[]') $test$,
  '23514','Admissions unavailable','disabled submitted rows roll back');
UPDATE organizations SET features=ARRAY['admissions_workflow'] WHERE id=pg_temp.k(1);
SELECT throws_ok($test$ UPDATE admissions_applications SET student_id=pg_temp.k(52) WHERE id=pg_temp.k(13) $test$,
 '23514','Confirm the student account at this institution before enrolment','staff linkage refused');
SELECT ok((SELECT student_id IS NULL FROM admissions_applications WHERE id=pg_temp.k(13)),'no accidental staff linkage');
SELECT lives_ok($test$ SELECT submit_public_application(jsonb_build_object('institution_id',pg_temp.k(11),
  'first_name','Files','last_name','Applicant','email','file@example.invalid'),
  '[{"document_name":"Identity","file_url":"private-object"}]') $test$, 'file rows satisfy status constraint');
SELECT is((SELECT count(*) FROM admission_documents WHERE file_url='private-object' AND status='PENDING'),1::bigint,'files start pending');
SELECT throws_ok($test$ SELECT submit_public_application(jsonb_build_object('institution_id',pg_temp.k(11),
  'first_name','Files','last_name','Applicant','email','incomplete@example.invalid'),
  '[{"document_name":"Identity"}]') $test$, '23502',NULL,'missing file rolls back transaction');
SELECT is((SELECT count(*) FROM admissions_applications WHERE email='incomplete@example.invalid'),0::bigint,'no record on failure');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
