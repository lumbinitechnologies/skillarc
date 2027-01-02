-- The service role supplies the actor; validate its live profile in the search
-- function. Check one real course/section relationship before vector ranking.
CREATE FUNCTION skillarc_private.knowledge_course_audience(p_actor uuid, p_subject uuid, p_section uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.users actor
    JOIN public.institutions i ON i.id=actor.institution_id AND i.organization_id=actor.organization_id
    JOIN public.subjects sub ON sub.institution_id=i.id AND (p_subject IS NULL OR sub.id=p_subject)
    JOIN public.sections sec ON sec.institution_id=i.id AND (p_section IS NULL OR sec.id=p_section)
      AND (sub.program_id IS NULL OR sub.program_id=sec.program_id) AND sub.semester=sec.semester
    JOIN public.programs prog ON prog.id=sec.program_id AND prog.institution_id=i.id
    WHERE actor.id=p_actor AND actor.is_active AND (
      (actor.role='STUDENT' AND skillarc_private.course_member(actor.id,sub.id,ARRAY[sec.id]))
      OR (actor.role='PARENT' AND EXISTS (
        SELECT FROM public.parent_student_relations rel JOIN public.students st ON st.id=rel.student_id
        WHERE rel.parent_id=actor.id AND st.institution_id=i.id
          AND skillarc_private.course_member(st.id,sub.id,ARRAY[sec.id])))
      OR (actor.role IN ('FACULTY','HOD','PROGRAM_HEAD')
          AND skillarc_private.teaches_class(actor.id,sub.id,sec.id)
          AND (actor.role<>'HOD' OR prog.department_id=actor.department_id))
      OR (actor.role='HOD' AND prog.department_id=actor.department_id
          AND sub.program_id=prog.id)
      OR (actor.role='PROGRAM_HEAD' AND sub.program_id=prog.id AND EXISTS (
        SELECT FROM public.program_head_assignments a
        WHERE a.head_id=actor.id AND a.program_id=prog.id AND a.institution_id=i.id))
    )
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.knowledge_course_audience(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.knowledge_view_scope(
  a public.users, p_organization uuid, p_institution uuid, p_owner uuid,
  p_department uuid, p_subject uuid, p_section uuid, p_visibility text, p_roles text[]
) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT a.is_active AND a.organization_id=p_organization
    AND (p_institution IS NULL OR a.institution_id=p_institution)
    AND (cardinality(coalesce(p_roles,'{}'))=0 OR a.role=ANY(p_roles))
    AND ((p_visibility='private' AND a.id=p_owner)
      OR (p_visibility<>'private' AND (a.role IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN') OR a.id=p_owner
      OR p_visibility='organization'
      OR (p_visibility='institution' AND a.institution_id=p_institution)
      OR (p_visibility='department' AND a.department_id=p_department))))
    AND (a.role IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN')
      OR (p_subject IS NULL AND p_section IS NULL
        AND (p_department IS NULL OR p_department=a.department_id OR p_owner=a.id))
      OR ((p_subject IS NOT NULL OR p_section IS NOT NULL)
        AND skillarc_private.knowledge_course_audience(a.id,p_subject,p_section)));
$$;
REVOKE ALL ON FUNCTION skillarc_private.knowledge_view_scope(public.users,uuid,uuid,uuid,uuid,uuid,uuid,text,text[]) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.current_knowledge_scope(
  p_organization uuid, p_institution uuid, p_owner uuid, p_department uuid,
  p_subject uuid, p_section uuid, p_visibility text, p_roles text[]
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (SELECT FROM public.users a WHERE a.id=auth.uid()
    AND skillarc_private.knowledge_view_scope(a,p_organization,p_institution,p_owner,
      p_department,p_subject,p_section,p_visibility,p_roles))
$$;
REVOKE ALL ON FUNCTION skillarc_private.current_knowledge_scope(uuid,uuid,uuid,uuid,uuid,uuid,text,text[]) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.current_knowledge_scope(uuid,uuid,uuid,uuid,uuid,uuid,text,text[]) TO authenticated;

CREATE FUNCTION skillarc_private.knowledge_assignment_current(
  p_source_type text,p_source_id text,p_subject uuid,p_section uuid
) RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT p_source_type IS DISTINCT FROM 'assignment' OR EXISTS (
    SELECT FROM public.assignments a
    WHERE a.id=CASE WHEN split_part(p_source_id,':',1) ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      THEN split_part(p_source_id,':',1)::uuid END
      AND p_source_id=a.id::text||':'||coalesce(p_section::text,'subject')
      AND a.subject_id=p_subject AND lower(a.type) IN ('material','syllabus')
      AND (p_section=ANY(a.section_ids) OR (p_section IS NULL AND coalesce(cardinality(a.section_ids),0)=0))
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.knowledge_assignment_current(text,text,uuid,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION skillarc_private.current_knowledge_document(p_document uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT FROM public.knowledge_documents d JOIN public.users a ON a.id=auth.uid()
    WHERE d.id=p_document AND (d.status='ready' OR d.owner_id=a.id)
      AND skillarc_private.knowledge_view_scope(a,d.organization_id,d.institution_id,d.owner_id,d.department_id,
        d.subject_id,d.section_id,d.visibility,d.allowed_roles)
      AND skillarc_private.knowledge_assignment_current(d.source_type,d.source_id,d.subject_id,d.section_id)
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.current_knowledge_document(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.current_knowledge_document(uuid) TO authenticated;

DROP POLICY knowledge_documents_scoped_select ON public.knowledge_documents;
CREATE POLICY knowledge_documents_scoped_select ON public.knowledge_documents FOR SELECT TO authenticated
  USING (skillarc_private.current_knowledge_document(id));
DROP POLICY knowledge_chunks_scoped_select ON public.knowledge_chunks;
CREATE POLICY knowledge_chunks_scoped_select ON public.knowledge_chunks FOR SELECT TO authenticated USING (
  skillarc_private.current_knowledge_scope(organization_id,institution_id,owner_id,department_id,
    subject_id,section_id,visibility,allowed_roles)
  AND EXISTS(SELECT FROM public.knowledge_documents d WHERE d.id=knowledge_chunks.document_id
    AND d.document_version=knowledge_chunks.document_version AND d.status='ready')
);
DROP POLICY knowledge_jobs_owner_select ON public.knowledge_ingestion_jobs;
CREATE POLICY knowledge_jobs_owner_select ON public.knowledge_ingestion_jobs FOR SELECT TO authenticated USING (
  requested_by=(SELECT auth.uid()) AND skillarc_private.current_knowledge_document(document_id)
);

REVOKE SELECT ON public.knowledge_documents,public.knowledge_chunks FROM authenticated;
GRANT SELECT (id,document_version,title,original_filename,status,created_at,updated_at,
  organization_id,institution_id,department_id,subject_id,section_id,owner_id,visibility,allowed_roles)
  ON public.knowledge_documents TO authenticated;
GRANT SELECT (id,document_id,document_version,chunk_index,content) ON public.knowledge_chunks TO authenticated;

-- Private notes need no teaching scope. Publishing to an audience needs
-- current course or department authority; campus-wide policy is administrative.
CREATE FUNCTION public.can_publish_knowledge_document(
  p_organization uuid,p_institution uuid,p_department uuid,p_subject uuid,p_section uuid,p_visibility text
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT FROM public.users a
    JOIN public.institutions i ON i.id=a.institution_id AND i.organization_id=a.organization_id
    WHERE a.id=auth.uid() AND a.is_active AND a.organization_id=p_organization AND a.institution_id=p_institution
      AND a.role IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN','HOD','PROGRAM_HEAD','FACULTY')
      AND p_visibility IN ('private','department','institution','organization')
      AND (p_department IS NULL OR EXISTS (SELECT FROM public.departments d
        WHERE d.id=p_department AND d.institution_id=i.id))
      AND (p_subject IS NULL AND p_section IS NULL OR EXISTS (
        SELECT FROM public.subjects sub JOIN public.sections sec ON sec.institution_id=sub.institution_id
          AND sub.semester=sec.semester AND (sub.program_id IS NULL OR sub.program_id=sec.program_id)
        JOIN public.programs prog ON prog.id=sec.program_id AND prog.institution_id=i.id
        WHERE sub.institution_id=i.id AND (p_subject IS NULL OR sub.id=p_subject)
          AND (p_section IS NULL OR sec.id=p_section) AND (p_department IS NULL OR prog.department_id=p_department)
      ))
      AND (p_visibility<>'department' OR p_department IS NOT NULL)
      AND (p_visibility<>'organization' OR a.role IN ('SUPER_ADMIN','ORG_ADMIN'))
      AND (a.role IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN') OR (
        (p_department IS NULL OR p_department=a.department_id)
        AND CASE
          WHEN p_subject IS NOT NULL OR p_section IS NOT NULL
            THEN p_subject IS NOT NULL AND p_section IS NOT NULL
              AND skillarc_private.teaches_class(a.id,p_subject,p_section)
              AND skillarc_private.knowledge_course_audience(a.id,p_subject,p_section)
          ELSE p_visibility='private' OR (p_visibility='department' AND a.role='HOD' AND p_department=a.department_id)
        END
      ))
  )
$$;
REVOKE ALL ON FUNCTION public.can_publish_knowledge_document(uuid,uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_publish_knowledge_document(uuid,uuid,uuid,uuid,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION "public"."match_knowledge_chunks"("query_embedding" "extensions"."vector", "match_threshold" double precision, "match_count" integer, "p_user_id" "uuid", "p_organization_id" "uuid", "p_institution_id" "uuid", "p_department_id" "uuid", "p_role" "text", "p_subject_ids" "uuid"[] DEFAULT '{}'::"uuid"[], "p_section_ids" "uuid"[] DEFAULT '{}'::"uuid"[], "p_embedding_profile" "text" DEFAULT 'huggingface-local:Xenova/all-MiniLM-L6-v2:751bff3:384:v2'::"text") RETURNS TABLE("id" "uuid", "document_id" "uuid", "chunk_index" integer, "content" "text", "owner_id" "uuid", "institution_id" "uuid", "department_id" "uuid", "subject_id" "uuid", "section_id" "uuid", "visibility" "text", "allowed_roles" "text"[], "title" "text", "original_filename" "text", "document_status" "text", "similarity" double precision)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT
    chunk.id,
    chunk.document_id,
    chunk.chunk_index,
    chunk.content,
    chunk.owner_id,
    chunk.institution_id,
    chunk.department_id,
    chunk.subject_id,
    chunk.section_id,
    chunk.visibility,
    chunk.allowed_roles,
    document.title,
    document.original_filename,
    document.status,
    1 - (chunk.embedding OPERATOR(extensions.<=>) query_embedding) AS similarity
  FROM public.knowledge_chunks AS chunk
  JOIN public.knowledge_documents AS document
    ON document.id = chunk.document_id
   AND document.document_version = chunk.document_version
  JOIN public.users AS actor ON actor.id = p_user_id AND actor.is_active
    AND actor.role = p_role AND actor.organization_id = p_organization_id
    AND actor.institution_id = p_institution_id
    AND actor.department_id IS NOT DISTINCT FROM p_department_id
  WHERE chunk.embedding IS NOT NULL
    AND document.status = 'ready'
    AND skillarc_private.knowledge_assignment_current(document.source_type,document.source_id,document.subject_id,document.section_id)
    AND document.embedding_profile = p_embedding_profile
    AND 1 - (chunk.embedding OPERATOR(extensions.<=>) query_embedding) >= COALESCE(match_threshold, 0.25)
    AND skillarc_private.knowledge_view_scope(actor,document.organization_id,document.institution_id,
      document.owner_id,document.department_id,document.subject_id,document.section_id,document.visibility,document.allowed_roles)
    AND skillarc_private.knowledge_view_scope(actor,chunk.organization_id,chunk.institution_id,
      chunk.owner_id,chunk.department_id,chunk.subject_id,chunk.section_id,chunk.visibility,chunk.allowed_roles)
  ORDER BY chunk.embedding OPERATOR(extensions.<=>) query_embedding ASC
  LIMIT LEAST(GREATEST(COALESCE(match_count, 1), 1), 20);
$$;

-- The legacy overload cannot express current pairs and must not be callable.
REVOKE ALL ON FUNCTION public.match_knowledge_chunks(extensions.vector, double precision, integer, uuid, uuid, uuid, uuid, text, uuid[], uuid[]) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.match_knowledge_chunks(extensions.vector, double precision, integer, uuid, uuid, uuid, uuid, text, uuid[], uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_knowledge_chunks(extensions.vector, double precision, integer, uuid, uuid, uuid, uuid, text, uuid[], uuid[], text) TO service_role;

CREATE OR REPLACE FUNCTION "public"."finalize_knowledge_ingestion_job"("p_job_id" "uuid", "p_worker_id" "text") RETURNS "public"."knowledge_ingestion_jobs"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  job_row public.knowledge_ingestion_jobs;
  document_row public.knowledge_documents;
BEGIN
  SELECT * INTO job_row
  FROM public.knowledge_ingestion_jobs
  WHERE id = p_job_id
    AND status = 'running'
    AND locked_by = p_worker_id
    AND lease_expires_at > now()
  FOR UPDATE;

  IF job_row.id IS NULL THEN
    RAISE EXCEPTION 'knowledge ingestion job is not owned by worker';
  END IF;

  SELECT * INTO document_row
  FROM public.knowledge_documents
  WHERE id = job_row.document_id
  FOR UPDATE;

  IF document_row.id IS NULL THEN
    RAISE EXCEPTION 'knowledge document does not exist';
  END IF;

  IF document_row.status='archived'
    OR NOT skillarc_private.knowledge_assignment_current(document_row.source_type,document_row.source_id,
      document_row.subject_id,document_row.section_id)
    OR EXISTS (SELECT FROM public.knowledge_documents newer
      WHERE newer.source_type=document_row.source_type AND newer.source_id=document_row.source_id
        AND newer.document_version>document_row.document_version AND newer.status='ready') THEN
    UPDATE public.knowledge_documents SET status='archived',updated_at=now() WHERE id=document_row.id;
    RETURN public.complete_knowledge_ingestion_job(p_job_id,p_worker_id);
  END IF;

  UPDATE public.knowledge_documents
  SET status = 'ready',
      failure_reason = NULL,
      updated_at = now()
  WHERE id = document_row.id;

  UPDATE public.knowledge_documents
  SET status = 'archived',
      updated_at = now()
  WHERE source_type = document_row.source_type
    AND source_id = document_row.source_id
    AND source_id IS NOT NULL
    AND id <> document_row.id
    AND document_version <= document_row.document_version
    AND status = 'ready';

  RETURN public.complete_knowledge_ingestion_job(p_job_id, p_worker_id);
END
$$;

REVOKE ALL ON FUNCTION public.finalize_knowledge_ingestion_job(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_knowledge_ingestion_job(uuid,text) TO service_role;
