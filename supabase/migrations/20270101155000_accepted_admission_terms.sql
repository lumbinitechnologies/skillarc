-- Preserve exact terms on the offer and permit only deliberate renewal.
ALTER TABLE public.offer_letters ADD COLUMN term_end date;
ALTER TABLE public.offer_letters ADD CONSTRAINT offer_term_dates_order
  CHECK (term_end IS NULL OR term_end > term_start);

-- New payment plans keep their ISO currency. Preserve unlabeled historical
-- admission amounts without assigning a currency when no matching offer exists.
ALTER TABLE public.payment_plans ADD COLUMN currency text CHECK (currency ~ '^[A-Z]{3}$');
UPDATE public.payment_plans SET currency='INR' WHERE source_application_id IS NULL;
UPDATE public.payment_plans p SET currency=(
  SELECT min(o.currency) FROM public.offer_letters o
  WHERE o.application_id=p.source_application_id AND o.status='ACCEPTED' AND o.course_fees=p.total_amount
  HAVING count(DISTINCT o.currency)=1 AND count(o.currency)=count(*) AND bool_and(o.currency ~ '^[A-Z]{3}$')
)
WHERE p.source_application_id IS NOT NULL;
ALTER TABLE public.payment_plans ALTER COLUMN currency SET DEFAULT 'INR';

