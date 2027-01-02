BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('96540000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.vec() RETURNS extensions.vector LANGUAGE sql IMMUTABLE AS $$
 SELECT ('['||array_to_string(array_fill(0.01::float,ARRAY[384]),',')||']')::extensions.vector
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Knowledge test');
INSERT INTO institutions(id,name,organization_id) VALUES(pg_temp.k(2),'Campus',pg_temp.k(1));
INSERT INTO departments(id,name,institution_id) VALUES(pg_temp.k(3),'Department',pg_temp.k(2));
INSERT INTO programs(id,name,institution_id,department_id) VALUES(pg_temp.k(4),'Program',pg_temp.k(2),pg_temp.k(3));
INSERT INTO sections(id,name,institution_id,program_id,semester) VALUES
 (pg_temp.k(5),'One',pg_temp.k(2),pg_temp.k(4),1),(pg_temp.k(6),'Two',pg_temp.k(2),pg_temp.k(4),1);
INSERT INTO subjects(id,name,code,institution_id,program_id,semester) VALUES
 (pg_temp.k(7),'A','KN-A',pg_temp.k(2),pg_temp.k(4),1),(pg_temp.k(8),'B','KN-B',pg_temp.k(2),pg_temp.k(4),1);
INSERT INTO users(id,role,institution_id,organization_id,department_id,is_active) VALUES
 (pg_temp.k(10),'FACULTY',pg_temp.k(2),pg_temp.k(1),pg_temp.k(3),true),
 (pg_temp.k(11),'STUDENT',pg_temp.k(2),pg_temp.k(1),pg_temp.k(3),true),
 (pg_temp.k(12),'PARENT',pg_temp.k(2),pg_temp.k(1),pg_temp.k(3),true),
 (pg_temp.k(13),'PROGRAM_HEAD',pg_temp.k(2),pg_temp.k(1),pg_temp.k(3),true),
 (pg_temp.k(14),'FACULTY',pg_temp.k(2),pg_temp.k(1),pg_temp.k(3),true),
 (pg_temp.k(15),'INSTITUTION_ADMIN',pg_temp.k(2),pg_temp.k(1),pg_temp.k(3),true);
INSERT INTO students(id,institution_id,program_id,section_id,semester) VALUES(pg_temp.k(11),pg_temp.k(2),pg_temp.k(4),pg_temp.k(5),1);
INSERT INTO parent_student_relations(parent_id,student_id) VALUES(pg_temp.k(12),pg_temp.k(11));
INSERT INTO faculty_subjects(id,institution_id,faculty_id,subject_id,section_id,semester) VALUES
 (pg_temp.k(20),pg_temp.k(2),pg_temp.k(10),pg_temp.k(7),pg_temp.k(5),1),
 (pg_temp.k(21),pg_temp.k(2),pg_temp.k(10),pg_temp.k(8),pg_temp.k(6),1),
 (pg_temp.k(22),pg_temp.k(2),pg_temp.k(14),pg_temp.k(7),NULL,1);
INSERT INTO timetable_slots(id,institution_id,section_id,subject_id,faculty_id,day,period,semester)
 VALUES(pg_temp.k(23),pg_temp.k(2),pg_temp.k(6),pg_temp.k(7),pg_temp.k(14),'Monday',1,1);
INSERT INTO program_head_assignments(head_id,program_id,institution_id) VALUES(pg_temp.k(13),pg_temp.k(4),pg_temp.k(2));
CREATE FUNCTION pg_temp.weaker(first_value float) RETURNS extensions.vector LANGUAGE sql IMMUTABLE AS $$
 SELECT ('['||first_value::text||','||array_to_string(array_fill(0.01::float,ARRAY[383]),',')||']')::extensions.vector
$$;
INSERT INTO knowledge_documents(id,organization_id,institution_id,title,original_filename,visibility,status,embedding_profile)
 SELECT pg_temp.k(n),pg_temp.k(1),pg_temp.k(2),'Document '||n,n||'.txt','institution','ready','test-profile' FROM generate_series(30,32) n;
INSERT INTO knowledge_chunks(id,document_id,organization_id,institution_id,subject_id,section_id,visibility,chunk_index,content,embedding,document_version)
 VALUES
 (pg_temp.k(40),pg_temp.k(30),pg_temp.k(1),pg_temp.k(2),pg_temp.k(7),pg_temp.k(5),'institution',0,'permitted',pg_temp.weaker(0.02),1),
 (pg_temp.k(41),pg_temp.k(31),pg_temp.k(1),pg_temp.k(2),pg_temp.k(7),pg_temp.k(6),'institution',0,'crossed',pg_temp.vec(),1),
 (pg_temp.k(42),pg_temp.k(32),pg_temp.k(1),pg_temp.k(2),NULL,NULL,'institution',0,'general',pg_temp.weaker(0.05),1);
CREATE FUNCTION pg_temp.results(actor int, actor_role text, max_results int DEFAULT 5) RETURNS text[] LANGUAGE sql AS $$
 SELECT array_agg(content ORDER BY content) FROM public.match_knowledge_chunks(pg_temp.vec(),0,max_results,
 pg_temp.k(actor),pg_temp.k(1),pg_temp.k(2),pg_temp.k(3),actor_role,ARRAY[pg_temp.k(7),pg_temp.k(8)],ARRAY[pg_temp.k(5),pg_temp.k(6)],'test-profile')
$$;
SELECT is(pg_temp.results(10,'FACULTY'),ARRAY['general','permitted'],'faculty exact pairs deny crossed pair despite caller arrays');
SELECT is(pg_temp.results(10,'FACULTY',1),ARRAY['permitted'],'denied closest chunk is filtered before ranking and limit');
SELECT is(pg_temp.results(11,'STUDENT'),ARRAY['general','permitted'],'learner receives current course and general material');
SELECT is(pg_temp.results(12,'PARENT'),ARRAY['general','permitted'],'parent receives linked learner course');
SELECT is(pg_temp.results(13,'PROGRAM_HEAD'),ARRAY['crossed','general','permitted'],'explicit program oversight covers both valid classes');
SELECT is(pg_temp.results(14,'FACULTY'),ARRAY['crossed','general'],'sectionless assignment plus timetable grants exact class');
SELECT is(pg_temp.results(10,'STUDENT'),NULL::text[],'stale or forged role is rejected');
UPDATE knowledge_chunks SET allowed_roles=ARRAY['FACULTY'] WHERE id=pg_temp.k(40);
SELECT is(pg_temp.results(11,'STUDENT'),ARRAY['general'],'allowed roles still constrain a matching course');
UPDATE knowledge_chunks SET allowed_roles='{}' WHERE id=pg_temp.k(40);
UPDATE knowledge_chunks SET visibility='private',owner_id=pg_temp.k(10) WHERE id=pg_temp.k(40);
SELECT is(pg_temp.results(11,'STUDENT'),ARRAY['general'],'private visibility still excludes a matching course');
UPDATE knowledge_chunks SET visibility='institution',owner_id=NULL WHERE id=pg_temp.k(40);
SELECT ok(NOT has_function_privilege('service_role','public.match_knowledge_chunks(extensions.vector,double precision,integer,uuid,uuid,uuid,uuid,text,uuid[],uuid[])','execute'),'legacy overload cannot bypass current pair checks');
SELECT ok(NOT has_function_privilege('authenticated','public.match_knowledge_chunks(extensions.vector,double precision,integer,uuid,uuid,uuid,uuid,text,uuid[],uuid[],text)','execute'),'authenticated cannot invoke privileged search');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT array_agg(content ORDER BY content) FROM knowledge_chunks
 WHERE document_id IN (pg_temp.k(30),pg_temp.k(31),pg_temp.k(32))),
 ARRAY['general','permitted'],'direct authenticated reads enforce exact scope too');
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(2),NULL,pg_temp.k(7),pg_temp.k(5),'institution'),true,
 'Faculty can publish to its actual class');
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(2),NULL,pg_temp.k(7),pg_temp.k(6),'institution'),false,
 'Faculty cannot cross subject and section authority');
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(2),NULL,pg_temp.k(7),NULL,'institution'),false,
 'Faculty cannot publish to an entire subject through one class assignment');
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(2),NULL,NULL,pg_temp.k(5),'institution'),false,
 'Faculty cannot publish to every subject in an assigned section');
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(2),NULL,NULL,NULL,'institution'),false,
 'Faculty cannot label a campus-wide policy');
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(2),NULL,NULL,NULL,'private'),true,
 'Faculty retains private notes');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(11)::text,true);
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(2),NULL,pg_temp.k(7),pg_temp.k(5),'institution'),false,
 'enrolment does not convey publication rights');
