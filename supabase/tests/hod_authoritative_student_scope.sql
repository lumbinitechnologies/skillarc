BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.k(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
 SELECT ('96550000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
INSERT INTO organizations(id,name) VALUES(pg_temp.k(1),'Synthetic HOD authority');
INSERT INTO institutions(id,organization_id,name) VALUES(pg_temp.k(2),pg_temp.k(1),'Campus');
INSERT INTO departments(id,institution_id,name) VALUES
 (pg_temp.k(3),pg_temp.k(2),'Original department'),(pg_temp.k(4),pg_temp.k(2),'Destination department');
INSERT INTO programs(id,institution_id,department_id,name) VALUES(pg_temp.k(5),pg_temp.k(2),pg_temp.k(3),'Moved program');
INSERT INTO sections(id,institution_id,program_id,semester,name) VALUES(pg_temp.k(6),pg_temp.k(2),pg_temp.k(5),1,'Section');
INSERT INTO subjects(id,institution_id,program_id,semester,name,code) VALUES(pg_temp.k(7),pg_temp.k(2),pg_temp.k(5),1,'Unit','HOD77');
INSERT INTO users(id,organization_id,institution_id,department_id,role,name,email,is_active) VALUES
 (pg_temp.k(10),pg_temp.k(1),pg_temp.k(2),pg_temp.k(3),'HOD','Original HOD','original@hod.invalid',true),
 (pg_temp.k(11),pg_temp.k(1),pg_temp.k(2),pg_temp.k(4),'HOD','Destination HOD','destination@hod.invalid',true),
 (pg_temp.k(12),pg_temp.k(1),pg_temp.k(2),pg_temp.k(3),'STUDENT','Scoped Learner','scoped@hod.invalid',true);
INSERT INTO students(id,institution_id,program_id,section_id) VALUES(pg_temp.k(12),pg_temp.k(2),pg_temp.k(5),pg_temp.k(6));
INSERT INTO knowledge_documents(id,organization_id,institution_id,subject_id,section_id,title,original_filename,visibility,status)
 VALUES(pg_temp.k(20),pg_temp.k(1),pg_temp.k(2),pg_temp.k(7),pg_temp.k(6),'Unit outline','outline.txt','institution','ready');
INSERT INTO knowledge_chunks(id,document_id,organization_id,institution_id,subject_id,section_id,visibility,chunk_index,content,document_version)
 VALUES(pg_temp.k(21),pg_temp.k(20),pg_temp.k(1),pg_temp.k(2),pg_temp.k(7),pg_temp.k(6),'institution',0,'Scoped outline',1);
-- Model cached drift from a populated deployment before the correction.
UPDATE users SET department_id=pg_temp.k(4) WHERE id=pg_temp.k(12);
CREATE FUNCTION pg_temp.actor(n int) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 PERFORM set_config('request.jwt.claim.sub',pg_temp.k(n)::text,true);
END $$;
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is((SELECT count(*) FROM users WHERE id=pg_temp.k(12)),1::bigint,'current department gets authoritative profile despite stale cache');
SELECT is((SELECT count(*) FROM students WHERE id=pg_temp.k(12)),1::bigint,'current department has roster access');
SELECT is((SELECT count(*) FROM public.search_website('Scoped Learner')),1::bigint,'current department can search valid profile');
SELECT is((SELECT count(*) FROM knowledge_chunks WHERE document_id=pg_temp.k(20)),1::bigint,'current department can read course knowledge');
SELECT pg_temp.actor(11);
SELECT is((SELECT count(*) FROM users WHERE id=pg_temp.k(12)),0::bigint,'stale denormalized cache cannot grant a profile');
SELECT is((SELECT count(*) FROM students WHERE id=pg_temp.k(12)),0::bigint,'stale cache cannot grant roster');
SELECT is((SELECT count(*) FROM public.search_website('Scoped Learner')),0::bigint,'stale cache cannot grant a search result');
SELECT is((SELECT count(*) FROM knowledge_chunks WHERE document_id=pg_temp.k(20)),0::bigint,'unrelated department cannot read course knowledge');
RESET ROLE;
UPDATE users SET department_id=pg_temp.k(3) WHERE id=pg_temp.k(12);
UPDATE programs SET department_id=pg_temp.k(4) WHERE id=pg_temp.k(5);
SELECT is((SELECT department_id FROM users WHERE id=pg_temp.k(12)),pg_temp.k(4),'program move synchronizes display cache');
SET LOCAL ROLE authenticated;
SELECT pg_temp.actor(10);
SELECT is((SELECT count(*) FROM users WHERE id=pg_temp.k(12)),0::bigint,'previous HOD loses direct profile');
SELECT is((SELECT count(*) FROM students WHERE id=pg_temp.k(12)),0::bigint,'previous HOD loses roster');
SELECT is((SELECT count(*) FROM public.search_website('Scoped Learner')),0::bigint,'previous HOD loses search result');
SELECT is((SELECT count(*) FROM knowledge_chunks WHERE document_id=pg_temp.k(20)),0::bigint,'previous HOD loses course knowledge');
SELECT pg_temp.actor(11);
SELECT is((SELECT count(*) FROM users WHERE id=pg_temp.k(12)),1::bigint,'destination HOD receives own direct profile');
SELECT is((SELECT count(*) FROM students WHERE id=pg_temp.k(12)),1::bigint,'destination HOD receives roster');
SELECT is((SELECT count(*) FROM public.search_website('Scoped Learner')),1::bigint,'destination HOD receives search result');
SELECT is((SELECT count(*) FROM knowledge_chunks WHERE document_id=pg_temp.k(20)),1::bigint,'destination HOD receives course knowledge');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
