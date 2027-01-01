-- Private, bounded capabilities for the anonymous application flow. The
-- object paths are already the final admission-document paths; no copy or
-- overwrite is involved. Only the service role may operate these records.
CREATE TABLE public.applicant_upload_slots (
  id uuid PRIMARY KEY,
  institution_id uuid NOT NULL,
  secret_hash text NOT NULL,
  files jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('signing','ready','cancelled','cleaning','cleaned','committed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  ready_expires_at timestamptz,
  grant_expires_at timestamptz,
  last_cleanup_at timestamptz,
  cleanup_claimed_at timestamptz,
  result jsonb
);
ALTER TABLE public.applicant_upload_slots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.applicant_upload_slots FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.applicant_upload_slots TO service_role;

CREATE FUNCTION public.create_applicant_upload_slot(p_id uuid, p_campus uuid, p_hash text, p_files jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  -- Serialize capacity checks, so concurrent anonymous requests cannot exceed
  -- the finite allocation. Expired entries are released only after cleanup.
  PERFORM pg_advisory_xact_lock(64310006);
  IF (SELECT count(*) FROM public.applicant_upload_slots WHERE state NOT IN ('committed','cleaned')) >= 100 THEN
    RETURN false;
  END IF;
  IF (SELECT count(*) FROM public.applicant_upload_slots WHERE institution_id=p_campus AND state NOT IN ('committed','cleaned')) >= 25
     OR (SELECT count(*) FROM public.applicant_upload_slots WHERE institution_id=p_campus AND created_at > now() - interval '10 minutes') >= 60 THEN
    RETURN false;
  END IF;
  INSERT INTO public.applicant_upload_slots(id,institution_id,secret_hash,files,state)
    VALUES(p_id,p_campus,p_hash,p_files,'signing');
  RETURN true;
END $$;

CREATE FUNCTION public.finish_applicant_upload_slot(p_id uuid, p_hash text, p_application jsonb, p_files jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE slot public.applicant_upload_slots%ROWTYPE; saved jsonb;
BEGIN
  SELECT * INTO slot FROM public.applicant_upload_slots WHERE id=p_id AND secret_hash=p_hash FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Slot unavailable' USING ERRCODE='23514'; END IF;
  IF slot.state='committed' THEN RETURN slot.result; END IF;
  IF slot.state<>'ready' OR slot.ready_expires_at IS NULL OR slot.ready_expires_at <= now()
    OR p_application->>'id' <> slot.id::text OR p_application->>'institution_id' <> slot.institution_id::text
    OR jsonb_array_length(p_files) <> jsonb_array_length(slot.files)
    OR (SELECT count(DISTINCT f->>'file_url') FROM jsonb_array_elements(p_files) f) <> jsonb_array_length(slot.files)
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_files) f
      WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(slot.files) s WHERE s->>'path'=f->>'file_url')
    ) THEN
    RAISE EXCEPTION 'Slot unavailable' USING ERRCODE='23514';
  END IF;
  saved := public.submit_public_application(p_application,p_files);
  UPDATE public.applicant_upload_slots SET state='committed',result=saved WHERE id=slot.id;
  RETURN saved;
END $$;

CREATE FUNCTION public.claim_applicant_upload_cleanup()
RETURNS SETOF public.applicant_upload_slots LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE slot public.applicant_upload_slots%ROWTYPE;
BEGIN
  SELECT * INTO slot FROM public.applicant_upload_slots
    WHERE (state IN ('ready','cancelled') AND grant_expires_at < now() - interval '10 minutes')
       OR (state='signing' AND created_at < now() - interval '1 hour')
       OR (state='cleaning' AND cleanup_claimed_at < now() - interval '5 minutes')
       OR (state='cleaned' AND last_cleanup_at < now() - interval '1 hour')
    -- Release capacity consumed by outstanding uploads before optional rechecks
    -- of old paths that were already cleaned.
    ORDER BY (state='cleaned'),coalesce(cleanup_claimed_at,last_cleanup_at,created_at)
    FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.applicant_upload_slots SET state='cleaning',cleanup_claimed_at=clock_timestamp() WHERE id=slot.id RETURNING * INTO slot;
  RETURN NEXT slot;
END $$;

REVOKE ALL ON FUNCTION public.create_applicant_upload_slot(uuid,uuid,text,jsonb),
  public.finish_applicant_upload_slot(uuid,text,jsonb,jsonb),
  public.claim_applicant_upload_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_applicant_upload_slot(uuid,uuid,text,jsonb),
  public.finish_applicant_upload_slot(uuid,text,jsonb,jsonb),
  public.claim_applicant_upload_cleanup() TO service_role;