RESET ROLE;
UPDATE knowledge_documents SET visibility='private',owner_id=pg_temp.k(10) WHERE id=pg_temp.k(30);
UPDATE knowledge_chunks SET visibility='private',owner_id=pg_temp.k(10) WHERE id=pg_temp.k(40);
SELECT is(pg_temp.results(15,'INSTITUTION_ADMIN'),ARRAY['crossed','general'],
 'same-campus administrators cannot retrieve private peer content through the assistant');
SELECT is(pg_temp.results(10,'FACULTY'),ARRAY['general','permitted'],'the private owner still retrieves its note');
INSERT INTO knowledge_ingestion_jobs(id,document_id,requested_by,status) VALUES(pg_temp.k(51),pg_temp.k(30),pg_temp.k(10),'queued');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(15)::text,true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*) FROM knowledge_chunks WHERE document_id=pg_temp.k(30)),0::bigint,
 'same-campus administrators cannot read private peer content directly');
SELECT ok(NOT has_column_privilege('authenticated','knowledge_documents','storage_path','SELECT'),
 'browser cannot read the underlying storage path');
SELECT ok(NOT has_column_privilege('authenticated','knowledge_documents','failure_reason','SELECT'),
 'browser document reads exclude operational error text');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SELECT is((SELECT count(*) FROM knowledge_ingestion_jobs WHERE id=pg_temp.k(51)),1::bigint,'active requester can read own job');
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(999),NULL,pg_temp.k(7),pg_temp.k(5),'institution'),false,
 'stale campus context cannot publish');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(13)::text,true);
