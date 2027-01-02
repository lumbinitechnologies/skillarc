-- One serialized placement per learner. Existing accepted offers remain usable
-- when admissions are closed; the existing enrolment trigger allocates capacity.
ALTER TABLE public.student_placement_events DROP CONSTRAINT student_placement_events_action_check;
ALTER TABLE public.student_placement_events ADD CONSTRAINT student_placement_events_action_check
  CHECK (action IN ('TRANSFER','WITHDRAW','REENTRY'));
ALTER TABLE public.student_placement_events ADD CONSTRAINT student_placement_reentry_reason_check
  CHECK (action <> 'REENTRY' OR (reason IS NOT NULL AND length(btrim(reason)) BETWEEN 1 AND 1000));

-- The public entry point owns serialization and validation. Only the owner can
-- execute the implementation, so the service role cannot bypass the wrapper.
ALTER FUNCTION public.admissions_convert_to_enrolment(uuid,uuid,jsonb) SET SCHEMA skillarc_private;
ALTER FUNCTION skillarc_private.admissions_convert_to_enrolment(uuid,uuid,jsonb) RENAME TO admissions_convert_unchecked;
REVOKE ALL ON FUNCTION skillarc_private.admissions_convert_unchecked(uuid,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.admissions_convert_to_enrolment(p_application_id uuid,p_actor_id uuid,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor public.users%ROWTYPE;
  app public.admissions_applications%ROWTYPE;
  locked_app public.admissions_applications%ROWTYPE;
  identity_row public.users%ROWTYPE;
  learner public.students%ROWTYPE;
  existing public.enrolments%ROWTYPE;
  legacy_withdrawal public.enrolments%ROWTYPE;
  output jsonb;
  identity_count integer;
  zone text;
  moment timestamptz;
  effective date;
  prior jsonb;
  current_state jsonb;
BEGIN
  SELECT * INTO actor FROM public.users WHERE id=p_actor_id FOR SHARE;
  IF actor.id IS NULL OR NOT COALESCE(actor.is_active,false)
    OR actor.role NOT IN ('SUPER_ADMIN','ORG_ADMIN','INSTITUTION_ADMIN') THEN
    RAISE EXCEPTION 'Enrolment conversion is not authorized' USING ERRCODE='42501';
  END IF;
  -- Read only to choose the identity lock. Recheck after obtaining the row lock.
  SELECT * INTO app FROM public.admissions_applications WHERE id=p_application_id;
  IF app.id IS NULL THEN RAISE EXCEPTION 'Application not found' USING ERRCODE='P0002'; END IF;
  IF (actor.role='INSTITUTION_ADMIN' AND actor.institution_id IS DISTINCT FROM app.institution_id)
    OR (actor.role='ORG_ADMIN' AND NOT EXISTS (SELECT FROM public.institutions i
      WHERE i.id=app.institution_id AND i.organization_id=actor.organization_id)) THEN
    RAISE EXCEPTION 'Application is outside the actor institution' USING ERRCODE='42501';
  END IF;
  IF nullif(btrim(app.email),'') IS NULL THEN
    RAISE EXCEPTION 'A verified application identity is required' USING ERRCODE='23514';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'admission-identity:' || app.institution_id::text || ':' || lower(btrim(app.email)), 0));
  SELECT * INTO locked_app FROM public.admissions_applications WHERE id=p_application_id FOR UPDATE;
  IF locked_app.institution_id IS DISTINCT FROM app.institution_id
    OR lower(btrim(locked_app.email)) IS DISTINCT FROM lower(btrim(app.email)) THEN
    RAISE EXCEPTION 'Application identity changed; retry' USING ERRCODE='40001';
  END IF;
  app := locked_app;
  SELECT * INTO existing FROM public.enrolments WHERE source_application_id=app.id FOR UPDATE;
  IF existing.id IS NOT NULL THEN
    RETURN jsonb_build_object('enrolment',to_jsonb(existing),'idempotent',true);
  END IF;
  IF app.status <> 'OFFER_ACCEPTED' THEN
    RAISE EXCEPTION 'Only an OFFER_ACCEPTED application can be enrolled' USING ERRCODE='22023';
  END IF;

  SELECT count(*) INTO identity_count FROM public.users u
    WHERE u.institution_id=app.institution_id AND lower(btrim(u.email))=lower(btrim(app.email));
  IF identity_count>1 THEN RAISE EXCEPTION 'Multiple student matches exist for this email' USING ERRCODE='23505'; END IF;
  SELECT * INTO identity_row FROM public.users u
    WHERE u.institution_id=app.institution_id AND lower(btrim(u.email))=lower(btrim(app.email));
  IF app.student_id IS NOT NULL AND app.student_id IS DISTINCT FROM identity_row.id THEN
    RAISE EXCEPTION 'Application identity does not match the student' USING ERRCODE='23514';
  END IF;
  IF identity_row.id IS NOT NULL THEN
    -- Match the placement transition's student/user lock before enrolments.
    SELECT s.* INTO learner FROM public.students s JOIN public.users u ON u.id=s.id
      WHERE s.id=identity_row.id FOR UPDATE OF s,u;
    IF NOT FOUND THEN
      SELECT * INTO identity_row FROM public.users WHERE id=identity_row.id FOR UPDATE;
    ELSE
      SELECT * INTO identity_row FROM public.users WHERE id=identity_row.id;
    END IF;
    IF identity_row.role IS DISTINCT FROM 'STUDENT' OR NOT COALESCE(identity_row.is_active,false)
      OR identity_row.institution_id IS DISTINCT FROM app.institution_id
      OR lower(btrim(identity_row.email)) IS DISTINCT FROM lower(btrim(app.email))
      OR NOT EXISTS (SELECT FROM public.institutions i WHERE i.id=app.institution_id
        AND i.organization_id=identity_row.organization_id)
      OR (learner.id IS NOT NULL AND learner.institution_id IS DISTINCT FROM app.institution_id) THEN
      RAISE EXCEPTION 'Application identity is not an active student at this campus' USING ERRCODE='23514';
    END IF;
    PERFORM 1 FROM public.enrolments e WHERE e.student_id=identity_row.id ORDER BY e.id FOR UPDATE;
    -- Older deployments did not record a student-wide withdrawal marker.
    -- Accept only one unambiguous withdrawn qualification matching the
    -- unchanged placement. Never create a retroactive withdrawal event.
    IF learner.id IS NOT NULL AND learner.withdrawn_on IS NULL AND learner.placement_revision=0 AND
      (SELECT count(*) FROM public.enrolments e WHERE e.student_id=learner.id)=1 THEN
      SELECT * INTO legacy_withdrawal FROM public.enrolments e
        WHERE e.student_id=learner.id AND e.institution_id=app.institution_id AND e.status='WITHDRAWN'
          AND e.program_id=learner.program_id
          AND (learner.section_id IS NULL OR learner.section_id=e.section_id);
    END IF;
    IF EXISTS (SELECT FROM public.enrolments e WHERE e.student_id=identity_row.id
        AND e.status IN ('ENROLLED','ACTIVE','ON_LEAVE'))
      OR (learner.id IS NOT NULL AND learner.withdrawn_on IS NULL AND learner.section_id IS NOT NULL
        AND legacy_withdrawal.id IS NULL) THEN
      RAISE EXCEPTION 'Existing qualification requires review before another enrolment' USING ERRCODE='23514';
    END IF;
    IF learner.id IS NOT NULL AND learner.withdrawn_on IS NULL AND legacy_withdrawal.id IS NULL AND EXISTS (
      SELECT FROM public.enrolments e WHERE e.student_id=learner.id) THEN
      RAISE EXCEPTION 'Existing placement requires review before another enrolment' USING ERRCODE='23514';
    END IF;
  ELSE
    -- Use the application's campus organization even for a super administrator.
    -- Creation rolls back with the whole conversion if any later check fails.
    INSERT INTO public.users(id,institution_id,organization_id,name,email,role,is_active)
      SELECT gen_random_uuid(),i.id,i.organization_id,btrim(app.first_name||' '||app.last_name),
        lower(btrim(app.email)),'STUDENT',true
      FROM public.institutions i WHERE i.id=app.institution_id RETURNING * INTO identity_row;
    IF identity_row.id IS NULL THEN
      RAISE EXCEPTION 'Application campus not found' USING ERRCODE='23514';
    END IF;
  END IF;
  -- Link only after the student row exists. The application foreign key
  -- references students rather than users. Placement and all provisional
  -- rows still commit or roll back with the accepted conversion.
  IF learner.id IS NULL THEN
    INSERT INTO public.students(id,institution_id) VALUES(identity_row.id,app.institution_id);
  END IF;
  UPDATE public.admissions_applications SET student_id=identity_row.id WHERE id=app.id;

  IF learner.id IS NOT NULL AND (learner.withdrawn_on IS NOT NULL OR legacy_withdrawal.id IS NOT NULL) THEN
    SELECT academic_time_zone INTO zone FROM public.institutions WHERE id=app.institution_id;
    IF zone IS NULL OR NOT EXISTS (SELECT FROM pg_catalog.pg_timezone_names WHERE name=zone) THEN
      RAISE EXCEPTION 'Configure the campus time zone first' USING ERRCODE='23514';
    END IF;
    moment := clock_timestamp();
    effective := (moment AT TIME ZONE zone)::date;
    prior := jsonb_build_object('section_id',coalesce(learner.section_id,legacy_withdrawal.section_id),
      'program_id',learner.program_id,
      'semester',learner.semester,'status','WITHDRAWN','started_at',legacy_withdrawal.started_at,
      'ended_at',coalesce(learner.withdrawn_on,legacy_withdrawal.ended_at),
      'trainer_id',NULL,'intake_id',learner.intake_id,'units','[]'::jsonb);
  END IF;
  output := skillarc_private.admissions_convert_unchecked(p_application_id,p_actor_id,p_payload);
  IF prior IS NOT NULL THEN
    UPDATE public.students SET withdrawn_on=NULL, placement_revision=placement_revision+1
      WHERE id=learner.id RETURNING * INTO learner;
    SELECT * INTO existing FROM public.enrolments WHERE source_application_id=app.id;
    current_state := jsonb_build_object('section_id',learner.section_id,'program_id',learner.program_id,
      'semester',learner.semester,'status',existing.status,'started_at',existing.started_at,
      'ended_at',existing.ended_at,'trainer_id',existing.trainer_id,'intake_id',learner.intake_id,
      'units',coalesce((SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM public.enrolment_units u
        WHERE u.enrolment_id=existing.id),'[]'::jsonb));
    INSERT INTO public.student_placement_events(student_id,institution_id,actor_id,enrolment_id,action,
      revision,request_id,reason,effective_on,created_at,previous_state,resulting_state)
    VALUES(learner.id,app.institution_id,p_actor_id,existing.id,'REENTRY',learner.placement_revision,
      app.id,'Accepted admission after withdrawal',effective,moment,prior,current_state);
    INSERT INTO public.audit_logs(user_id,action,entity_type,entity_id,metadata,created_at)
    VALUES(p_actor_id,'STUDENT_REENTRY','STUDENT',learner.id,jsonb_build_object(
      'institution_id',app.institution_id,'application_id',app.id,'enrolment_id',existing.id,
      'effective_on',effective,'revision',learner.placement_revision),moment AT TIME ZONE 'UTC');
  END IF;
  RETURN output;
END $$;
REVOKE ALL ON FUNCTION public.admissions_convert_to_enrolment(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admissions_convert_to_enrolment(uuid,uuid,jsonb) TO service_role;