CREATE FUNCTION skillarc_private.admission_agreement_available(d public.admission_documents_v2)
RETURNS boolean LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT nullif(btrim(d.rendered_html),'') IS NOT NULL OR EXISTS (
    SELECT FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id
    WHERE o.bucket_id=d.storage_bucket AND o.name=d.storage_path AND NOT b.public
      AND o.id::text=d.source_data->>'storage_object_id'
      AND o.version IS NOT DISTINCT FROM d.source_data->>'storage_object_version'
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.admission_agreement_available(public.admission_documents_v2)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION skillarc_private.admission_agreement_available(public.admission_documents_v2) TO service_role;

-- The public tracker, verified acceptance and staff confirmation share
-- the same immutable terms. Old generated merge data can supply an end date
-- only when its source is attributable to the linked agreement.
CREATE FUNCTION skillarc_private.admission_offer_end(o public.offer_letters,d public.admission_documents_v2)
RETURNS date LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT coalesce(o.term_end,CASE WHEN d.template_id IS NOT NULL
    AND d.source_data->>'course_end_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    AND pg_input_is_valid(d.source_data->>'course_end_date','date')
    THEN (d.source_data->>'course_end_date')::date END)
$$;
CREATE FUNCTION skillarc_private.admission_fee_amount_valid(amount numeric,currency text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT coalesce(amount BETWEEN 0.03 AND 9999999999.99 AND amount=round(amount,2)
    AND currency ~ '^[A-Z]{3}$',false)
$$;
REVOKE ALL ON FUNCTION skillarc_private.admission_offer_end(public.offer_letters,public.admission_documents_v2),
  skillarc_private.admission_fee_amount_valid(numeric,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION skillarc_private.admission_offer_end(public.offer_letters,public.admission_documents_v2),
  skillarc_private.admission_fee_amount_valid(numeric,text) TO service_role;

-- Keep a scoped, atomic version allocator for uploads and generated agreements.
CREATE FUNCTION public.admissions_save_agreement(p_application_id uuid,p_actor_id uuid,
  p_html text,p_path text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  a public.admissions_applications%ROWTYPE;
  actor public.users%ROWTYPE;
  document public.admission_documents_v2%ROWTYPE;
  object_id uuid;
  object_version text;
  next_version integer;
BEGIN
  SELECT * INTO a FROM public.admissions_applications WHERE id=p_application_id FOR UPDATE;
  SELECT * INTO actor FROM public.users WHERE id=p_actor_id FOR SHARE;
  IF a.id IS NULL OR NOT coalesce(actor.is_active,false)
    OR NOT skillarc_private.admissions_enabled(a.institution_id)
    OR actor.role NOT IN ('INSTITUTION_ADMIN','ORG_ADMIN','SUPER_ADMIN')
    OR (actor.role='INSTITUTION_ADMIN' AND actor.institution_id IS DISTINCT FROM a.institution_id)
    OR (actor.role='ORG_ADMIN' AND NOT EXISTS(SELECT FROM public.institutions i
      WHERE i.id=a.institution_id AND i.organization_id=actor.organization_id)) THEN
    RAISE insufficient_privilege;
  END IF;
  IF a.status NOT IN ('UNDER_REVIEW','APPROVED','OFFER_SENT','OFFER_ACCEPTED')
    OR (p_html IS NULL)=(p_path IS NULL)
    OR (p_html IS NOT NULL AND length(btrim(p_html)) NOT BETWEEN 1 AND 400000) THEN
    RAISE EXCEPTION 'Agreement content or application state is invalid' USING ERRCODE='23514';
  END IF;
  IF p_path IS NOT NULL THEN
    SELECT o.id,o.version INTO object_id,object_version
      FROM storage.objects o JOIN storage.buckets b ON b.id=o.bucket_id
      WHERE o.bucket_id='student-documents' AND NOT b.public AND o.name=p_path
        AND p_path LIKE 'agreements/'||a.id::text||'/%'
        AND o.metadata->>'mimetype'='application/pdf';
    IF object_id IS NULL THEN RAISE EXCEPTION 'Agreement file is unavailable' USING ERRCODE='23514'; END IF;
  END IF;
  SELECT coalesce(max(version),0)+1 INTO next_version
    FROM public.admission_documents_v2 WHERE application_id=a.id AND document_type='AGREEMENT';
  INSERT INTO public.admission_documents_v2(application_id,institution_id,document_type,version,
    rendered_html,storage_bucket,storage_path,status,source_data,created_by)
  VALUES(a.id,a.institution_id,'AGREEMENT',next_version,p_html,
    CASE WHEN p_path IS NOT NULL THEN 'student-documents' END,p_path,'UPLOADED',
    jsonb_build_object('uploaded',true,'storage_object_id',object_id,'storage_object_version',object_version),actor.id)
  RETURNING * INTO document;
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata)
  VALUES(actor.id,'ADMISSION_AGREEMENT_UPLOADED','ADMISSION_APPLICATION',a.id,
    jsonb_build_object('agreement_id',document.id,'version',document.version));
  RETURN to_jsonb(document);
END $$;
REVOKE ALL ON FUNCTION public.admissions_save_agreement(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admissions_save_agreement(uuid,uuid,text,text) TO service_role;


CREATE OR REPLACE FUNCTION public.admissions_issue_offer(p_application_id uuid,p_actor_id uuid,p_agreement_id uuid,p_renewal jsonb) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET search_path=''
    AS $$
DECLARE
  a public.admissions_applications;
  actor public.users;
  fee public.admission_fee_configurations;
  offer_template public.admission_templates;
  agreement_template public.admission_templates;
  profile public.student_profile_details;
  offer public.offer_letters;
  agreement public.admission_documents_v2;
  data jsonb;
  html text;
  agreement_html text;
  field text;
  next_version integer;
  agreement_version integer;
  prior_status text;
  previous_offer uuid;
BEGIN
  SELECT * INTO a FROM public.admissions_applications WHERE id=p_application_id FOR UPDATE;
  SELECT * INTO actor FROM public.users WHERE id=p_actor_id FOR SHARE;
  IF a.id IS NULL OR NOT coalesce(actor.is_active,false)
    OR NOT skillarc_private.admissions_enabled(a.institution_id)
    OR actor.role NOT IN ('INSTITUTION_ADMIN','ORG_ADMIN','SUPER_ADMIN')
    OR (actor.role='INSTITUTION_ADMIN' AND actor.institution_id IS DISTINCT FROM a.institution_id)
    OR (actor.role='ORG_ADMIN' AND NOT EXISTS(SELECT FROM public.institutions i
      WHERE i.id=a.institution_id AND i.organization_id=actor.organization_id)) THEN
    RAISE insufficient_privilege;
  END IF;
  prior_status := a.status;
  IF p_renewal IS NULL THEN
    IF prior_status <> 'APPROVED' THEN
      RAISE EXCEPTION 'Approve the application before issuing an offer' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT o.id INTO previous_offer FROM public.offer_letters o WHERE o.application_id=a.id ORDER BY o.version DESC LIMIT 1;
    IF prior_status NOT IN ('OFFER_SENT','OFFER_ACCEPTED') OR previous_offer IS NULL
      OR previous_offer IS DISTINCT FROM (p_renewal->>'expected_offer_id')::uuid THEN
      RAISE EXCEPTION 'Reload the latest offer before renewal' USING ERRCODE='40001';
    END IF;
    a.course_start_date := (p_renewal->>'course_start_date')::date;
    a.course_end_date := (p_renewal->>'course_end_date')::date;
    a.fee_configuration_id := (p_renewal->>'fee_configuration_id')::uuid;
  END IF;
  IF a.course_start_date IS NULL OR a.course_end_date IS NULL OR a.course_start_date >= a.course_end_date THEN
    RAISE EXCEPTION 'Valid course start and end dates are required';
  END IF;
  SELECT * INTO fee FROM public.admission_fee_configurations
  WHERE id=a.fee_configuration_id AND institution_id=a.institution_id AND is_active
    AND program_id=a.program_id AND intake_id=a.intake_id FOR SHARE;
  IF NOT EXISTS (SELECT FROM public.intakes i WHERE i.id=a.intake_id AND i.institution_id=a.institution_id
    AND a.course_start_date>=i.start_date AND a.course_end_date<=i.end_date) THEN
    RAISE EXCEPTION 'Offer dates must be within its intake' USING ERRCODE='23514';
  END IF;
  IF fee.id IS NULL OR NOT skillarc_private.admission_fee_amount_valid(fee.amount,fee.currency) THEN
    RAISE EXCEPTION 'Choose an active fee with a valid currency and amount' USING ERRCODE='23514';
  END IF;
  SELECT * INTO offer_template FROM public.admission_templates
  WHERE institution_id = a.institution_id AND document_type = 'OFFER' AND is_active;
  SELECT * INTO agreement_template FROM public.admission_templates
  WHERE institution_id = a.institution_id AND document_type = 'AGREEMENT' AND is_active;
  IF p_agreement_id IS NOT NULL THEN
    SELECT * INTO agreement FROM public.admission_documents_v2 d
      WHERE d.id=p_agreement_id AND d.application_id=a.id AND d.institution_id=a.institution_id
        AND d.document_type='AGREEMENT' AND d.status='UPLOADED'
        AND skillarc_private.admission_agreement_available(d)
        AND NOT EXISTS (SELECT FROM public.offer_letters o WHERE o.agreement_document_id=d.id)
      FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choose a current unsigned agreement for this application' USING ERRCODE='23514'; END IF;
  END IF;
  IF offer_template.id IS NULL OR (p_agreement_id IS NULL AND agreement_template.id IS NULL) THEN
    RAISE EXCEPTION 'Active offer and agreement templates are required';
  END IF;
  IF a.student_id IS NOT NULL THEN
    SELECT * INTO profile FROM public.student_profile_details
    WHERE student_id = a.student_id AND institution_id = a.institution_id;
  END IF;
  data := jsonb_build_object(
    'student_name', trim(a.first_name || ' ' || a.last_name),
    'student_email', a.email,
    'student_phone', coalesce(a.phone, ''),
    'qualification', coalesce((SELECT name FROM public.programs WHERE id = a.program_id), ''),
    'intake_name', coalesce((SELECT name FROM public.intakes WHERE id = a.intake_id), ''),
    'intake_start_date', (SELECT start_date FROM public.intakes WHERE id = a.intake_id),
    'intake_end_date', (SELECT end_date FROM public.intakes WHERE id = a.intake_id),
    'course_start_date', a.course_start_date,
    'course_end_date', a.course_end_date,
    'fee_amount', fee.amount,
    'fee_currency', fee.currency,
    'citizenship', coalesce(profile.citizenship, ''),
    'country_of_birth', coalesce(profile.country_of_birth, ''),
    'passport_country', coalesce(profile.passport_country, ''),
    'passport_expiry', profile.passport_expiry,
    'visa_type', coalesce(profile.visa_type, ''),
    'visa_expiry', profile.visa_expiry,
    'english_evidence_type', coalesce(profile.english_evidence_type, '')
  );
  FOREACH field IN ARRAY offer_template.merge_fields LOOP
    IF NOT (data ? field) OR data->>field IS NULL OR data->>field = '' THEN
      RAISE EXCEPTION 'Missing required offer merge field: %', field;
    END IF;
  END LOOP;
  html := offer_template.body;
  FOREACH field IN ARRAY offer_template.merge_fields LOOP
    html := replace(html, '{{' || field || '}}', data->>field);
  END LOOP;
  IF p_agreement_id IS NULL THEN
    agreement_html := agreement_template.body;
    FOREACH field IN ARRAY agreement_template.merge_fields LOOP
      IF NOT (data ? field) OR data->>field IS NULL OR data->>field = '' THEN
        RAISE EXCEPTION 'Missing required agreement merge field: %', field;
      END IF;
      agreement_html := replace(agreement_html, '{{' || field || '}}', data->>field);
    END LOOP;
    SELECT coalesce(max(version),0)+1 INTO agreement_version
      FROM public.admission_documents_v2 WHERE application_id=a.id AND document_type='AGREEMENT';
    INSERT INTO public.admission_documents_v2(application_id,institution_id,document_type,version,template_id,
      rendered_html,source_data,created_by)
    VALUES(a.id,a.institution_id,'AGREEMENT',agreement_version,agreement_template.id,agreement_html,data,p_actor_id)
    RETURNING * INTO agreement;
  END IF;
  SELECT coalesce(max(version), 0) + 1 INTO next_version
  FROM public.offer_letters WHERE application_id = a.id;
  UPDATE public.admissions_applications SET status='OFFER_SENT',updated_at=now(),
    fee_configuration_id=a.fee_configuration_id,course_start_date=a.course_start_date,
    course_end_date=a.course_end_date WHERE id=a.id RETURNING * INTO a;
  INSERT INTO public.offer_letters(application_id,course_fees,currency,term_start,term_end,status,version,
    template_id,rendered_html,agreement_document_id)
  VALUES(a.id,fee.amount,fee.currency,a.course_start_date,a.course_end_date,'SENT',next_version,
    offer_template.id,html,agreement.id)
  RETURNING * INTO offer;
  IF previous_offer IS NOT NULL THEN
    UPDATE skillarc_private.applicant_codes SET proof=NULL WHERE application_id=a.id;
  END IF;
  INSERT INTO public.admission_status_history(application_id, institution_id, actor_id, prior_status, new_status, reason)
  VALUES (a.id, a.institution_id, p_actor_id, prior_status,'OFFER_SENT',CASE WHEN previous_offer IS NULL THEN 'Offer issued' ELSE 'Updated terms issued for renewed acceptance' END);
  INSERT INTO public.audit_logs(user_id, action, entity_type, entity_id, metadata)
  VALUES (p_actor_id, 'ADMISSION_OFFER_GENERATED', 'ADMISSION_APPLICATION', a.id,
    jsonb_build_object('offer_version', next_version, 'agreement_version',agreement.version,'previous_offer_id',previous_offer));
  RETURN jsonb_build_object('application', a, 'offer', offer, 'agreement', agreement);
END;
$$;
REVOKE ALL ON FUNCTION public.admissions_issue_offer(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admissions_issue_offer(uuid,uuid,uuid,jsonb) TO service_role;
CREATE OR REPLACE FUNCTION public.admissions_generate_offer(p_application_id uuid,p_actor_id uuid)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT public.admissions_issue_offer(p_application_id,p_actor_id,NULL,NULL)
$$;


CREATE OR REPLACE FUNCTION skillarc_private.admissions_convert_unchecked("p_application_id" "uuid", "p_actor_id" "uuid", "p_payload" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET search_path=''
    AS $$
DECLARE
  a public.admissions_applications;
  actor public.users;
  existing_user public.users;
  program public.programs;
  intake public.intakes;
  section public.sections;
  trainer public.users;
  agreement public.admission_documents_v2;
  accepted_end date;
  offer public.offer_letters;
  e public.enrolments;
  pp public.payment_plans;
  unit jsonb;
  subject public.subjects;
  slot public.timetable_slots;
  eu public.enrolment_units;
  required_count integer;
  supplied_count integer;
  assignment_count integer;
  installment_amount numeric;
  matched_subject_count integer;
  requested_program uuid;
  requested_intake uuid;
  requested_section uuid;
  requested_trainer uuid;
  unit_trainer uuid;
  unit_start date;
  unit_end date;
  start_date date;
  end_date date;
  semester_no integer;
  student_name text;
  v_student_id uuid;
BEGIN
  SELECT * INTO actor FROM public.users WHERE id=p_actor_id FOR SHARE;
  IF actor.id IS NULL OR NOT COALESCE(actor.is_active, false) OR actor.role NOT IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN') THEN
    RAISE EXCEPTION 'Enrolment conversion is not authorized' USING ERRCODE='42501';
  END IF;
  SELECT * INTO a FROM public.admissions_applications WHERE id=p_application_id FOR UPDATE;
  IF a.id IS NULL THEN RAISE EXCEPTION 'Application not found' USING ERRCODE='P0002'; END IF;
  IF (actor.role = 'INSTITUTION_ADMIN' AND actor.institution_id IS DISTINCT FROM a.institution_id)
     OR (actor.role = 'ORG_ADMIN' AND NOT EXISTS (
       SELECT 1 FROM public.institutions target
       WHERE target.id = a.institution_id AND target.organization_id = actor.organization_id
     )) THEN
    RAISE EXCEPTION 'Application is outside the actor institution' USING ERRCODE='42501';
  END IF;
  SELECT * INTO e FROM public.enrolments WHERE source_application_id=p_application_id FOR UPDATE;
  IF e.id IS NOT NULL THEN
    RETURN jsonb_build_object('enrolment',to_jsonb(e),'idempotent',true);
  END IF;
  IF a.status <> 'OFFER_ACCEPTED' THEN
    RAISE EXCEPTION 'Only an OFFER_ACCEPTED application can be enrolled' USING ERRCODE='22023';
  END IF;

  requested_program := NULLIF(p_payload->>'program_id','')::uuid;
  requested_intake := NULLIF(p_payload->>'intake_id','')::uuid;
  requested_section := NULLIF(p_payload->>'section_id','')::uuid;
  requested_trainer := NULLIF(p_payload->>'trainer_id','')::uuid;
  start_date := NULLIF(p_payload->>'course_start','')::date;
  end_date := NULLIF(p_payload->>'course_end','')::date;
  semester_no := NULLIF(p_payload->>'semester','')::integer;
  IF requested_program IS NULL OR requested_intake IS NULL OR requested_section IS NULL OR requested_trainer IS NULL
     OR start_date IS NULL OR end_date IS NULL OR start_date >= end_date THEN
    RAISE EXCEPTION 'Program, intake, dates, section, and trainer are required' USING ERRCODE='22023';
  END IF;
  IF requested_program <> a.program_id OR requested_intake <> a.intake_id THEN
    RAISE EXCEPTION 'Enrolment program and intake must match the application' USING ERRCODE='22023';
  END IF;
  SELECT * INTO program FROM public.programs WHERE id=requested_program AND institution_id=a.institution_id;
  SELECT * INTO intake FROM public.intakes WHERE id=requested_intake AND institution_id=a.institution_id;
  SELECT * INTO section FROM public.sections WHERE id=requested_section AND institution_id=a.institution_id AND program_id=requested_program;
  SELECT * INTO trainer FROM public.users WHERE id=requested_trainer AND institution_id=a.institution_id AND role='FACULTY' AND is_active;
  IF program.id IS NULL OR intake.id IS NULL OR section.id IS NULL OR trainer.id IS NULL THEN
    RAISE EXCEPTION 'Program, intake, section, and active faculty trainer must be institution-scoped' USING ERRCODE='22023';
  END IF;
  SELECT * INTO offer FROM public.offer_letters o WHERE o.application_id=a.id ORDER BY version DESC LIMIT 1 FOR SHARE;
  SELECT * INTO agreement FROM public.admission_documents_v2 d
    WHERE d.id=offer.agreement_document_id AND d.application_id=a.id AND d.institution_id=a.institution_id
      AND d.document_type='AGREEMENT' AND d.status='SIGNED' FOR SHARE;
  accepted_end := skillarc_private.admission_offer_end(offer,agreement);
  IF p_payload ? 'expected_offer_id'
    AND (p_payload->>'expected_offer_id')::uuid IS DISTINCT FROM offer.id THEN
    RAISE EXCEPTION 'The accepted offer changed. Reload before confirming enrolment.' USING ERRCODE='40001';
  END IF;
  IF offer.id IS NULL OR offer.status<>'ACCEPTED' OR offer.signed_at IS NULL
    OR nullif(btrim(offer.acceptance_reference),'') IS NULL OR agreement.id IS NULL
    OR NOT skillarc_private.admission_agreement_available(agreement)
    OR start_date IS DISTINCT FROM offer.term_start OR end_date IS DISTINCT FROM accepted_end
    OR NOT skillarc_private.admission_fee_amount_valid(offer.course_fees,offer.currency) THEN
    RAISE EXCEPTION 'Confirm the exact accepted agreement, dates and fees before enrolment' USING ERRCODE='23514';
  END IF;
  IF semester_no IS NULL THEN semester_no := section.semester; END IF;
  IF semester_no <> section.semester THEN RAISE EXCEPTION 'Section semester does not match enrolment semester' USING ERRCODE='22023'; END IF;

  IF EXISTS (SELECT FROM public.subjects planned WHERE planned.program_id=requested_program
    AND planned.institution_id=a.institution_id AND planned.semester IS DISTINCT FROM section.semester) THEN
    RAISE EXCEPTION 'Future semesters require a reviewed cohort timetable before enrolment' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO required_count FROM public.subjects WHERE program_id=requested_program AND institution_id=a.institution_id;
  SELECT count(DISTINCT (value->>'subject_id')::uuid) INTO supplied_count
    FROM jsonb_array_elements(COALESCE(p_payload->'units','[]'::jsonb)) value;
  SELECT count(*) INTO matched_subject_count FROM public.subjects s
    WHERE s.program_id=requested_program AND s.institution_id=a.institution_id
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_payload->'units','[]'::jsonb)) value
                  WHERE (value->>'subject_id')::uuid=s.id);
  IF required_count = 0 OR supplied_count <> required_count OR matched_subject_count <> required_count THEN
    RAISE EXCEPTION 'The complete program unit catalog is required' USING ERRCODE='22023';
  END IF;
  SELECT count(*) INTO assignment_count FROM jsonb_array_elements(COALESCE(p_payload->'timetable','[]'::jsonb));
  IF assignment_count <> required_count THEN RAISE EXCEPTION 'One timetable assignment is required for every unit' USING ERRCODE='22023'; END IF;

  v_student_id := a.student_id;
  IF v_student_id IS NULL THEN
    SELECT * INTO existing_user FROM public.users WHERE institution_id=a.institution_id AND lower(email)=lower(a.email) FOR UPDATE;
    IF existing_user.id IS NOT NULL THEN
      SELECT count(*) INTO matched_subject_count FROM public.users WHERE institution_id=a.institution_id AND lower(email)=lower(a.email);
      IF matched_subject_count > 1 THEN RAISE EXCEPTION 'Multiple student matches exist for this email' USING ERRCODE='23505'; END IF;
      v_student_id := existing_user.id;
    ELSE
      v_student_id := gen_random_uuid();
      student_name := trim(a.first_name||' '||a.last_name);
      INSERT INTO public.users(id,institution_id,organization_id,name,email,role,is_active) VALUES
        (v_student_id,a.institution_id,actor.organization_id,student_name,lower(a.email),'STUDENT',true);
    END IF;
  END IF;
  INSERT INTO public.students(id,institution_id,program_id,section_id,intake_id,semester,admission_year)
    VALUES(v_student_id,a.institution_id,requested_program,requested_section,requested_intake,semester_no,extract(year from start_date)::integer)
    ON CONFLICT (id) DO UPDATE SET institution_id=EXCLUDED.institution_id,program_id=EXCLUDED.program_id,section_id=EXCLUDED.section_id,intake_id=EXCLUDED.intake_id,semester=EXCLUDED.semester,admission_year=COALESCE(public.students.admission_year,EXCLUDED.admission_year);
  UPDATE public.admissions_applications app SET student_id=v_student_id,intake_id=requested_intake,course_start_date=start_date,course_end_date=end_date,updated_at=now() WHERE app.id=a.id;

  INSERT INTO public.enrolments(student_id,institution_id,program_id,intake_id,status,started_at,ended_at,source_application_id,section_id,trainer_id)
    VALUES(v_student_id,a.institution_id,requested_program,requested_intake,'ENROLLED',start_date,end_date,a.id,requested_section,requested_trainer)
    ON CONFLICT (source_application_id) WHERE source_application_id IS NOT NULL DO NOTHING RETURNING * INTO e;
  IF e.id IS NULL THEN SELECT * INTO e FROM public.enrolments WHERE source_application_id=a.id FOR UPDATE; RETURN jsonb_build_object('enrolment',to_jsonb(e),'idempotent',true); END IF;

  FOR unit IN SELECT value FROM jsonb_array_elements(p_payload->'units') LOOP
    SELECT * INTO subject FROM public.subjects WHERE id=(unit->>'subject_id')::uuid AND program_id=requested_program AND institution_id=a.institution_id;
    unit_start := NULLIF(unit->>'planned_start','')::date;
    unit_end := NULLIF(unit->>'planned_end','')::date;
    unit_trainer := COALESCE(NULLIF(unit->>'trainer_id','')::uuid,requested_trainer);
    IF subject.id IS NULL OR unit_start IS NULL OR unit_end IS NULL
      OR unit_start >= unit_end OR unit_start < start_date OR unit_end > end_date THEN
      RAISE EXCEPTION 'Unit dates must be valid and within the accepted course dates' USING ERRCODE='22023';
    END IF;
    SELECT * INTO slot FROM public.timetable_slots WHERE id=(SELECT (value->>'slot_id')::uuid FROM jsonb_array_elements(p_payload->'timetable') value WHERE (value->>'subject_id')::uuid=subject.id LIMIT 1)
      AND section_id=requested_section AND subject_id=subject.id AND faculty_id=unit_trainer AND institution_id=a.institution_id;
    IF slot.id IS NULL OR NOT EXISTS (
      SELECT FROM public.users u WHERE u.id=unit_trainer AND u.institution_id=a.institution_id
        AND u.role='FACULTY' AND u.is_active
    ) OR NOT skillarc_private.teaches_class(unit_trainer,subject.id,requested_section) THEN
      RAISE EXCEPTION 'Unit trainer must be active faculty assigned to the subject and section and match its timetable slot' USING ERRCODE='22023';
    END IF;
    INSERT INTO public.enrolment_units(enrolment_id,subject_id,planned_start,planned_end,trainer_id)
      VALUES(e.id,subject.id,unit_start,unit_end,unit_trainer) RETURNING * INTO eu;
    INSERT INTO public.enrolment_timetable_slots(enrolment_id,enrolment_unit_id,timetable_slot_id,assigned_by) VALUES(e.id,eu.id,slot.id,p_actor_id);
  END LOOP;

  INSERT INTO public.payment_plans(student_id,institution_id,total_amount,source_application_id,currency)
    VALUES(v_student_id,a.institution_id,offer.course_fees,a.id,offer.currency)
    RETURNING * INTO pp;
  installment_amount := round((offer.course_fees/3)::numeric,2);
  FOR installment_index IN 1..3 LOOP
    INSERT INTO public.invoices(payment_plan_id,amount_due,due_date,status,source_application_id,installment_no)
      VALUES(pp.id,CASE WHEN installment_index=3 THEN offer.course_fees-installment_amount*2 ELSE installment_amount END,
        start_date+((installment_index-1)*30),'UNPAID',a.id,installment_index);
  END LOOP;
  UPDATE public.admission_documents d SET student_id=v_student_id WHERE d.application_id=a.id AND d.student_id IS NULL;
  UPDATE public.admission_documents_v2 d SET student_id=v_student_id WHERE d.application_id=a.id AND d.student_id IS NULL;
  UPDATE public.admissions_applications SET status='ENROLLED',updated_at=now() WHERE id=a.id;
  INSERT INTO public.admission_status_history(application_id,institution_id,actor_id,prior_status,new_status,reason) VALUES(a.id,a.institution_id,p_actor_id,'OFFER_ACCEPTED','ENROLLED','Qualification enrolment completed');
  INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata) VALUES(p_actor_id,'QUALIFICATION_ENROLLED','ADMISSION_APPLICATION',a.id,jsonb_build_object('enrolment_id',e.id,'student_id',v_student_id));
  RETURN jsonb_build_object('enrolment',to_jsonb(e),'student_id',v_student_id,'payment_plan_id',pp.id,'idempotent',false);
END;
$$;

CREATE OR REPLACE FUNCTION skillarc_private.check_admission_identity() RETURNS trigger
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
    PERFORM 1 FROM public.offer_letters o
      JOIN public.admission_documents_v2 d ON d.id=o.agreement_document_id
        AND d.application_id=NEW.id AND d.institution_id=NEW.institution_id
      JOIN public.payment_plans p ON p.source_application_id=NEW.id
        AND p.student_id=NEW.student_id AND p.institution_id=NEW.institution_id
        AND p.total_amount=o.course_fees AND p.currency=o.currency
      WHERE o.application_id=NEW.id AND o.status='ACCEPTED' AND o.signed_at IS NOT NULL
        AND nullif(btrim(o.acceptance_reference),'') IS NOT NULL
        AND d.document_type='AGREEMENT' AND d.status='SIGNED'
        AND NEW.course_start_date=o.term_start AND NEW.course_end_date=skillarc_private.admission_offer_end(o,d)
        AND skillarc_private.admission_agreement_available(d)
        AND NOT EXISTS (
          SELECT FROM public.offer_letters n WHERE n.application_id=NEW.id AND n.version>o.version
        );
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Review the accepted offer and its fee before enrolment' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.verify_applicant_code(
  p_reference text, p_purpose text, p_offer_id uuid, p_proof text, p_signature text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  app public.admissions_applications%ROWTYPE;
  token skillarc_private.applicant_codes%ROWTYPE;
  offer public.offer_letters%ROWTYPE;
  agreement public.admission_documents_v2%ROWTYPE;
  agreed_end date;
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
    SELECT * INTO agreement FROM public.admission_documents_v2 d
      WHERE d.id=offer.agreement_document_id AND d.institution_id=app.institution_id
        AND d.application_id=app.id AND d.document_type='AGREEMENT' AND d.status<>'VOID';
    agreed_end := skillarc_private.admission_offer_end(offer,agreement);
    RETURN jsonb_build_object('id',app.id,'application',jsonb_build_object(
      'first_name', app.first_name, 'last_name', app.last_name, 'status', app.status,
      'course_start_date',coalesce(offer.term_start,app.course_start_date),
      'course_end_date',CASE WHEN offer.id IS NOT NULL THEN agreed_end ELSE app.course_end_date END,
      'institution',(SELECT name FROM public.institutions WHERE id=app.institution_id),
      'program',(SELECT name FROM public.programs WHERE id=app.program_id AND institution_id=app.institution_id),
      'intake',(SELECT name FROM public.intakes WHERE id=app.intake_id AND institution_id=app.institution_id),
      'offer', CASE WHEN offer.id IS NOT NULL AND app.status IN ('OFFER_SENT','OFFER_ACCEPTED','ENROLLED','DECLINED')
          AND offer.status IN ('SENT','ACCEPTED','DECLINED') THEN jsonb_build_object(
        'id',offer.id,'version',offer.version,'status',offer.status,'course_fees',offer.course_fees,
        'currency',offer.currency,'term_start',offer.term_start,'rendered_html',offer.rendered_html,
        'acceptance_reference',offer.acceptance_reference,'signed_at',offer.signed_at,
        'can_sign',coalesce(agreed_end>offer.term_start AND skillarc_private.admission_fee_amount_valid(offer.course_fees,offer.currency)
          AND agreement.id IS NOT NULL AND skillarc_private.admission_agreement_available(agreement),false),
        'agreement',(SELECT rendered_html FROM public.admission_documents_v2
          WHERE id=offer.agreement_document_id AND institution_id=app.institution_id AND application_id=app.id
            AND document_type='AGREEMENT' AND status <> 'VOID'),
        'agreement_file',(SELECT jsonb_build_object('path',d.storage_path)
          FROM public.admission_documents_v2 d WHERE d.id=offer.agreement_document_id
            AND d.institution_id=app.institution_id AND d.application_id=app.id AND d.document_type='AGREEMENT'
            AND d.status<>'VOID' AND d.storage_bucket='student-documents' AND d.storage_path IS NOT NULL
            AND skillarc_private.admission_agreement_available(d))
      ) END
    ));
  END IF;
  IF app.status <> 'OFFER_SENT' OR (accepting AND nullif(p_signature,'') IS NULL) THEN RETURN NULL; END IF;
  SELECT * INTO offer FROM public.offer_letters
    WHERE application_id = app.id ORDER BY version DESC LIMIT 1 FOR UPDATE;
  IF offer.id IS DISTINCT FROM p_offer_id OR offer.status <> 'SENT' THEN RETURN NULL; END IF;
  IF accepting THEN
    SELECT * INTO agreement FROM public.admission_documents_v2 d WHERE d.application_id=app.id
      AND d.id=offer.agreement_document_id AND d.institution_id=app.institution_id
      AND d.document_type='AGREEMENT' AND d.status IN ('GENERATED','UPLOADED')
      AND skillarc_private.admission_agreement_available(d) FOR UPDATE;
    IF NOT FOUND OR nullif(btrim(offer.rendered_html),'') IS NULL
      OR NOT coalesce(skillarc_private.admission_offer_end(offer,agreement)>offer.term_start,false)
      OR NOT skillarc_private.admission_fee_amount_valid(offer.course_fees,offer.currency) THEN RETURN NULL; END IF;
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


CREATE OR REPLACE FUNCTION public.issue_applicant_code(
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
      AND (existing.proof IS NOT NULL OR (existing.purpose=p_purpose
        AND existing.offer_id IS NOT DISTINCT FROM p_offer_id)))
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
