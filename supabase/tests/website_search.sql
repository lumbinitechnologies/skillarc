BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path = public, extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$
 SELECT ('94880000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub',pg_temp.k(n)::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.k(n),'role','authenticated')::text,true);
END $$;

INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'One'),(pg_temp.k(2),'Two');
INSERT INTO institutions(id,name,organization_id)
 SELECT pg_temp.k(n),'Campus '||n,pg_temp.k(CASE WHEN n=12 THEN 2 ELSE 1 END)
 FROM generate_series(10,12) AS n;
INSERT INTO departments(id,name,institution_id)
 SELECT pg_temp.k(n),'Department '||n,pg_temp.k(10+greatest(0,n-22)) FROM generate_series(21,24) n;
INSERT INTO programs(id,name,institution_id,department_id)
 SELECT pg_temp.k(n),'Program '||n,pg_temp.k(10+greatest(0,n-33)),pg_temp.k(20+greatest(1,n-31))
 FROM generate_series(31,35) n;
INSERT INTO sections(id,name,semester,institution_id,program_id)
 SELECT pg_temp.k(n),'Section '||n,1,pg_temp.k(10+greatest(0,n-43)),pg_temp.k(n-10)
 FROM generate_series(41,45) n;
INSERT INTO subjects(id,name,code,semester,institution_id,program_id)
 SELECT pg_temp.k(n),'Studio '||n,'ART'||n,1,pg_temp.k(10+greatest(0,n-53)),pg_temp.k(n-20)
 FROM generate_series(51,55) n;
INSERT INTO users(id,name,email,role,department_id,institution_id,organization_id,is_active)
 SELECT pg_temp.k(n), 'Record '||n,n||'@scope.invalid',r,pg_temp.k(d),pg_temp.k(i),pg_temp.k(o),a
 FROM (VALUES
 (61,'HOD',21,10,1,true),(62,'PROGRAM_HEAD',21,10,1,true),
 (63,'FACULTY',21,10,1,true),(64,'INSTITUTION_ADMIN',NULL,10,1,true),
 (65,'STUDENT',21,10,1,true),(66,'STUDENT',21,10,1,true),(67,'STUDENT',22,10,1,true),
 (68,'STUDENT',23,11,1,true),(69,'STUDENT',24,12,2,true),
 (70,'ORG_ADMIN',NULL,NULL,1,true),(71,'SUPER_ADMIN',NULL,NULL,NULL,true),
 (72,'PARENT',NULL,10,1,true),(73,'HOD',NULL,10,1,true),(74,'HOD',21,10,1,false),
 (75,'STUDENT',21,10,1,false),(76,'FACULTY',22,10,1,true)
 ) t(n,r,d,i,o,a);
INSERT INTO students(id,institution_id,program_id,section_id)
 SELECT pg_temp.k(n),pg_temp.k(10+greatest(0,n-67)),pg_temp.k(n-34),pg_temp.k(n-24)
 FROM generate_series(65,69) n;
INSERT INTO faculty_subjects(id,institution_id,faculty_id,subject_id,section_id,semester)
 VALUES(pg_temp.k(81),pg_temp.k(10),pg_temp.k(63),pg_temp.k(51),pg_temp.k(41),1),
 (pg_temp.k(82),pg_temp.k(10),pg_temp.k(76),pg_temp.k(53),pg_temp.k(43),1);
INSERT INTO assignments(id,title,subject_id,faculty_id,section_ids)
 VALUES (pg_temp.k(91),'Department coursework',pg_temp.k(51),pg_temp.k(63),ARRAY[pg_temp.k(41)]),
        (pg_temp.k(92),'Other department coursework',pg_temp.k(53),pg_temp.k(76),ARRAY[pg_temp.k(43)]),
        (pg_temp.k(93),'Historical mixed coursework',pg_temp.k(51),pg_temp.k(63),ARRAY[pg_temp.k(41),pg_temp.k(43)]);
INSERT INTO submissions(id,assignment_id,student_id,grade,feedback,status)
 VALUES(pg_temp.k(94),pg_temp.k(93),pg_temp.k(65),42,'Historical feedback','graded');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(61);
