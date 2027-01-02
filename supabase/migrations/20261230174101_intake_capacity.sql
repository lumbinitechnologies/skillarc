-- Confirmed enrolments consume capacity. Application and offer state never
-- reserve a seat. A withdrawal changes occupancy without changing admissions.
ALTER TABLE public.intakes
  ADD COLUMN capacity integer CHECK (capacity > 0),
  ADD COLUMN admissions_open boolean NOT NULL DEFAULT true,
  ADD COLUMN confirmed_count integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT intake_seats_valid CHECK (confirmed_count >= 0 AND
    (capacity IS NULL OR confirmed_count <= capacity));

UPDATE public.intakes AS i SET confirmed_count = used.seats
FROM (
  SELECT intake_id, count(*)::int AS seats FROM public.enrolments
  WHERE intake_id IS NOT NULL AND status NOT IN ('WITHDRAWN','DISCONTINUED')
  GROUP BY intake_id
) AS used WHERE i.id = used.intake_id;

ALTER TABLE public.intakes ADD CONSTRAINT intake_date_order CHECK (end_date > start_date) NOT VALID;

CREATE FUNCTION skillarc_private.intake_admin(campus uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.users u
    JOIN public.institutions i ON i.id = u.institution_id AND i.organization_id = u.organization_id
    JOIN public.organizations o ON o.id = i.organization_id
    WHERE u.id = auth.uid() AND u.role = 'INSTITUTION_ADMIN' AND u.is_active
      AND i.id = campus AND 'intake_cohorts' = ANY(o.features)
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.intake_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.intake_admin(uuid) TO authenticated;
REVOKE ALL ON public.intakes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT (institution_id,name,start_date,end_date,capacity,admissions_open),
  UPDATE (capacity,admissions_open) ON public.intakes TO authenticated;
CREATE POLICY intake_create ON public.intakes FOR INSERT TO authenticated
  WITH CHECK (skillarc_private.intake_admin(institution_id) AND length(btrim(name)) > 0);
CREATE POLICY intake_change ON public.intakes FOR UPDATE TO authenticated
  USING (skillarc_private.intake_admin(institution_id))
  WITH CHECK (skillarc_private.intake_admin(institution_id));

-- AFTER is deliberate. An INSERT ... ON CONFLICT DO NOTHING must not take
-- another seat. Atomic conditional updates serialize two attempts at the last
-- seat and roll back the whole conversion on failure, including its invoices.
CREATE FUNCTION skillarc_private.sync_intake_seats() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  previous uuid;
  target uuid;
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.status NOT IN ('WITHDRAWN','DISCONTINUED') THEN
    previous := OLD.intake_id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.status NOT IN ('WITHDRAWN','DISCONTINUED') THEN
    target := NEW.intake_id;
  END IF;
  IF previous IS NOT DISTINCT FROM target THEN
    IF target IS NOT NULL AND OLD.institution_id IS DISTINCT FROM NEW.institution_id THEN
      RAISE EXCEPTION 'Intake must belong to the institution' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  IF previous IS NOT NULL AND target IS NOT NULL THEN
    PERFORM 1 FROM public.intakes WHERE id IN (previous,target) ORDER BY id FOR NO KEY UPDATE;
  END IF;
  IF previous IS NOT NULL THEN
    UPDATE public.intakes SET confirmed_count = confirmed_count - 1 WHERE id = previous;
  END IF;
  IF target IS NOT NULL THEN
    UPDATE public.intakes SET confirmed_count = confirmed_count + 1
      WHERE id = target AND institution_id = NEW.institution_id
        AND (capacity IS NULL OR confirmed_count < capacity);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No seat is available for this intake' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.sync_intake_seats() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER enrolment_intake_seats
  AFTER INSERT OR UPDATE OF status, intake_id, institution_id OR DELETE ON public.enrolments
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.sync_intake_seats();

-- Recheck the intake in the same transaction as a new submission. A stale
-- application form cannot bypass a closure or use another campus's intake.
CREATE FUNCTION skillarc_private.check_intake_application() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.intake_id IS NOT NULL THEN
    PERFORM 1 FROM public.intakes i JOIN public.institutions c ON c.id = i.institution_id
      WHERE i.id = NEW.intake_id AND i.institution_id = NEW.institution_id AND i.admissions_open
        AND i.end_date >= (now() AT TIME ZONE coalesce(c.academic_time_zone, 'UTC'))::date
        AND (i.capacity IS NULL OR i.confirmed_count < i.capacity) FOR SHARE OF i;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Intake is closed or full' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.check_intake_application() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER application_intake_open BEFORE INSERT ON public.admissions_applications
  FOR EACH ROW EXECUTE FUNCTION skillarc_private.check_intake_application();


-- The conversion transaction creates PLANNED units before the final status
-- transition. Activate just this confirmed package. Existing date checks still
-- withhold access outside the course and unit windows.
CREATE FUNCTION skillarc_private.confirm_admission_units() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.enrolment_units u SET status = 'ACTIVE'
    FROM public.enrolments e
    WHERE e.source_application_id = NEW.id AND e.institution_id = NEW.institution_id
      AND e.student_id = NEW.student_id AND e.intake_id = NEW.intake_id AND e.program_id = NEW.program_id
      AND e.status IN ('ENROLLED','ACTIVE') AND u.enrolment_id = e.id AND u.status = 'PLANNED';
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION skillarc_private.confirm_admission_units() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER admission_confirmed_units AFTER UPDATE OF status ON public.admissions_applications
  FOR EACH ROW WHEN (OLD.status = 'OFFER_ACCEPTED' AND NEW.status = 'ENROLLED')
  EXECUTE FUNCTION skillarc_private.confirm_admission_units();
