-- A claim token is unique to one attempt. Lock the job first everywhere, then
-- its document if needed. Check real time *after* lock waits, even in a long
-- transaction. No lock spans a storage read or embedding call.
CREATE FUNCTION skillarc_private.lock_knowledge_attempt(
  p_job_id uuid, p_worker_id text, p_lock_document boolean
) RETURNS public.knowledge_ingestion_jobs
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  job public.knowledge_ingestion_jobs;
BEGIN
  SELECT * INTO job FROM public.knowledge_ingestion_jobs
    WHERE id=p_job_id AND status='running' AND locked_by=p_worker_id FOR UPDATE;
  IF job.id IS NULL THEN
    RAISE EXCEPTION 'knowledge ingestion job is not owned by worker';
  END IF;
  IF p_lock_document THEN
    PERFORM 1 FROM public.knowledge_documents WHERE id=job.document_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'knowledge document does not exist'; END IF;
  END IF;
  IF job.lease_expires_at IS NULL OR job.lease_expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'knowledge ingestion job is not owned by worker';
  END IF;
  RETURN job;
END
$$;

CREATE OR REPLACE FUNCTION public.renew_knowledge_ingestion_job(
  p_job_id uuid, p_worker_id text, p_lease_seconds integer DEFAULT 300
) RETURNS public.knowledge_ingestion_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  job public.knowledge_ingestion_jobs;
BEGIN
  PERFORM skillarc_private.lock_knowledge_attempt(p_job_id,p_worker_id,false);
  UPDATE public.knowledge_ingestion_jobs
    SET lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(coalesce(p_lease_seconds,300),30)),
        updated_at=clock_timestamp()
    WHERE id=p_job_id RETURNING * INTO job;
  RETURN job;
END
$$;

CREATE OR REPLACE FUNCTION public.complete_knowledge_ingestion_job(p_job_id uuid,p_worker_id text)
RETURNS public.knowledge_ingestion_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  job public.knowledge_ingestion_jobs;
BEGIN
  PERFORM skillarc_private.lock_knowledge_attempt(p_job_id,p_worker_id,false);
  UPDATE public.knowledge_ingestion_jobs
    SET status='completed', locked_by=NULL, locked_at=NULL, lease_expires_at=NULL,
        error_message=NULL, completed_at=clock_timestamp(), updated_at=clock_timestamp()
    WHERE id=p_job_id RETURNING * INTO job;
  RETURN job;
END
$$;

-- The empty result tells begin/write that the job has already been closed.
-- Preserve the source-target and newer-version guards of the audience migration.
CREATE FUNCTION skillarc_private.active_knowledge_document(p_job_id uuid,p_worker_id text)
RETURNS public.knowledge_documents LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  job public.knowledge_ingestion_jobs;
  doc public.knowledge_documents;
BEGIN
  job := skillarc_private.lock_knowledge_attempt(p_job_id,p_worker_id,true);
  SELECT * INTO STRICT doc FROM public.knowledge_documents WHERE id=job.document_id;
  IF doc.status='archived'
    OR NOT skillarc_private.knowledge_assignment_current(doc.source_type,doc.source_id,doc.subject_id,doc.section_id)
    OR EXISTS (SELECT FROM public.knowledge_documents newer
      WHERE newer.source_type=doc.source_type AND newer.source_id=doc.source_id
        AND newer.document_version>doc.document_version AND newer.status='ready') THEN
    UPDATE public.knowledge_documents SET status='archived',updated_at=clock_timestamp()
      WHERE id=doc.id AND status<>'archived';
    PERFORM public.complete_knowledge_ingestion_job(p_job_id,p_worker_id);
    RETURN NULL;
  END IF;
  RETURN doc;
END
$$;

CREATE FUNCTION public.begin_knowledge_ingestion_job(p_job_id uuid,p_worker_id text)
RETURNS SETOF public.knowledge_documents LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  doc public.knowledge_documents;
BEGIN
  doc := skillarc_private.active_knowledge_document(p_job_id,p_worker_id);
  IF doc.id IS NULL THEN RETURN; END IF;
  RETURN QUERY UPDATE public.knowledge_documents
    SET status='processing', failure_reason=NULL, updated_at=clock_timestamp()
    WHERE id=doc.id RETURNING *;
END
$$;

