BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET search_path=public,extensions;
SELECT no_plan();
CREATE FUNCTION pg_temp.lease_id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('96541000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
CREATE FUNCTION pg_temp.batch(label text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object(
    'content',label,'embedding',array_fill(0.25::float,ARRAY[384]),'visibility','organization'))
$$;
CREATE FUNCTION pg_temp.metadata(label text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('embedding_provider','synthetic','embedding_model','fixture',
    'embedding_revision','1','embedding_dimensions',384,'embedding_profile',label)
$$;

SELECT ok(bool_and(NOT has_function_privilege(r.name,f.signature,'EXECUTE')),
  'clients cannot call any worker mutation')
FROM (VALUES ('anon'),('authenticated')) r(name)
CROSS JOIN (VALUES
  ('public.claim_knowledge_ingestion_jobs(integer,text,integer,uuid[])'),
  ('public.claim_knowledge_ingestion_jobs(integer,text,integer)'),
  ('public.begin_knowledge_ingestion_job(uuid,text)'),
  ('public.write_knowledge_ingestion_batch(uuid,text,integer,jsonb)'),
  ('public.finish_knowledge_ingestion_job(uuid,text,jsonb)'),
  ('public.renew_knowledge_ingestion_job(uuid,text,integer)'),
  ('public.complete_knowledge_ingestion_job(uuid,text)'),
  ('public.finalize_knowledge_ingestion_job(uuid,text)'),
  ('public.fail_knowledge_ingestion_job(uuid,text,text)')
) f(signature);

INSERT INTO knowledge_documents(id,title,original_filename,visibility)
 SELECT pg_temp.lease_id(n),'Lease fixture','fixture.txt','private' FROM generate_series(1,6) n;
INSERT INTO knowledge_ingestion_jobs(id,document_id,available_at)
 VALUES(pg_temp.lease_id(11),pg_temp.lease_id(1),'-infinity');

SET LOCAL ROLE service_role;
SELECT is((SELECT id FROM claim_knowledge_ingestion_jobs(1,'A')),pg_temp.lease_id(11),'legacy claim still works');
SELECT is((SELECT status FROM begin_knowledge_ingestion_job(pg_temp.lease_id(11),'A')),'processing','A starts');
SELECT ok(write_knowledge_ingestion_batch(pg_temp.lease_id(11),'A',0,pg_temp.batch('partial A')),'A writes first batch');
-- Within this same transaction now() remains fixed. Simulate a lease expiring
-- after transaction start, without sleeps, and try to resurrect it.
UPDATE knowledge_ingestion_jobs SET lease_expires_at=clock_timestamp() WHERE id=pg_temp.lease_id(11);
SELECT throws_ok($$SELECT renew_knowledge_ingestion_job(pg_temp.lease_id(11),'A')$$,
  'P0001','knowledge ingestion job is not owned by worker','expired A cannot renew');
SELECT throws_ok($$SELECT fail_knowledge_ingestion_job(pg_temp.lease_id(11),'A','expired')$$,
  'P0001','knowledge ingestion job is not owned by worker','expired A cannot requeue');
SELECT throws_ok($$SELECT complete_knowledge_ingestion_job(pg_temp.lease_id(11),'A')$$,
  'P0001','knowledge ingestion job is not owned by worker','expired A cannot complete');
SELECT throws_ok($$SELECT write_knowledge_ingestion_batch(pg_temp.lease_id(11),'A',1,pg_temp.batch('late'))$$,
  'P0001','knowledge ingestion job is not owned by worker','expired A cannot append');
SELECT is((SELECT attempts FROM claim_knowledge_ingestion_jobs(1,'B',240,'{}')),2,'B reclaims expired job');
SELECT is((SELECT status FROM begin_knowledge_ingestion_job(pg_temp.lease_id(11),'B')),'processing','B starts');
SELECT ok(write_knowledge_ingestion_batch(pg_temp.lease_id(11),'B',0,pg_temp.batch('B0')),'B replaces incomplete A');
SELECT throws_ok($$SELECT write_knowledge_ingestion_batch(pg_temp.lease_id(11),'A',0,pg_temp.batch('stale'))$$,
  'P0001','knowledge ingestion job is not owned by worker','stale A cannot replace B in progress');
SELECT ok(write_knowledge_ingestion_batch(pg_temp.lease_id(11),'B',1,pg_temp.batch('B1')),'B appends');
SELECT throws_ok($$SELECT finish_knowledge_ingestion_job(pg_temp.lease_id(11),'B','{"embedding_dimensions":1}')$$,
  '23514',NULL,'invalid metadata rolls back publication');
SELECT is((SELECT j.status||'/'||d.status FROM knowledge_ingestion_jobs j JOIN knowledge_documents d ON d.id=j.document_id
  WHERE j.id=pg_temp.lease_id(11)),'running/processing','metadata error leaves job and document unfinished');
SELECT is((finish_knowledge_ingestion_job(pg_temp.lease_id(11),'B',pg_temp.metadata('B'))).status,'completed','B publishes');

SELECT throws_ok($$SELECT * FROM begin_knowledge_ingestion_job(pg_temp.lease_id(11),'A')$$,
  'P0001','knowledge ingestion job is not owned by worker','delayed A cannot reset ready to processing');
SELECT throws_ok($$SELECT write_knowledge_ingestion_batch(pg_temp.lease_id(11),'A',0,pg_temp.batch('late'))$$,
  'P0001','knowledge ingestion job is not owned by worker','delayed A cannot replace published chunks');
SELECT throws_ok($$SELECT finish_knowledge_ingestion_job(pg_temp.lease_id(11),'A',pg_temp.metadata('A'))$$,
  'P0001','knowledge ingestion job is not owned by worker','delayed A cannot publish metadata');
SELECT throws_ok($$SELECT finish_knowledge_ingestion_job(pg_temp.lease_id(11),'A',NULL)$$,
  'P0001','knowledge ingestion job is not owned by worker','delayed A cannot archive');
SELECT throws_ok($$SELECT fail_knowledge_ingestion_job(pg_temp.lease_id(11),'A','stale')$$,
  'P0001','knowledge ingestion job is not owned by worker','delayed A cannot fail B');
SELECT is((SELECT j.status||'/'||d.status||'/'||d.embedding_profile FROM knowledge_ingestion_jobs j
  JOIN knowledge_documents d ON d.id=j.document_id WHERE j.id=pg_temp.lease_id(11)),
  'completed/ready/B','published status and profile survive delayed A');
SELECT is((SELECT array_agg(content||'/'||visibility ORDER BY chunk_index) FROM knowledge_chunks
  WHERE document_id=pg_temp.lease_id(1)),ARRAY['B0/private','B1/private'],'only B chunks with database scope survive');

INSERT INTO knowledge_ingestion_jobs(id,document_id,available_at,max_attempts)
 VALUES(pg_temp.lease_id(12),pg_temp.lease_id(2),'-infinity',2);
SELECT is((SELECT id FROM claim_knowledge_ingestion_jobs(1,'C',240,'{}')),pg_temp.lease_id(12),'claim next job');
SELECT is((SELECT status FROM begin_knowledge_ingestion_job(pg_temp.lease_id(12),'C')),'processing','C starts');
SELECT is((fail_knowledge_ingestion_job(pg_temp.lease_id(12),'C','temporary')).status,'queued','retryable job queued');
SELECT is((SELECT status||'/'||failure_reason FROM knowledge_documents WHERE id=pg_temp.lease_id(2)),
  'pending/temporary','retryable document pending');
UPDATE knowledge_ingestion_jobs SET available_at='-infinity' WHERE id=pg_temp.lease_id(12);
INSERT INTO knowledge_ingestion_jobs(id,document_id,available_at)
 VALUES(pg_temp.lease_id(13),pg_temp.lease_id(3),'-infinity');
SELECT is((SELECT id FROM claim_knowledge_ingestion_jobs(1,'D',240,ARRAY[pg_temp.lease_id(12)])),
  pg_temp.lease_id(13),'same invocation skips a due retry');
SELECT is((SELECT attempts FROM claim_knowledge_ingestion_jobs(1,'E',240,'{}')),2,'next invocation retries');
SELECT is((SELECT failure_reason FROM begin_knowledge_ingestion_job(pg_temp.lease_id(12),'E')),NULL::text,'retry clears prior failure');
SELECT is((fail_knowledge_ingestion_job(pg_temp.lease_id(12),'E','permanent')).status,'failed','final attempt fails');
SELECT is((SELECT status||'/'||failure_reason FROM knowledge_documents WHERE id=pg_temp.lease_id(2)),
  'failed/permanent','terminal failure and document agree');
SELECT is((SELECT status FROM begin_knowledge_ingestion_job(pg_temp.lease_id(13),'D')),'processing','D starts');
UPDATE knowledge_documents SET status='archived' WHERE id=pg_temp.lease_id(3);
SELECT is(write_knowledge_ingestion_batch(pg_temp.lease_id(13),'D',0,pg_temp.batch('ignored')),false,
  'archived during extraction closes without writing');
SELECT is((SELECT count(*) FROM knowledge_chunks WHERE document_id=pg_temp.lease_id(3)),0::bigint,'no archived chunks inserted');

INSERT INTO knowledge_ingestion_jobs(id,document_id,status,attempts,max_attempts,locked_by,lease_expires_at)
 SELECT pg_temp.lease_id(n+10),pg_temp.lease_id(n),'running',1,1,'F',clock_timestamp()+interval '1 minute'
 FROM generate_series(4,6) n;
UPDATE knowledge_documents SET status='archived' WHERE id IN (pg_temp.lease_id(4),pg_temp.lease_id(5));
SELECT is((finish_knowledge_ingestion_job(pg_temp.lease_id(14),'F',pg_temp.metadata('F'))).status,'completed',
  'archived before publication closes job');
SELECT is((fail_knowledge_ingestion_job(pg_temp.lease_id(15),'F','fault')).status,'completed',
  'failure after archive closes job without retry');
SELECT is((SELECT count(*) FROM knowledge_documents WHERE id IN (pg_temp.lease_id(3),pg_temp.lease_id(4),pg_temp.lease_id(5))
  AND status='archived' AND embedding_profile IS NULL AND failure_reason IS NULL),3::bigint,'archive and metadata preserved');
SELECT is((SELECT status FROM begin_knowledge_ingestion_job(pg_temp.lease_id(16),'F')),'processing','last attempt starts');
UPDATE knowledge_ingestion_jobs SET lease_expires_at='-infinity' WHERE id=pg_temp.lease_id(16);
DO $$ BEGIN PERFORM * FROM public.claim_knowledge_ingestion_jobs(1,'G',240,'{}'); END $$;
SELECT is((SELECT j.status||'/'||d.status FROM knowledge_ingestion_jobs j JOIN knowledge_documents d ON d.id=j.document_id
  WHERE j.id=pg_temp.lease_id(16)),'failed/failed','next poll retires expired final attempt');
RESET ROLE;
SELECT * FROM finish();
ROLLBACK;
