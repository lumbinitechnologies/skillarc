CREATE OR REPLACE FUNCTION public.finalize_knowledge_ingestion_job(p_job_id uuid,p_worker_id text)
RETURNS public.knowledge_ingestion_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  assignment_source_id text;
  doc public.knowledge_documents;
  job public.knowledge_ingestion_jobs;
BEGIN
  -- Read the exact assignment target without taking row locks. Separate jobs
  -- for this source must serialize before checking current identity and version.
  SELECT d.source_id INTO assignment_source_id
    FROM public.knowledge_ingestion_jobs j JOIN public.knowledge_documents d ON d.id=j.document_id
    WHERE j.id=p_job_id AND j.status='running' AND j.locked_by=p_worker_id
      AND d.source_type='assignment' AND d.source_id IS NOT NULL;
  IF assignment_source_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('skillarc:knowledge:assignment:'||assignment_source_id,0));
  END IF;

  -- This locks the job and its document, checks the live lease, then reads
  -- the current assignment target and ready versions after the source wait.
  doc := skillarc_private.active_knowledge_document(p_job_id,p_worker_id);
  IF doc.id IS NULL THEN
    SELECT * INTO STRICT job FROM public.knowledge_ingestion_jobs WHERE id=p_job_id;
    RETURN job;
  END IF;
  IF (CASE WHEN doc.source_type='assignment' THEN doc.source_id END) IS DISTINCT FROM assignment_source_id THEN
    RAISE EXCEPTION 'knowledge assignment source changed during publication';
  END IF;

  UPDATE public.knowledge_documents SET status='archived',updated_at=clock_timestamp()
    WHERE source_type=doc.source_type AND source_id=doc.source_id AND source_id IS NOT NULL
      AND id<>doc.id AND document_version<=doc.document_version AND status='ready';
  UPDATE public.knowledge_documents
    SET status='ready',failure_reason=NULL,updated_at=clock_timestamp() WHERE id=doc.id;
  RETURN public.complete_knowledge_ingestion_job(p_job_id,p_worker_id);
END
$$;

DO $$
BEGIN
  -- Keep the repair and invariant atomic with respect to document writers.
  LOCK TABLE public.knowledge_documents IN EXCLUSIVE MODE;

  -- Repair duplicates left by concurrent publication. Keep the newest ready
  -- version, archived document/chunk history, and all job state.
  UPDATE public.knowledge_documents older SET status='archived',updated_at=clock_timestamp()
    WHERE older.source_type='assignment' AND older.source_id IS NOT NULL AND older.status='ready'
      AND EXISTS (SELECT FROM public.knowledge_documents newer
        WHERE newer.source_type='assignment' AND newer.source_id=older.source_id
          AND newer.document_version>older.document_version AND newer.status='ready');

  CREATE UNIQUE INDEX knowledge_documents_assignment_ready_uidx ON public.knowledge_documents (source_id)
    WHERE source_type='assignment' AND source_id IS NOT NULL AND status='ready';
END
$$;