SELECT is((SELECT array_agg(id ORDER BY id) FROM subjects),ARRAY[pg_temp.k(51),pg_temp.k(52)],'department directory');
SELECT ok(public.current_user_can_manage_subject(pg_temp.k(51)),'department course allowed');
SELECT ok(public.current_user_can_manage_subject(pg_temp.k(52),pg_temp.k(42)),'second program within the department');
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(53)),'other department not manageable');
SELECT ok(NOT public.current_user_can_read_subject(pg_temp.k(53)),'indirect department read denied');
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(51),pg_temp.k(43)),'wrong department section');
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(51),pg_temp.k(42)),'wrong program section');
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(54)),'other campus');
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(55)),'other organization');
SELECT ok(public.current_user_can_manage_assignment(pg_temp.k(51),ARRAY[pg_temp.k(41)]),'within program');
SELECT ok(NOT public.current_user_can_manage_assignment(pg_temp.k(51),ARRAY[pg_temp.k(41),pg_temp.k(43)]),'mixed scope denied');
SELECT ok(NOT public.current_user_can_manage_assignment(pg_temp.k(51),ARRAY[pg_temp.k(42)]),'other program denied');
SELECT is((SELECT array_agg(id ORDER BY id) FROM assignments),ARRAY[pg_temp.k(91)],'oversight only reads in-scope coursework');
WITH attempted AS (UPDATE assignments SET title='Changed' WHERE id=pg_temp.k(91) RETURNING id)
SELECT is((SELECT count(*) FROM attempted),0::bigint,'oversight alone cannot edit same department coursework');
SELECT throws_ok($$INSERT INTO grade_columns(subject_id,title,created_by)
  VALUES(pg_temp.k(51),'Unassigned oversight',pg_temp.k(61))$$,'42501',NULL,'oversight alone cannot create a grade column');
SELECT pg_temp.actor(63);
SELECT throws_ok($$SELECT change_academic_results(jsonb_build_array(jsonb_build_object(
  'kind','submission','target_id',pg_temp.k(94),'student_id',pg_temp.k(65),
  'expected',0,'action','draft','work_revision',1,'score',43)))$$,'42501',NULL,
  'a mixed historical assignment cannot be graded through the privileged result action');
WITH changed AS (UPDATE assignments SET title='Published coursework' WHERE id=pg_temp.k(91) RETURNING id)
SELECT is((SELECT count(*) FROM changed),1::bigint,'assigned faculty may edit their own material');
SELECT throws_ok($$UPDATE assignments SET section_ids=ARRAY[pg_temp.k(41),pg_temp.k(43)]
  WHERE id=pg_temp.k(91)$$,'42501',NULL,'mixed coursework target is rejected by the write policy');
SELECT is((SELECT section_ids FROM assignments WHERE id=pg_temp.k(91)),
  ARRAY[pg_temp.k(41)],'rejected change preserves the original target');
WITH attempted AS (UPDATE assignments SET title='Changed' WHERE id=pg_temp.k(92) RETURNING id)
SELECT is((SELECT count(*) FROM attempted),0::bigint,'oversight cannot update another department coursework');
SELECT pg_temp.actor(73);
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(51)),'no department, no course oversight');
SELECT pg_temp.actor(74);
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(51)),'disabled HOD');
RESET ROLE;
SELECT is((SELECT title FROM assignments WHERE id=pg_temp.k(92)),
  'Other department coursework','denied update preserves the protected record');
SELECT is((SELECT section_ids FROM assignments WHERE id=pg_temp.k(93)),
  ARRAY[pg_temp.k(41),pg_temp.k(43)],'access restrictions preserve historical coursework');
SELECT is((SELECT grade FROM submissions WHERE id=pg_temp.k(94)),42::numeric,
  'denied mixed-scope grading preserves the visible mark');
UPDATE users SET department_id=pg_temp.k(22) WHERE id=pg_temp.k(61);
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(61);
SELECT ok(NOT public.current_user_can_manage_subject(pg_temp.k(51)),'department reassignment immediately revokes indirect access');
SELECT ok(public.current_user_can_manage_subject(pg_temp.k(53)),'the newly assigned department is visible');
SELECT is((SELECT array_agg(id ORDER BY id) FROM assignments),ARRAY[pg_temp.k(92)],'coursework visibility follows reassignment');

SELECT * FROM finish();
ROLLBACK;
