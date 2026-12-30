-- Public applicants are identified by a complete reference and a short-lived
-- email proof, never by a name, address or raw database identifier.
ALTER TABLE public.admissions_applications ALTER COLUMN reference_number
  SET DEFAULT ('APP-' || to_char(now(), 'YYYY') || '-' || upper(replace(gen_random_uuid()::text, '-', '')));
CREATE UNIQUE INDEX admission_new_reference_unique ON public.admissions_applications(reference_number)
  WHERE reference_number ~ '^APP-[0-9]{4}-[0-9A-F]{32}$';

-- Anonymous submissions and verified responses must not be attributed to an
-- arbitrary staff account. Keep account attribution mandatory for staff work.
ALTER TABLE public.admission_status_history
  ADD COLUMN actor_kind text NOT NULL DEFAULT 'ACCOUNT',
  ALTER COLUMN actor_id DROP NOT NULL,
  ADD CONSTRAINT admissions_history_attribution CHECK (
    (actor_kind = 'ACCOUNT' AND actor_id IS NOT NULL)
    OR (actor_kind = 'PUBLIC_APPLICATION' AND actor_id IS NULL AND new_status = 'APPLIED')
    OR (actor_kind = 'VERIFIED_APPLICANT' AND actor_id IS NULL AND new_status IN ('OFFER_ACCEPTED','DECLINED'))
  );

-- One row per application bounds storage. Only the trusted server role can
-- issue or spend a proof. The HMAC key stays outside PostgreSQL.
CREATE TABLE skillarc_private.applicant_codes (
  application_id uuid PRIMARY KEY REFERENCES public.admissions_applications(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('track','accept','decline')),
  offer_id uuid,
  proof text,
  expires_at timestamptz NOT NULL,
  issued_at timestamptz NOT NULL,
  window_start timestamptz NOT NULL,
  sends integer NOT NULL CHECK (sends BETWEEN 1 AND 3),
  failures integer NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 5),
  locked_until timestamptz
);
ALTER TABLE skillarc_private.applicant_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON skillarc_private.applicant_codes FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA skillarc_private TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON skillarc_private.applicant_codes TO service_role;
CREATE POLICY server_only_codes ON skillarc_private.applicant_codes TO service_role
  USING (true) WITH CHECK (true);