SELECT is(public.can_publish_knowledge_document(pg_temp.k(1),pg_temp.k(2),NULL,pg_temp.k(7),pg_temp.k(6),'institution'),false,
 'Program Head read oversight does not authorize publication');
RESET ROLE;
UPDATE users SET is_active=false WHERE id=pg_temp.k(10);
SELECT set_config('request.jwt.claim.sub',pg_temp.k(10)::text,true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*) FROM knowledge_ingestion_jobs WHERE id=pg_temp.k(51)),0::bigint,'suspended requester cannot read job');
RESET ROLE;
UPDATE users SET is_active=true WHERE id=pg_temp.k(10);
UPDATE knowledge_documents SET visibility='institution',owner_id=NULL WHERE id=pg_temp.k(30);
UPDATE knowledge_chunks SET visibility='institution',owner_id=NULL WHERE id=pg_temp.k(40);
INSERT INTO assignments(id,title,faculty_id,subject_id,section_ids,type)
 VALUES(pg_temp.k(52),'Scoped material',pg_temp.k(10),pg_temp.k(7),ARRAY[pg_temp.k(5)],'Material');
UPDATE knowledge_documents SET source_type='assignment',source_id=pg_temp.k(52)::text||':'||pg_temp.k(5)::text,
  subject_id=pg_temp.k(7),section_id=pg_temp.k(5) WHERE id=pg_temp.k(30);
SELECT is(pg_temp.results(11,'STUDENT'),ARRAY['general','permitted'],'current assignment target is readable');
UPDATE assignments SET section_ids=ARRAY[pg_temp.k(6)] WHERE id=pg_temp.k(52);
SELECT is(pg_temp.results(11,'STUDENT'),ARRAY['general'],'retargeting removes old search access before worker runs');
SELECT set_config('request.jwt.claim.sub',pg_temp.k(11)::text,true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*) FROM knowledge_chunks WHERE document_id=pg_temp.k(30)),0::bigint,'retargeting removes old direct access');
RESET ROLE;
UPDATE knowledge_ingestion_jobs SET status='running',locked_by='race-worker',lease_expires_at=now()+interval '3 minutes'
  WHERE id=pg_temp.k(51);
SET LOCAL ROLE service_role;
SELECT is((public.finalize_knowledge_ingestion_job(pg_temp.k(51),'race-worker')).status,'completed','service worker resolves an obsolete running job');
RESET ROLE;
SELECT is((SELECT status FROM knowledge_documents WHERE id=pg_temp.k(30)),'archived','obsolete running job cannot republish');
-- Restore the independent course fixture for the following role revocation checks.
UPDATE knowledge_documents SET source_type='upload',source_id=NULL,subject_id=NULL,section_id=NULL,status='ready' WHERE id=pg_temp.k(30);
INSERT INTO assignments(id,title,faculty_id,subject_id,section_ids,type)
 VALUES(pg_temp.k(54),'Versioned material',pg_temp.k(10),pg_temp.k(7),ARRAY[pg_temp.k(5)],'Material');
INSERT INTO knowledge_documents(id,organization_id,institution_id,subject_id,section_id,title,original_filename,
 visibility,status,source_type,source_id,document_version,embedding_profile)
 SELECT pg_temp.k(60+n),pg_temp.k(1),pg_temp.k(2),pg_temp.k(7),pg_temp.k(5),'Version '||n,'version.txt',
  'institution','processing','assignment',pg_temp.k(54)::text||':'||pg_temp.k(5)::text,n,'test-profile'
 FROM generate_series(1,4) n;
INSERT INTO knowledge_chunks(document_id,document_version,organization_id,institution_id,subject_id,section_id,
 visibility,chunk_index,content,embedding)
 SELECT pg_temp.k(60+n),n,pg_temp.k(1),pg_temp.k(2),pg_temp.k(7),pg_temp.k(5),'institution',0,'version-'||n,pg_temp.vec()
 FROM generate_series(1,4) n;
