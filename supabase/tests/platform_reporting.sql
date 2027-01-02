BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95980000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.report(view_name text,p jsonb DEFAULT '{}',u int DEFAULT 10) RETURNS jsonb LANGUAGE sql AS $$
  SELECT platform_report(pg_temp.k(u),jsonb_build_object('view',view_name)||p)
$$;
CREATE FUNCTION pg_temp.period() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('from','2012-02-28','to','2012-03-01','organization',pg_temp.k(1))
$$;
CREATE FUNCTION pg_temp.summary(p jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.report('analytics',pg_temp.period()||p)->'analytics'
$$;
CREATE FUNCTION pg_temp.events(p jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $$
  SELECT pg_temp.report('audit',pg_temp.period()||p)->'audit'
$$;
CREATE FUNCTION pg_temp.settings(r integer,v integer,p jsonb DEFAULT '{}',u int DEFAULT 10) RETURNS jsonb LANGUAGE sql AS $$
  SELECT save_report_settings(pg_temp.k(u),jsonb_build_object('request',pg_temp.k(r),'revision',v,
    'name','New report title','support','contact@reports.invalid','zone','UTC')||p)->'settings'
$$;
INSERT INTO organizations(id,name,created_at) VALUES
  (pg_temp.k(1),'Reports one','2012-02-27 18:30'),(pg_temp.k(2),'Reports two',NULL);
INSERT INTO institutions(id,name,organization_id,academic_time_zone,created_at) VALUES
  (pg_temp.k(3),'West',pg_temp.k(1),'Asia/Kolkata','2012-02-28 00:00+00'),
  (pg_temp.k(4),'East',pg_temp.k(1),NULL,NULL),
  (pg_temp.k(5),'North',pg_temp.k(2),'Australia/Sydney','2012-02-29 12:00+00');
INSERT INTO users(id,name,email,role,organization_id,institution_id,is_active,created_at)
  SELECT pg_temp.k(n),'Member '||n,n||'@reports.invalid',r,pg_temp.k(o),pg_temp.k(i),active,added::timestamp
  FROM (VALUES
    (10,'SUPER_ADMIN',NULL,NULL,true,'2012-03-02'),
    (11,'ORG_ADMIN',1,NULL,true,'2012-02-27 18:29:59.999'),
    (12,'INSTITUTION_ADMIN',1,3,true,'2012-02-27 18:30'),
    (13,'FACULTY',1,3,true,'2012-02-29 18:30'),
    (14,'PROGRAM_HEAD',1,4,true,'2012-02-28 18:30'),
    (15,'STUDENT',1,3,true,'2012-03-01 18:30'),
    (16,'STUDENT',1,4,true,NULL),
    (17,'HOD',1,4,false,'2012-03-01 18:29:59.999'),
    (18,'INSTITUTION_ADMIN',1,4,false,'2012-02-29'),
    (19,'STUDENT',2,5,true,'2012-02-29'),
    (20,'SUPER_ADMIN',NULL,NULL,false,'2012-02-29')) t(n,r,o,i,active,added);
INSERT INTO audit_logs(id,user_id,action,entity_type,entity_id,metadata,created_at)
  SELECT pg_temp.k(30+n),pg_temp.k(12),CASE WHEN n=1 THEN 'INSTITUTION_UPDATED' ELSE 'INSTITUTION_CREATED' END,
    'INSTITUTION',pg_temp.k(CASE WHEN n=24 THEN 4 WHEN n=25 THEN 5 ELSE 3 END),
    jsonb_build_object('secret','never-return','raw','other@example.invalid'),
    CASE WHEN n=0 THEN '2012-02-27 18:29:59'::timestamp WHEN n=1 THEN '2012-02-27 18:30'::timestamp
      WHEN n=26 THEN '2012-03-01 18:30'::timestamp ELSE '2012-02-29'::timestamp END FROM generate_series(0,26)n;
INSERT INTO audit_logs(user_id,action,entity_type,metadata,created_at)
  VALUES(NULL,'PUBLIC_APPLICATION_RECEIVED','ADMISSION_APPLICATION','{"organization_id":"invalid","status":"warning"}','2012-02-29');
UPDATE users SET role='FACULTY' WHERE id=pg_temp.k(12);
SELECT ok(NOT has_column_privilege('anon','public.audit_logs','metadata','select'),'no anonymous notes access');
SELECT ok(NOT has_column_privilege('authenticated','public.audit_logs','metadata','select'),'notes only visible through approved services');
SELECT ok(has_column_privilege('authenticated','public.audit_logs','action','select'),'action remains available in scoped summaries');
SELECT ok(has_column_privilege('service_role','public.audit_logs','metadata','select'),'preserve trusted history processing');
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT throws_ok($$SELECT metadata FROM public.audit_logs$$,'42501',NULL,'no raw notes in administrator client');
SELECT ok((SELECT count(id) FROM public.audit_logs)>0,'retain activity references');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok($$SELECT pg_temp.report('settings')$$,'42501',NULL,'anonymous report denied');
SELECT throws_ok($$SELECT pg_temp.settings(80,1)$$,'42501',NULL,'anonymous edit denied');
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT pg_temp.report('audit')$$,'42501',NULL,'no impersonating a platform actor through the data API');
SELECT throws_ok($$SELECT pg_temp.settings(80,1)$$,'42501',NULL,'no direct preference changes');
SELECT throws_ok($$SELECT * FROM skillarc_private.report_settings$$,'42501',NULL,'private preferences');
SELECT throws_ok($$SELECT * FROM skillarc_private.activity_context$$,'42501',NULL,'private event scope');
SELECT throws_ok($$SELECT skillarc_private.report_preferences()$$,'42501',NULL,'no unguarded preferences');
SET LOCAL ROLE service_role;
SELECT throws_ok($$SELECT pg_temp.report('settings','{}',11)$$,'42501',NULL,'organization administrator denied');
SELECT throws_ok($$SELECT pg_temp.report('audit','{}',20)$$,'42501',NULL,'inactive platform administrator denied');
SELECT throws_ok($$SELECT pg_temp.report('analytics','{}',13)$$,'42501',NULL,'faculty denied');
SELECT throws_ok($$SELECT pg_temp.settings(80,1,'{}',18)$$,'42501',NULL,'campus administrator denied');
SELECT throws_ok($$SELECT pg_temp.settings(80,1,'{}',20)$$,'42501',NULL,'inactive platform edit denied');
SELECT throws_ok($$SELECT pg_temp.report('unknown')$$,'22023',NULL,'only listed reports');
SELECT throws_ok($$SELECT pg_temp.report('analytics','{"days":100}')$$,'22023',NULL,'invalid period');
SELECT throws_ok($$SELECT pg_temp.report('analytics','{"from":"2012-02-29"}')$$,'22023',NULL,'missing end');
SELECT throws_ok($$SELECT pg_temp.report('audit','{"from":"2012-03-01","to":"2012-02-29"}')$$,'22023',NULL,'invalid order');
SELECT throws_ok($$SELECT pg_temp.report('audit','{"from":"2012-02-29","to":"2013-12-31"}')$$,'22023',NULL,'too long');
SELECT throws_ok($$SELECT pg_temp.report('audit','{"page":0}')$$,'22023',NULL,'invalid page');
SELECT throws_ok($$SELECT pg_temp.summary(jsonb_build_object('campus',pg_temp.k(5)))$$,'P0002',NULL,'wrong owner');
SELECT throws_ok($$SELECT pg_temp.summary(jsonb_build_object('organization',pg_temp.k(99)))$$,'P0002',NULL,'missing organization');
-- Members 11 through 18 belong to this organization, including its officer
-- without a campus. Changing member 12's role did not remove that account.
SELECT is((SELECT count(*) FROM users WHERE organization_id=pg_temp.k(1) AND is_active),6::bigint,'six active fixture accounts');
SELECT is((SELECT count(*) FROM users WHERE organization_id=pg_temp.k(1) AND NOT is_active),2::bigint,'two inactive fixture accounts');
SELECT is((SELECT count(*) FROM users WHERE organization_id=pg_temp.k(1) AND institution_id IS NULL),1::bigint,'organization officer has no campus');
SELECT is(pg_temp.summary()->'current','{"users":8,"organizations":1,"campuses":2,"activeAdmins":1,"faculty":4,"students":2}'::jsonb,'current records include inactive profiles but only active administrators');
SELECT is(pg_temp.summary()->'added','{"users":5,"organizations":1,"campuses":1}'::jsonb,'date-specific changes');
SELECT is(pg_temp.summary()->'undated','{"users":1,"organizations":0,"campuses":1}'::jsonb,'unknown dates');
SELECT is(pg_temp.summary()#>>'{days,1,day}','2012-02-29','leap day');
SELECT is(pg_temp.summary()#>>'{days,0,users}','1','lower bound inclusive');
SELECT is(pg_temp.summary()#>>'{days,1,users}','2','middle day');
SELECT is(pg_temp.summary()#>>'{days,2,users}','2','upper bound exclusive');
SELECT is(pg_temp.summary(jsonb_build_object('campus',pg_temp.k(3)))#>>'{current,users}','3','campus-specific membership');
SELECT is(pg_temp.summary('{"from":"2008-01-01","to":"2008-01-01"}')#>>'{days,0,users}','0','empty range day reported');
SELECT is(jsonb_array_length(pg_temp.report('analytics','{"days":7}')#>'{analytics,days}'),7,'week');
SELECT is(jsonb_array_length(pg_temp.report('analytics')#>'{analytics,days}'),30,'default month window');
SELECT is(jsonb_array_length(pg_temp.report('analytics','{"days":90}')#>'{analytics,days}'),90,'long window');
SELECT is(pg_temp.events()->>'total','24','all activities for the organization within the range');
SELECT is(jsonb_array_length(pg_temp.events()->'rows'),20,'bounded page');
SELECT is(jsonb_array_length(pg_temp.events('{"page":2}')->'rows'),4,'last page');
SELECT is(pg_temp.events('{"page":2}')#>>'{rows,3,id}',pg_temp.k(31)::text,'stable pagination at equal timestamps');
SELECT is(pg_temp.events('{"search":"institution updated"}')->>'total','1','label search');
SELECT is(pg_temp.events('{"search":"Member 12"}')->>'total','24','actor search');
SELECT is(pg_temp.events('{"search":"%"}')->>'total','0','literal search');
SELECT is(pg_temp.events('{"role":"INSTITUTION_ADMIN"}')->>'total','24','role when recorded');
SELECT is(pg_temp.events('{"role":"FACULTY"}')->>'total','0','no retrospective role reassignment');
SELECT is(pg_temp.events('{"status":"success"}')->>'total','0','status never inferred from row presence');
SELECT is(pg_temp.events('{"entity":"STUDENT"}')->>'total','0','type filter');
SELECT is(pg_temp.events(jsonb_build_object('campus',pg_temp.k(4)))->>'total','1','single campus activity');
SELECT is(pg_temp.events('{"search":"INSTITUTION_UPDATED"}')#>>'{rows,0,target}',pg_temp.k(3)::text,'target reference');
SELECT ok(pg_temp.events()::text NOT LIKE '%never-return%' AND pg_temp.events()::text NOT LIKE '%@%','email and raw metadata absent');
SELECT is(jsonb_array_length(pg_temp.summary()->'recent'),10,'bounded current report history');
SELECT is(pg_temp.report('audit','{"from":"2012-02-29","to":"2012-02-29","status":"warning"}')#>>'{audit,total}','1','unassigned public event retained');
SELECT is(pg_temp.report('settings')#>>'{settings,revision}','1','baseline untouched');
SELECT throws_ok($$SELECT pg_temp.settings(80,1,'{"zone":"not-a-clock"}')$$,'22023',NULL,'unknown zone rejected');
SELECT throws_ok($$SELECT pg_temp.settings(80,1,'{"name":"  "}')$$,'22023',NULL,'empty title');
SELECT throws_ok($$SELECT pg_temp.settings(80,1,'{"support":"person"}')$$,'22023',NULL,'bad contact');
SELECT throws_ok($$SELECT pg_temp.settings(80,1,'{"maintenance_mode":true}')$$,'22023',NULL,'no operational maintenance');
SELECT throws_ok($$SELECT pg_temp.settings(80,1,'{"allow_self_registration":true}')$$,'22023',NULL,'no registration edits');
SELECT is(pg_temp.settings(80,1)->>'revision','2','first edit');
SELECT is(pg_temp.settings(80,1)->>'revision','2','same receipt on retry');
SELECT throws_ok($$SELECT pg_temp.settings(80,1,'{"name":"Conflict"}')$$,'23505',NULL,'payload differs');
SELECT throws_ok($$SELECT pg_temp.settings(81,1,'{"name":"Stale"}')$$,'23505',NULL,'fresh request with stale revision');
SELECT is(pg_temp.settings(82,2)->>'revision','2','no change');
SELECT is(pg_temp.report('analytics')#>>'{settings,name}','New report title','updated reporting header');
SELECT is(pg_temp.report('analytics')#>>'{settings,zone}','UTC','updated report clock');
SELECT is(pg_temp.summary()#>>'{added,organizations}','0','UTC date moves an organization out of range');
SELECT is((SELECT academic_time_zone FROM institutions WHERE id=pg_temp.k(3)),'Asia/Kolkata','academic clock unchanged');
SELECT is((SELECT count(*) FROM audit_logs WHERE action='REPORT_SETTINGS_UPDATED' AND user_id=pg_temp.k(10)),1::bigint,'one revision one audit row');
SELECT ok(NOT EXISTS(SELECT FROM audit_logs WHERE action='REPORT_SETTINGS_UPDATED' AND metadata::text LIKE '%@%'),'no contact in audit data');
SELECT is(pg_temp.settings(83,2,'{"zone":"America/New_York"}')->>'revision','3','report supports a clock transition');
RESET ROLE;
INSERT INTO audit_logs(id,user_id,action,entity_type,entity_id,created_at)
  SELECT pg_temp.k(100+n),pg_temp.k(11),'TEST_TIME','INSTITUTION',pg_temp.k(3),v::timestamp
  FROM (VALUES(1,'2012-03-11 04:59:59'),(2,'2012-03-11 05:00'),(3,'2012-03-12 03:59:59'),(4,'2012-03-12 04:00'),
    (5,'2012-11-04 03:59:59'),(6,'2012-11-04 04:00'),(7,'2012-11-05 04:59:59'),(8,'2012-11-05 05:00')) t(n,v);
SET LOCAL ROLE service_role;
SELECT is(pg_temp.events('{"from":"2012-03-11","to":"2012-03-11"}')->>'total','2','23-hour day');
SELECT is(pg_temp.events('{"from":"2012-11-04","to":"2012-11-04"}')->>'total','2','25-hour day');
SELECT is(pg_temp.settings(84,3,'{"zone":"Asia/Kolkata","support":"","name":"SkillArc"}')->>'revision','4','restore');
SELECT is(pg_temp.report('settings')#>>'{settings,support}','','unset contact restored');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