CREATE FUNCTION skillarc_private.invalidate_applicant_code() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE skillarc_private.applicant_codes SET proof = NULL WHERE application_id = OLD.id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.invalidate_applicant_code() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER changed_applicant_identity AFTER UPDATE OF email, reference_number, status ON public.admissions_applications
  FOR EACH ROW WHEN (NEW.email IS DISTINCT FROM OLD.email OR NEW.reference_number IS DISTINCT FROM OLD.reference_number
    OR NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION skillarc_private.invalidate_applicant_code();

-- A hidden menu is insufficient for authenticated clients and public forms.
CREATE FUNCTION skillarc_private.admissions_enabled(campus uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.institutions i JOIN public.organizations o ON o.id=i.organization_id
    WHERE i.id=campus AND 'admissions_workflow'=ANY(o.features)
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.admissions_enabled(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION skillarc_private.admissions_enabled(uuid) TO service_role;

CREATE FUNCTION public.issue_applicant_code(
  p_reference text, p_purpose text, p_offer_id uuid, p_proof text
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  app public.admissions_applications%ROWTYPE;
  existing skillarc_private.applicant_codes%ROWTYPE;
  issued timestamptz;
  reset_window boolean;
BEGIN
  IF p_reference IS NULL OR p_purpose IS NULL OR p_purpose NOT IN ('track','accept','decline')
    OR p_proof IS NULL OR p_proof !~ '^[0-9a-f]{64}$' THEN RETURN NULL; END IF;
  BEGIN
    SELECT * INTO STRICT app FROM public.admissions_applications
      WHERE reference_number = p_reference FOR UPDATE;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
  END;
  IF NOT skillarc_private.admissions_enabled(app.institution_id) THEN RETURN NULL; END IF;
  IF p_purpose <> 'track' AND (app.status <> 'OFFER_SENT' OR p_offer_id IS NULL OR NOT EXISTS (
    SELECT FROM public.offer_letters o WHERE o.application_id = app.id AND o.id = p_offer_id AND o.status = 'SENT'
      AND NOT EXISTS (SELECT FROM public.offer_letters newer WHERE newer.application_id = app.id AND newer.version > o.version)
  )) THEN RETURN NULL; END IF;
  SELECT * INTO existing FROM skillarc_private.applicant_codes WHERE application_id = app.id FOR UPDATE;
  issued := clock_timestamp();
  reset_window := existing.application_id IS NULL OR existing.window_start <= issued - interval '15 minutes';
  IF existing.locked_until > issued OR (NOT reset_window AND existing.sends >= 3)
    OR (existing.issued_at > issued - interval '60 seconds'
      AND (existing.proof IS NOT NULL OR existing.purpose = p_purpose))
    THEN RETURN NULL; END IF;
  INSERT INTO skillarc_private.applicant_codes
    (application_id,purpose,offer_id,proof,expires_at,issued_at,window_start,sends,failures)
    VALUES (app.id,p_purpose,CASE WHEN p_purpose <> 'track' THEN p_offer_id END,p_proof,
      issued + interval '10 minutes',issued,
      CASE WHEN reset_window THEN issued ELSE existing.window_start END,
      CASE WHEN reset_window THEN 1 ELSE existing.sends + 1 END,
      CASE WHEN reset_window THEN 0 ELSE existing.failures END)
  ON CONFLICT (application_id) DO UPDATE SET purpose = EXCLUDED.purpose,
    offer_id = EXCLUDED.offer_id, proof = EXCLUDED.proof, expires_at = EXCLUDED.expires_at,
    issued_at = EXCLUDED.issued_at, window_start = EXCLUDED.window_start, sends = EXCLUDED.sends,
    failures = EXCLUDED.failures, locked_until = NULL;
  RETURN app.email;
END $$;

CREATE FUNCTION public.verify_applicant_code(
  p_reference text, p_purpose text, p_offer_id uuid, p_proof text, p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  app public.admissions_applications%ROWTYPE;
  token skillarc_private.applicant_codes%ROWTYPE;
  offer public.offer_letters%ROWTYPE;
  stamp timestamptz;
  accepting boolean := p_purpose = 'accept';
  next_status text := CASE WHEN accepting THEN 'OFFER_ACCEPTED' ELSE 'DECLINED' END;
  receipt text;
BEGIN
  IF p_reference IS NULL OR p_purpose IS NULL OR p_proof IS NULL THEN RETURN NULL; END IF;
  BEGIN
    SELECT * INTO STRICT app FROM public.admissions_applications
      WHERE reference_number = p_reference FOR UPDATE;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN NULL;
  END;
  IF NOT skillarc_private.admissions_enabled(app.institution_id) THEN RETURN NULL; END IF;
  SELECT * INTO token FROM skillarc_private.applicant_codes WHERE application_id = app.id FOR UPDATE;
  stamp := clock_timestamp();
  IF token.proof IS NULL OR token.locked_until > stamp OR token.failures >= 5 THEN RETURN NULL; END IF;
  IF token.expires_at <= stamp THEN
    UPDATE skillarc_private.applicant_codes SET proof = NULL WHERE application_id = app.id;
    RETURN NULL;
  END IF;
  IF token.purpose <> p_purpose OR token.offer_id IS DISTINCT FROM p_offer_id OR token.proof <> p_proof THEN
    UPDATE skillarc_private.applicant_codes SET failures = failures + 1,
      locked_until = CASE WHEN failures = 4 THEN stamp + interval '15 minutes' END,
      proof = CASE WHEN failures < 4 THEN proof END WHERE application_id = app.id;
    RETURN NULL;
  END IF;
  UPDATE skillarc_private.applicant_codes SET proof = NULL WHERE application_id = app.id;
  IF p_purpose = 'track' THEN
    -- Return the verified snapshot within the same transaction. Do not expose
    -- addresses, attachments, staff notes, signatures or profile source data.
    SELECT * INTO offer FROM public.offer_letters
      WHERE application_id = app.id ORDER BY version DESC LIMIT 1;
    RETURN jsonb_build_object('id',app.id,'application',jsonb_build_object(
      'first_name', app.first_name, 'last_name', app.last_name, 'status', app.status,
      'course_start_date',app.course_start_date,'course_end_date',app.course_end_date,
      'institution',(SELECT name FROM public.institutions WHERE id=app.institution_id),
      'program',(SELECT name FROM public.programs WHERE id=app.program_id AND institution_id=app.institution_id),
      'intake',(SELECT name FROM public.intakes WHERE id=app.intake_id AND institution_id=app.institution_id),
      'offer', CASE WHEN offer.id IS NOT NULL AND app.status IN ('OFFER_SENT','OFFER_ACCEPTED','ENROLLED','DECLINED')
          AND offer.status IN ('SENT','ACCEPTED','DECLINED') THEN jsonb_build_object(
        'id',offer.id,'version',offer.version,'status',offer.status,'course_fees',offer.course_fees,
        'currency',offer.currency,'term_start',offer.term_start,'rendered_html',offer.rendered_html,
        'acceptance_reference',offer.acceptance_reference,'signed_at',offer.signed_at,
        'agreement',(SELECT rendered_html FROM public.admission_documents_v2
          WHERE id=offer.agreement_document_id AND institution_id=app.institution_id AND application_id=app.id
            AND document_type='AGREEMENT' AND status <> 'VOID')
      ) END
    ));
  END IF;
  IF app.status <> 'OFFER_SENT' OR (accepting AND nullif(p_signature,'') IS NULL) THEN RETURN NULL; END IF;
  SELECT * INTO offer FROM public.offer_letters
    WHERE application_id = app.id ORDER BY version DESC LIMIT 1 FOR UPDATE;
  IF offer.id IS DISTINCT FROM p_offer_id OR offer.status <> 'SENT' THEN RETURN NULL; END IF;
  IF accepting THEN
    PERFORM 1 FROM public.admission_documents_v2 d WHERE d.application_id=app.id
      AND d.id=offer.agreement_document_id AND d.institution_id=app.institution_id
      AND d.document_type='AGREEMENT' AND d.status IN ('GENERATED','UPLOADED')
      AND nullif(btrim(d.rendered_html),'') IS NOT NULL FOR UPDATE;
    IF NOT FOUND OR nullif(btrim(offer.rendered_html),'') IS NULL THEN RETURN NULL; END IF;
  END IF;
  IF accepting AND EXISTS (SELECT FROM public.intakes i WHERE i.id = app.intake_id
    AND i.confirmed_count >= i.capacity) THEN RETURN jsonb_build_object('unavailable',true); END IF;
  receipt := 'ACC-' || upper(replace(gen_random_uuid()::text, '-', ''));
  UPDATE public.offer_letters SET
    status = CASE WHEN accepting THEN 'ACCEPTED' ELSE 'DECLINED' END,
    signature_url = CASE WHEN accepting THEN p_signature END,
    acceptance_reference = receipt, signed_at = CASE WHEN accepting THEN stamp END
    WHERE id = offer.id;
  IF accepting THEN
    UPDATE public.admission_documents_v2 SET status='SIGNED' WHERE id=offer.agreement_document_id;
  END IF;
  UPDATE public.admissions_applications SET status = next_status, updated_at = stamp WHERE id = app.id;
  INSERT INTO public.admission_status_history(application_id,institution_id,actor_kind,prior_status,new_status,reason)
    VALUES(app.id,app.institution_id,'VERIFIED_APPLICANT','OFFER_SENT',next_status,'Registered email verified');
  INSERT INTO public.audit_logs(action,entity_type,entity_id,metadata)
    VALUES('ADMISSION_STATUS_CHANGED','ADMISSION_APPLICATION',app.id,
      jsonb_build_object('actor_kind','VERIFIED_APPLICANT','prior_status','OFFER_SENT','new_status',next_status,'version',offer.version));
  RETURN jsonb_build_object('id',app.id,'status',next_status,'acceptance_reference',receipt);
END $$;
REVOKE ALL ON FUNCTION public.issue_applicant_code(text,text,uuid,text),
  public.verify_applicant_code(text,text,uuid,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_applicant_code(text,text,uuid,text),
  public.verify_applicant_code(text,text,uuid,text,text) TO service_role;

-- Submission, supplied files and attribution succeed or roll back together.
-- Never accept a client-supplied status, reference, staff or student identity.
CREATE FUNCTION public.submit_public_application(p_application jsonb, p_files jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  draft public.admissions_applications%ROWTYPE;
  submitted public.admissions_applications%ROWTYPE;
BEGIN
  draft := jsonb_populate_record(NULL::public.admissions_applications, p_application);
  IF NOT skillarc_private.admissions_enabled(draft.institution_id) THEN
    RAISE EXCEPTION 'Admissions unavailable' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.admissions_applications(
    id, institution_id, program_id, intake_id, fee_configuration_id, first_name, last_name, email, phone,
    course_start_date, course_end_date, date_of_birth, gender, nationality, country_of_birth, address,
    usi, passport_number, passport_expiry, visa_type, visa_expiry, english_evidence, application_data
  ) VALUES (
    coalesce(draft.id,gen_random_uuid()), draft.institution_id, draft.program_id, draft.intake_id, draft.fee_configuration_id,
    draft.first_name, draft.last_name, draft.email, draft.phone, draft.course_start_date, draft.course_end_date,
    draft.date_of_birth, draft.gender, draft.nationality, draft.country_of_birth, draft.address, draft.usi,
    draft.passport_number, draft.passport_expiry, draft.visa_type, draft.visa_expiry, draft.english_evidence,
    coalesce(draft.application_data, '{}'::jsonb)
  ) RETURNING * INTO submitted;
  INSERT INTO public.admission_documents(application_id,document_name,file_url,status)
    SELECT submitted.id, d.document_name, d.file_url, 'PENDING'
    FROM jsonb_to_recordset(p_files) AS d(document_name text, file_url text);
  INSERT INTO public.admission_status_history(application_id,institution_id,actor_kind,new_status,reason)
    VALUES(submitted.id,submitted.institution_id,'PUBLIC_APPLICATION','APPLIED','Online application submitted');
  RETURN jsonb_build_object('id',submitted.id, 'reference_number',submitted.reference_number);
END $$;
REVOKE ALL ON FUNCTION public.submit_public_application(jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_public_application(jsonb,jsonb) TO service_role;

-- Re-check student identity inside the conversion transaction. A matching
-- email alone must never turn a staff account into a learner or generate a
-- payment plan for an unrelated, disabled or out-of-campus account.
CREATE FUNCTION skillarc_private.check_admission_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.student_id IS NOT NULL AND (NEW.student_id IS DISTINCT FROM OLD.student_id
    OR NEW.status = 'ENROLLED' AND OLD.status <> NEW.status) THEN
    PERFORM 1 FROM public.users u JOIN public.institutions i ON i.id=u.institution_id
      WHERE u.id=NEW.student_id AND u.role='STUDENT' AND u.is_active
        AND u.institution_id=NEW.institution_id AND i.organization_id=u.organization_id
        AND lower(btrim(u.email))=lower(btrim(NEW.email)) FOR SHARE OF u;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Confirm the student account at this institution before enrolment' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NEW.status='ENROLLED' AND OLD.status IS DISTINCT FROM NEW.status THEN
    IF NOT skillarc_private.admissions_enabled(NEW.institution_id) OR NEW.student_id IS NULL THEN
      RAISE EXCEPTION 'Admissions or identity unavailable' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM public.offer_letters o JOIN public.admission_fee_configurations fee
      ON fee.id=NEW.fee_configuration_id AND fee.institution_id=NEW.institution_id
      WHERE o.application_id=NEW.id AND o.status='ACCEPTED' AND o.course_fees=fee.amount
        AND o.currency=fee.currency AND NOT EXISTS (
          SELECT FROM public.offer_letters n WHERE n.application_id=NEW.id AND n.version > o.version
        );
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Review the accepted offer and its fee before enrolment' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.check_admission_identity() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER admission_identity_check BEFORE UPDATE OF student_id, status ON public.admissions_applications
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.check_admission_identity();