INSERT INTO knowledge_ingestion_jobs(id,document_id,status,locked_by,lease_expires_at)
 SELECT pg_temp.k(70+n),pg_temp.k(60+n),'running','publisher-'||n,clock_timestamp()+interval '3 minutes'
 FROM generate_series(1,4) n;
SET LOCAL ROLE service_role;
SELECT is((public.finalize_knowledge_ingestion_job(pg_temp.k(71),'publisher-1')).status,'completed','older version publishes first');
SELECT is((public.finish_knowledge_ingestion_job(pg_temp.k(72),'publisher-2','{"embedding_profile":"test-profile"}')).status,
 'completed','newer version replaces the ready version through the metadata-aware RPC');
SELECT is(pg_temp.results(11,'STUDENT'),ARRAY['general','permitted','version-2'],'replacement excludes earlier archived chunks from search');
SELECT is((public.finish_knowledge_ingestion_job(pg_temp.k(74),'publisher-4','{"embedding_profile":"test-profile"}')).status,
 'completed','newest version publishes before an older job finishes');
SELECT is((public.finalize_knowledge_ingestion_job(pg_temp.k(73),'publisher-3')).status,'completed','late older job closes without publishing');
SELECT is((SELECT array_agg(status ORDER BY document_version) FROM knowledge_documents
 WHERE source_type='assignment' AND source_id=pg_temp.k(54)::text||':'||pg_temp.k(5)::text),
 ARRAY['archived','archived','archived','ready'],'one ready assignment version with archive history');
SELECT is(pg_temp.results(11,'STUDENT'),ARRAY['general','permitted','version-4'],'late older chunks stay out of search');
SELECT is((SELECT count(*) FROM knowledge_chunks WHERE document_id IN
 (pg_temp.k(61),pg_temp.k(62),pg_temp.k(63),pg_temp.k(64))),4::bigint,'all assignment chunks remain in history');
SELECT throws_ok($$UPDATE knowledge_documents SET status='ready' WHERE id=pg_temp.k(63)$$,
 '23505',NULL,'database rejects a second ready version for the same assignment target');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub',pg_temp.k(11)::text,true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT array_agg(content) FROM knowledge_chunks WHERE document_id IN
 (pg_temp.k(61),pg_temp.k(62),pg_temp.k(63),pg_temp.k(64))),ARRAY['version-4'],'direct reads expose only the version still ready');
RESET ROLE;
UPDATE knowledge_documents SET status='archived' WHERE id=pg_temp.k(64);
DELETE FROM parent_student_relations WHERE parent_id=pg_temp.k(12);
SELECT is(pg_temp.results(12,'PARENT'),ARRAY['general'],'unlink immediately revokes course');
DELETE FROM program_head_assignments WHERE head_id=pg_temp.k(13);
SELECT is(pg_temp.results(13,'PROGRAM_HEAD'),ARRAY['general'],'removing program oversight immediately revokes course');
DELETE FROM timetable_slots WHERE id=pg_temp.k(23);
SELECT is(pg_temp.results(14,'FACULTY'),ARRAY['general'],'removing timetable duty immediately revokes course');
DELETE FROM faculty_subjects WHERE id=pg_temp.k(20);
SELECT is(pg_temp.results(10,'FACULTY'),ARRAY['general'],'removing explicit teaching immediately revokes course');
UPDATE users SET is_active=false WHERE id=pg_temp.k(11);
SELECT is(pg_temp.results(10,'FACULTY',1),ARRAY['general'],'ranking cannot recover a revoked result');
SELECT is(pg_temp.results(11,'STUDENT'),NULL::text[],'deactivated account cannot search');
INSERT INTO knowledge_ingestion_jobs(id,document_id,requested_by,status,locked_by,lease_expires_at)
 VALUES(pg_temp.k(53),pg_temp.k(32),pg_temp.k(15),'running','normal-worker',now()+interval '3 minutes');
UPDATE knowledge_documents SET status='processing' WHERE id=pg_temp.k(32);
SET LOCAL ROLE service_role;
SELECT is((public.finalize_knowledge_ingestion_job(pg_temp.k(53),'normal-worker')).status,'completed','service worker can publish a valid current document');
RESET ROLE;
SELECT is((SELECT status FROM knowledge_documents WHERE id=pg_temp.k(32)),'ready','valid current document is published');
SELECT ok(NOT has_function_privilege('authenticated','public.finalize_knowledge_ingestion_job(uuid,text)','execute'),
 'clients cannot impersonate an ingestion worker');
SELECT * FROM finish();
ROLLBACK;