CREATE FUNCTION public.write_knowledge_ingestion_batch(
  p_job_id uuid, p_worker_id text, p_offset integer, p_chunks jsonb
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  doc public.knowledge_documents;
BEGIN
  doc := skillarc_private.active_knowledge_document(p_job_id,p_worker_id);
  IF doc.id IS NULL THEN RETURN false; END IF;
  IF doc.status<>'processing' OR p_offset IS NULL OR p_offset<0 OR p_chunks IS NULL
    OR jsonb_array_length(p_chunks) NOT BETWEEN 1 AND 100
    OR p_offset+jsonb_array_length(p_chunks)>2000 THEN
    RAISE EXCEPTION 'invalid knowledge ingestion batch';
  END IF;
  IF p_offset=0 THEN
    DELETE FROM public.knowledge_chunks WHERE document_id=doc.id AND document_version=doc.document_version;
  END IF;
  INSERT INTO public.knowledge_chunks(
    document_id,document_version,organization_id,institution_id,department_id,subject_id,section_id,
    owner_id,visibility,allowed_roles,chunk_index,content,embedding
  )
  SELECT doc.id,doc.document_version,doc.organization_id,doc.institution_id,doc.department_id,
    doc.subject_id,doc.section_id,doc.owner_id,doc.visibility,doc.allowed_roles,
    p_offset+ord-1,chunk->>'content',(chunk->>'embedding')::extensions.vector(384)
  FROM jsonb_array_elements(p_chunks) WITH ORDINALITY AS batch(chunk,ord);
  RETURN true;
END
$$;

-- Keep the established finalizer for existing service callers. Its ownership
-- and archive checks also cover the metadata-aware entry point below.
CREATE OR REPLACE FUNCTION public.finalize_knowledge_ingestion_job(p_job_id uuid,p_worker_id text)
RETURNS public.knowledge_ingestion_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  doc public.knowledge_documents;
  job public.knowledge_ingestion_jobs;
BEGIN
  doc := skillarc_private.active_knowledge_document(p_job_id,p_worker_id);
  IF doc.id IS NULL THEN
    SELECT * INTO STRICT job FROM public.knowledge_ingestion_jobs WHERE id=p_job_id;
    RETURN job;
  END IF;
  UPDATE public.knowledge_documents
    SET status='ready', failure_reason=NULL, updated_at=clock_timestamp() WHERE id=doc.id;
  UPDATE public.knowledge_documents SET status='archived',updated_at=clock_timestamp()
    WHERE source_type=doc.source_type AND source_id=doc.source_id AND source_id IS NOT NULL
      AND id<>doc.id AND document_version<=doc.document_version AND status='ready';
  RETURN public.complete_knowledge_ingestion_job(p_job_id,p_worker_id);
END
$$;

CREATE FUNCTION public.finish_knowledge_ingestion_job(p_job_id uuid,p_worker_id text,p_metadata jsonb)
RETURNS public.knowledge_ingestion_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  job public.knowledge_ingestion_jobs;
BEGIN
  -- A missing source or changed assignment hash is detected outside SQL.
  IF p_metadata IS NULL THEN
    job := skillarc_private.lock_knowledge_attempt(p_job_id,p_worker_id,true);
    UPDATE public.knowledge_documents SET status='archived',updated_at=clock_timestamp()
      WHERE id=job.document_id AND status<>'archived';
    RETURN public.complete_knowledge_ingestion_job(p_job_id,p_worker_id);
  END IF;

  -- Finalize takes both locks. They remain held until this RPC commits, so
  -- metadata failures roll back publication and completion together.
  job := public.finalize_knowledge_ingestion_job(p_job_id,p_worker_id);
  UPDATE public.knowledge_documents SET
    embedding_provider=p_metadata->>'embedding_provider',
    embedding_model=p_metadata->>'embedding_model',
    embedding_revision=p_metadata->>'embedding_revision',
    embedding_dimensions=(p_metadata->>'embedding_dimensions')::integer,
    embedding_profile=p_metadata->>'embedding_profile'
    WHERE id=job.document_id AND status='ready';
  RETURN job;
END
$$;

CREATE OR REPLACE FUNCTION public.fail_knowledge_ingestion_job(p_job_id uuid,p_worker_id text,p_error text)
RETURNS public.knowledge_ingestion_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  job public.knowledge_ingestion_jobs;
  doc public.knowledge_documents;
BEGIN
  doc := skillarc_private.active_knowledge_document(p_job_id,p_worker_id);
  IF doc.id IS NULL THEN
    SELECT * INTO STRICT job FROM public.knowledge_ingestion_jobs WHERE id=p_job_id;
    RETURN job;
  END IF;

  UPDATE public.knowledge_ingestion_jobs
    SET status=CASE WHEN attempts>=max_attempts THEN 'failed' ELSE 'queued' END,
        available_at=CASE WHEN attempts>=max_attempts THEN available_at
          ELSE clock_timestamp()+make_interval(secs=>least(3600,power(2,least(attempts,10))::integer)) END,
        locked_by=NULL, locked_at=NULL, lease_expires_at=NULL,
        error_message=left(coalesce(p_error,'Unknown ingestion failure'),2000), updated_at=clock_timestamp()
    WHERE id=p_job_id RETURNING * INTO job;
  UPDATE public.knowledge_documents
    SET status=CASE WHEN job.status='failed' THEN 'failed' ELSE 'pending' END,
        failure_reason=job.error_message, updated_at=clock_timestamp()
    WHERE id=doc.id AND status<>'ready';
  RETURN job;
END
$$;

-- The fourth argument excludes jobs already attempted in this invocation.
-- Keep the old three-argument API, including its default lease and batch cap.
CREATE FUNCTION public.claim_knowledge_ingestion_jobs(
  p_limit integer, p_worker_id text, p_lease_seconds integer, p_exclude uuid[]
) RETURNS SETOF public.knowledge_ingestion_jobs LANGUAGE plpgsql SET search_path='' AS $$
DECLARE
  claim_limit integer := least(greatest(coalesce(p_limit,1),1),50);
BEGIN
  -- An unrenewable last attempt cannot be reclaimed. Retire it on the next
  -- poll instead of leaving a permanently running job and processing document.
  WITH exhausted AS (
    SELECT id FROM public.knowledge_ingestion_jobs
    WHERE status='running' AND attempts>=max_attempts AND lease_expires_at<=clock_timestamp()
    ORDER BY lease_expires_at,id LIMIT claim_limit FOR UPDATE SKIP LOCKED
  ), expired AS (
    UPDATE public.knowledge_ingestion_jobs j
      SET status='failed',locked_by=NULL,locked_at=NULL,lease_expires_at=NULL,
          error_message='Knowledge ingestion lease expired on final attempt',updated_at=clock_timestamp()
      FROM exhausted WHERE j.id=exhausted.id RETURNING j.document_id,j.error_message
  )
  UPDATE public.knowledge_documents d
    SET status='failed', failure_reason=expired.error_message, updated_at=clock_timestamp()
    FROM expired WHERE d.id=expired.document_id AND d.status IN ('pending','processing');

  RETURN QUERY
  WITH candidates AS (
    SELECT id FROM public.knowledge_ingestion_jobs
    WHERE attempts<max_attempts AND id<>ALL(coalesce(p_exclude,'{}'::uuid[]))
      AND ((status='queued' AND available_at<=clock_timestamp())
        OR (status='running' AND lease_expires_at<=clock_timestamp()))
    ORDER BY available_at,created_at,id LIMIT claim_limit FOR UPDATE SKIP LOCKED
  )
  UPDATE public.knowledge_ingestion_jobs j
    SET status='running',attempts=j.attempts+1,locked_by=p_worker_id,locked_at=clock_timestamp(),
        lease_expires_at=clock_timestamp()+make_interval(secs=>greatest(coalesce(p_lease_seconds,300),30)),
        started_at=coalesce(j.started_at,clock_timestamp()),updated_at=clock_timestamp()
    FROM candidates WHERE j.id=candidates.id RETURNING j.*;
END
$$;

CREATE OR REPLACE FUNCTION public.claim_knowledge_ingestion_jobs(
  p_limit integer, p_worker_id text, p_lease_seconds integer DEFAULT 300
) RETURNS SETOF public.knowledge_ingestion_jobs LANGUAGE sql SET search_path='' AS $$
  SELECT * FROM public.claim_knowledge_ingestion_jobs(p_limit,p_worker_id,p_lease_seconds,'{}'::uuid[])
$$;

REVOKE ALL ON FUNCTION
  skillarc_private.lock_knowledge_attempt(uuid,text,boolean),
  skillarc_private.active_knowledge_document(uuid,text)
FROM PUBLIC,anon,authenticated,service_role;

REVOKE ALL ON FUNCTION
  public.claim_knowledge_ingestion_jobs(integer,text,integer),
  public.claim_knowledge_ingestion_jobs(integer,text,integer,uuid[]),
  public.begin_knowledge_ingestion_job(uuid,text),
  public.write_knowledge_ingestion_batch(uuid,text,integer,jsonb),
  public.renew_knowledge_ingestion_job(uuid,text,integer),
  public.finish_knowledge_ingestion_job(uuid,text,jsonb),
  public.finalize_knowledge_ingestion_job(uuid,text),
  public.complete_knowledge_ingestion_job(uuid,text),
  public.fail_knowledge_ingestion_job(uuid,text,text)
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION
  public.claim_knowledge_ingestion_jobs(integer,text,integer),
  public.claim_knowledge_ingestion_jobs(integer,text,integer,uuid[]),
  public.begin_knowledge_ingestion_job(uuid,text),
  public.write_knowledge_ingestion_batch(uuid,text,integer,jsonb),
  public.renew_knowledge_ingestion_job(uuid,text,integer),
  public.finish_knowledge_ingestion_job(uuid,text,jsonb),
  public.finalize_knowledge_ingestion_job(uuid,text),
  public.complete_knowledge_ingestion_job(uuid,text),
  public.fail_knowledge_ingestion_job(uuid,text,text)
TO service_role;
