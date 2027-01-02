-- The placement and its program establish a learner's department. The
-- profile copy is a display cache and never grants roster or search access.
CREATE FUNCTION skillarc_private.hod_learner(p_student uuid,p_campus uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS (SELECT FROM public.students s WHERE s.id=p_student AND s.institution_id=p_campus
    AND skillarc_private.hod_program(s.program_id,s.institution_id))
$$;
REVOKE ALL ON FUNCTION skillarc_private.hod_learner(uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION skillarc_private.hod_learner(uuid,uuid) TO authenticated;

DROP POLICY hod_profiles ON public.users;
CREATE POLICY hod_profiles ON public.users AS RESTRICTIVE TO authenticated USING (
  public.current_user_role()<>'HOD' OR id=(SELECT auth.uid())
  OR (institution_id=public.current_user_institution_id() AND CASE WHEN role='STUDENT'
    THEN skillarc_private.hod_learner(id,institution_id)
    ELSE department_id=(SELECT skillarc_private.hod_department()) END)
);

CREATE FUNCTION skillarc_private.sync_program_student_departments() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.users u SET department_id=NEW.department_id
  FROM public.students s
  WHERE s.program_id=NEW.id AND s.institution_id=NEW.institution_id
    AND u.id=s.id AND u.institution_id=s.institution_id AND u.role='STUDENT'
    AND u.department_id IS DISTINCT FROM NEW.department_id;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION skillarc_private.sync_program_student_departments() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER sync_program_student_departments AFTER UPDATE OF department_id ON public.programs
  FOR EACH ROW WHEN (OLD.department_id IS DISTINCT FROM NEW.department_id)
  EXECUTE FUNCTION skillarc_private.sync_program_student_departments();

UPDATE public.users u SET department_id=placement.department_id
FROM (SELECT s.id,s.institution_id,p.department_id
  FROM public.students s LEFT JOIN public.programs p ON p.id=s.program_id AND p.institution_id=s.institution_id
) placement
WHERE u.id=placement.id AND u.institution_id=placement.institution_id AND u.role='STUDENT'
  AND u.department_id IS DISTINCT FROM placement.department_id;
