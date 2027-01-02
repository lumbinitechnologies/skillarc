BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.j(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95950000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',pg_temp.j(n)::text,true);
END
$$;
INSERT INTO organizations(id,name,features) VALUES
  (pg_temp.j(1),'Campus group',ARRAY['placements']),(pg_temp.j(2),'Outside',ARRAY['placements']);
INSERT INTO institutions(id,organization_id,name,academic_time_zone)
  SELECT pg_temp.j(n),pg_temp.j(CASE WHEN n=5 THEN 2 ELSE 1 END),'Careers '||n,'Asia/Kolkata' FROM generate_series(3,5) n;
INSERT INTO users(id,name,role,institution_id,organization_id,is_active)
  SELECT pg_temp.j(n),'Actor '||n,r,CASE WHEN n IN (16,17,18) THEN NULL ELSE pg_temp.j(site) END,
    CASE WHEN n=18 THEN NULL ELSE pg_temp.j(CASE WHEN n=17 OR site=5 THEN 2 ELSE 1 END) END,n<>20
  FROM (VALUES (10,'STUDENT',3),(11,'STUDENT',3),(12,'INSTITUTION_ADMIN',3),(13,'INSTITUTION_ADMIN',3),
       (14,'INSTITUTION_ADMIN',4),(15,'INSTITUTION_ADMIN',5),(16,'ORG_ADMIN',3),(17,'ORG_ADMIN',5),(18,'SUPER_ADMIN',3),
       (19,'FACULTY',3),(20,'INSTITUTION_ADMIN',3),(21,'PARENT',3),(22,'HOD',3)) t(n,r,site);
INSERT INTO students(id,institution_id) SELECT pg_temp.j(n),pg_temp.j(3) FROM generate_series(10,11) n;
INSERT INTO companies(id,institution_id,name)
  SELECT pg_temp.j(30+n),pg_temp.j(n),'Partner '||n FROM generate_series(3,5) n;
INSERT INTO job_posts(id,company_id,institution_id,title,deadline)
  SELECT pg_temp.j(40+n),pg_temp.j(30+n),pg_temp.j(n),'Drive '||n,current_date+7 FROM generate_series(3,5) n;
INSERT INTO storage.buckets(id,name,public) VALUES('resumes','resumes',false) ON CONFLICT(id) DO UPDATE SET public=false;
SELECT set_config('test.path','verified/'||pg_temp.j(3)||'/'||pg_temp.j(10)||'/'||pg_temp.j(56)||'.pdf',true);
INSERT INTO storage.objects(bucket_id,name) VALUES('resumes',current_setting('test.path'));
CREATE FUNCTION pg_temp.change(op text,n int,patch jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.career_change(jsonb_build_object('request',pg_temp.j(n),'action',op)||patch)
$$;
CREATE FUNCTION pg_temp.apply(n int DEFAULT 60,j int DEFAULT 43)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.change('apply',n,jsonb_build_object('post',pg_temp.j(j),'version',1,'document',current_setting('test.doc')))
$$;
CREATE FUNCTION pg_temp.review(op text,n int,v int)
RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.change(op,n,jsonb_build_object('application',current_setting('test.app'),'version',v))
$$;
CREATE FUNCTION pg_temp.eligible(n int) RETURNS boolean LANGUAGE sql AS $$
  SELECT public.can_read_career_document(pg_temp.j(n),current_setting('test.path'))
$$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT throws_ok('SELECT pg_temp.eligible(12)','42501',NULL,'cannot check another account');
SELECT throws_ok($$SELECT public.set_career_document(pg_temp.j(10),0,current_setting('test.path'),'cv.pdf')$$,
  '42501',NULL,'no direct submission of unverified documents');
SELECT throws_ok($$INSERT INTO applications(job_post_id,student_id,status) VALUES(pg_temp.j(43),pg_temp.j(10),'SELECTED')$$,
  '42501',NULL,'no self-attestation');
SELECT throws_ok('SELECT resume_url FROM applications','42501',NULL,'raw file references stay private');
SELECT throws_ok('SELECT * FROM skillarc_private.career_files','42501',NULL,'no private file table');
SELECT throws_ok($$SELECT pg_temp.change('apply',60,jsonb_build_object('post',pg_temp.j(43),'version',1))$$,
  '40001',NULL,'no application before upload');
RESET ROLE;
SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT public.set_career_document(pg_temp.j(11),0,current_setting('test.path'),'cv.pdf')$$,
  '23514',NULL,'wrong applicant folder');
SELECT set_config('test.doc',public.set_career_document(pg_temp.j(10),0,current_setting('test.path'),'cv.pdf')->>'id',true);
SELECT throws_ok($$SELECT public.set_career_document(pg_temp.j(10),0,current_setting('test.path'),'cv.pdf')$$,
  '40001',NULL,'stale replacement');
SELECT ok(pg_temp.eligible(10),'candidate can read');
SELECT ok(NOT pg_temp.eligible(11),'other candidate denied');
SELECT ok(NOT pg_temp.eligible(12),'admin without an application denied');
RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(11);
SELECT throws_ok('SELECT pg_temp.apply()','40001',NULL,'wrong file owner');
SELECT pg_temp.actor(10);
SELECT throws_ok('SELECT pg_temp.apply(60,44)','42501',NULL,'other campus in same group');
SELECT throws_ok('SELECT pg_temp.apply(60,45)','42501',NULL,'foreign campus');
SELECT set_config('test.app',pg_temp.apply()->>'id',true);
SELECT is(pg_temp.apply()->>'id',current_setting('test.app'),'same acknowledgement');
SELECT throws_ok('SELECT pg_temp.apply(61)','40001',NULL,'second submission denied');
SELECT is((SELECT count(id)::integer FROM applications),1,'one application visible to owner');
SELECT is(jsonb_array_length(public.career_board()->'students'),0,'students only get vacancies and their own work');
SELECT pg_temp.actor(11);
SELECT is((SELECT count(id)::integer FROM applications),0,'no peer details');
SELECT throws_ok($$SELECT pg_temp.review('withdraw',61,1)$$,'42501',NULL,'no peer withdrawal');
SELECT pg_temp.actor(15);
SELECT throws_ok($$SELECT pg_temp.review('claim',61,1)$$,'42501',NULL,'foreign office denied');
SELECT pg_temp.actor(14);
SELECT throws_ok($$SELECT pg_temp.review('claim',61,1)$$,'42501',NULL,'sibling office denied');
SELECT pg_temp.actor(16);
SELECT is(jsonb_array_length(public.career_board()->'drives'),2,'organization can manage two campuses');
SELECT is(jsonb_array_length(public.career_board()->'applications'),0,'no organization application list');
SELECT throws_ok($$SELECT pg_temp.review('claim',61,1)$$,'42501',NULL,'organization cannot handle application');
SELECT pg_temp.actor(18);
SELECT is(jsonb_array_length(public.career_board()->'drives'),3,'global posting management');
SELECT throws_ok($$SELECT pg_temp.review('claim',61,1)$$,'42501',NULL,'super admin cannot claim');
SELECT pg_temp.actor(12);
SELECT ok(public.career_board()::text NOT LIKE '%cv.pdf%','no résumé before claim');
SELECT is(pg_temp.review('claim',61,1)->>'revision','2','officer takes responsibility');
SELECT is(public.career_board()#>>'{applications,0,document,name}','cv.pdf','handler sees submitted file');
SELECT pg_temp.actor(13);
SELECT ok(public.career_board()::text NOT LIKE '%cv.pdf%','other officer denied');
SELECT throws_ok($$SELECT pg_temp.review('claim',62,2)$$,'40001',NULL,'no takeover');
SELECT throws_ok($$SELECT pg_temp.review('release',62,2)$$,'42501',NULL,'no forced release');
RESET ROLE;
SELECT ok(pg_temp.eligible(12),'handler can download');
SELECT ok(NOT pg_temp.eligible(13),'other officer denied');
SELECT ok(NOT pg_temp.eligible(16),'org denied');
SELECT ok(NOT pg_temp.eligible(18),'super admin denied');
SELECT ok(NOT pg_temp.eligible(19),'faculty denied');
UPDATE organizations SET features='{}' WHERE id=pg_temp.j(1);
SELECT ok(NOT pg_temp.eligible(12),'feature removal revokes handler');
SELECT ok(NOT pg_temp.eligible(10),'feature removal revokes applicant access');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is(public.career_board(),NULL::jsonb,'board disabled');
SELECT is((SELECT count(id)::integer FROM job_posts),0,'direct posts hidden');
SELECT is((SELECT count(id)::integer FROM companies),0,'direct recruiters hidden');
SELECT throws_ok('SELECT pg_temp.apply()','42501',NULL,'retry rechecks license');
SELECT throws_ok($$INSERT INTO storage.objects(bucket_id,name,owner_id)
  VALUES('resumes','resumes/'||pg_temp.j(10)::text||'/old.pdf',pg_temp.j(10)::text)$$,'42501',NULL,'direct upload also gated');
RESET ROLE;
UPDATE organizations SET features=ARRAY['placements'] WHERE id=pg_temp.j(1);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(12);
SELECT is(pg_temp.review('release',63,2)->>'revision','3','release review');
RESET ROLE;
SELECT ok(NOT pg_temp.eligible(12),'release removes document');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(13);
SELECT is(pg_temp.review('claim',64,3)->>'revision','4','new claim after release');
SELECT pg_temp.actor(10);
SELECT throws_ok($$SELECT pg_temp.review('withdraw',65,1)$$,'40001',NULL,'stale applicant view');
SELECT is(pg_temp.review('withdraw',65,4)->>'revision','5','withdraw by owner');
SELECT is((SELECT status FROM applications WHERE id=current_setting('test.app')::uuid),'WITHDRAWN','preserve withdrawn record');
SELECT throws_ok('SELECT pg_temp.apply(71)','40001',NULL,'no duplicate after withdrawal');
SELECT pg_temp.actor(13);
SELECT throws_ok($$SELECT pg_temp.review('claim',66,5)$$,'40001',NULL,'cannot claim withdrawn');
RESET ROLE;
SELECT ok(NOT pg_temp.eligible(13),'withdrawal revokes handler');
SELECT ok(pg_temp.eligible(10),'applicant keeps own submitted copy');
SELECT is((SELECT count(*)::integer FROM skillarc_private.career_changes),5,'only confirmed changes audited');
SELECT ok((SELECT handler_id IS NULL FROM applications WHERE id=current_setting('test.app')::uuid),'no handler after withdrawal');
INSERT INTO programs(id,name,organization_id,institution_id)
VALUES(pg_temp.j(100),'Transition',pg_temp.j(1),pg_temp.j(3));
INSERT INTO enrolments(id,student_id,institution_id,program_id,status,started_at,ended_at)
VALUES(pg_temp.j(101),pg_temp.j(10),pg_temp.j(3),pg_temp.j(100),'WITHDRAWN',current_date-60,current_date-1);
SELECT ok(NOT pg_temp.eligible(10),'dated withdrawal overrides active login');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is(career_board(),NULL::jsonb,'withdrawn profile denied');
SELECT is(career_practice_role(),NULL::text,'practice follows current enrolment');
SELECT is((SELECT count(id)::int FROM applications),0,'no raw application after withdrawal');
RESET ROLE;
UPDATE enrolments SET status='ACTIVE',started_at=(now() AT TIME ZONE 'Asia/Kolkata')::date+1,ended_at=NULL WHERE id=pg_temp.j(101);
SELECT ok(NOT pg_temp.eligible(10),'cannot access before the start');
UPDATE enrolments SET started_at=(now() AT TIME ZONE 'Asia/Kolkata')::date,
  ended_at=(now() AT TIME ZONE 'Asia/Kolkata')::date WHERE id=pg_temp.j(101);
SELECT ok(pg_temp.eligible(10),'enrolment boundaries include both campus dates');
UPDATE enrolments SET status='COMPLETED' WHERE id=pg_temp.j(101);
SELECT ok(NOT pg_temp.eligible(10),'completed record alone does not establish active access');
UPDATE enrolments SET status='ENROLLED' WHERE id=pg_temp.j(101);
SELECT set_config('test.earlier','resumes/'||pg_temp.j(10)||'/self.pdf',true);
INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES
  ('resumes',current_setting('test.earlier'),pg_temp.j(10)::text);
SELECT ok(public.can_read_career_document(pg_temp.j(10),current_setting('test.earlier')),'retain own private upload');
SELECT ok(NOT public.can_read_career_document(pg_temp.j(11),current_setting('test.earlier')),'other student denied own-folder link');
SELECT ok(NOT public.can_read_career_document(pg_temp.j(12),current_setting('test.earlier')),'administrator denied unsubmitted file');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is(public.career_practice_role(),'STUDENT','enabled practice actor');
SELECT pg_temp.actor(18);
SELECT is(public.career_practice_role(),'SUPER_ADMIN','practice on behalf of own account');
SELECT pg_temp.actor(21);
SELECT is(public.career_practice_role(),NULL::text,'no parent practice access');
SELECT pg_temp.actor(20);
SELECT is(public.career_practice_role(),NULL::text,'inactive administrator denied');
RESET ROLE;
UPDATE organizations SET features='{}' WHERE id=pg_temp.j(1);
SELECT ok(NOT public.can_read_career_document(pg_temp.j(10),current_setting('test.earlier')),'legacy downloads also respect feature');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is(public.career_practice_role(),NULL::text,'practice disabled with placement feature');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
