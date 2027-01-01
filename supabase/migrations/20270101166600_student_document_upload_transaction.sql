-- Record a private upload and archive its predecessor in one transaction.
CREATE FUNCTION public.record_student_document_upload(
  p_id uuid, p_student uuid, p_institution uuid, p_actor uuid,
  p_application uuid, p_application_document uuid, p_category text, p_title text,
  p_path text, p_filename text, p_mime text, p_size bigint, p_checksum text
)
RETURNS SETOF public.student_documents
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  actor_role text;
  actor_institution uuid;
  actor_organization uuid;
  student_institution uuid;
  document public.student_documents%ROWTYPE;
  previous_id uuid;
  next_version int;
  committed_at timestamptz := now();
BEGIN
  SELECT role, institution_id, organization_id
    INTO actor_role, actor_institution, actor_organization
    FROM public.users WHERE id = p_actor AND is_active IS TRUE FOR SHARE;
  IF NOT FOUND OR actor_role IS NULL OR actor_role NOT IN ('SUPER_ADMIN', 'ORG_ADMIN', 'INSTITUTION_ADMIN') THEN
    RAISE insufficient_privilege;
  END IF;

  -- Serialize replacements and keep the student's campus fixed through commit.
  SELECT institution_id INTO student_institution
    FROM public.students WHERE id = p_student FOR NO KEY UPDATE;
  IF NOT FOUND OR student_institution IS DISTINCT FROM p_institution THEN
    RAISE insufficient_privilege;
  END IF;
  IF actor_role = 'INSTITUTION_ADMIN' AND actor_institution IS DISTINCT FROM p_institution THEN
    RAISE insufficient_privilege;
  END IF;
  IF actor_role = 'ORG_ADMIN' THEN
    PERFORM 1 FROM public.institutions
      WHERE id = student_institution AND organization_id = actor_organization FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  END IF;

  IF NOT coalesce(starts_with(p_path, p_institution::text || '/' || p_student::text || '/'
      || lower(p_category) || '/' || p_id::text || '-'), false) THEN
    RAISE EXCEPTION 'Invalid student document path' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO document FROM public.student_documents WHERE id = p_id;
  IF FOUND THEN
    IF document.student_id IS DISTINCT FROM p_student
      OR document.institution_id IS DISTINCT FROM p_institution
      OR document.uploaded_by IS DISTINCT FROM p_actor
      OR document.storage_bucket <> 'student-documents'
      OR document.storage_path IS DISTINCT FROM p_path
      OR document.checksum_sha256 IS DISTINCT FROM p_checksum THEN
      RAISE EXCEPTION 'Student document ID conflict' USING ERRCODE = '23505';
    END IF;
    RETURN NEXT document;
    RETURN;
  END IF;

  -- The existing uniqueness rule spans a student's history, including any prior campus.
  SELECT coalesce(max(version), 0) + 1 INTO next_version FROM public.student_documents
    WHERE student_id = p_student AND category = p_category AND title = p_title;
  SELECT id INTO previous_id FROM public.student_documents
    WHERE student_id = p_student AND institution_id = p_institution
      AND category = p_category AND title = p_title AND status IN ('PENDING', 'APPROVED')
    ORDER BY version DESC LIMIT 1 FOR UPDATE;

  INSERT INTO public.student_documents (
    id, student_id, institution_id, application_id, application_document_id, category, title,
    storage_bucket, storage_path, original_filename, mime_type, size_bytes, checksum_sha256, version, uploaded_by
  ) VALUES (
    p_id, p_student, p_institution, p_application, p_application_document, p_category, p_title,
    'student-documents', p_path, p_filename, p_mime, p_size, p_checksum, next_version, p_actor
  ) RETURNING * INTO document;

  IF previous_id IS NOT NULL THEN
    UPDATE public.student_documents SET status = 'ARCHIVED', superseded_at = committed_at,
      superseded_by = p_id, archived_at = committed_at, updated_at = committed_at WHERE id = previous_id;
  END IF;

  INSERT INTO public.audit_logs (user_id, action, entity_type, entity_id, metadata)
    VALUES (p_actor, 'STUDENT_DOCUMENT_UPLOADED', 'STUDENT', p_student,
      jsonb_build_object('document_id', p_id, 'category', p_category, 'version', next_version,
        'filename', p_filename, 'size_bytes', p_size));
  RETURN NEXT document;
END;
$$;

REVOKE ALL ON FUNCTION public.record_student_document_upload(
  uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, text, bigint, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_student_document_upload(
  uuid, uuid, uuid, uuid, uuid, uuid, text, text, text, text, text, bigint, text
) TO service_role;
