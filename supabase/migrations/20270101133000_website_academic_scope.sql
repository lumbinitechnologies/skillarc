-- Use the live department relationship for indirect HOD checks, as for subject rows.
-- Every targeted section must also match the subject's campus and program.
CREATE OR REPLACE FUNCTION public.current_user_can_manage_subject(
  p_subject_id uuid,
  p_section_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS actor
    JOIN public.subjects AS subject ON subject.id = p_subject_id
    WHERE actor.id = (SELECT auth.uid())
      AND actor.is_active IS TRUE
      AND (
        actor.role = 'SUPER_ADMIN'
        OR (actor.role = 'ORG_ADMIN' AND EXISTS (
          SELECT 1 FROM public.institutions AS institution
          WHERE institution.id = subject.institution_id
            AND institution.organization_id = actor.organization_id
        ))
        OR (actor.role IN ('INSTITUTION_ADMIN', 'TEACHER')
          AND actor.institution_id = subject.institution_id)
        OR (actor.role = 'HOD'
          AND skillarc_private.hod_program(subject.program_id, subject.institution_id)
          AND (p_section_id IS NULL OR EXISTS (
            SELECT FROM public.sections AS target
            WHERE target.id = p_section_id
              AND target.institution_id = subject.institution_id
              AND target.program_id = subject.program_id
          )))
        OR (actor.role = 'PROGRAM_HEAD' AND skillarc_private.head_subject(subject.id, p_section_id))
        OR (actor.role = 'FACULTY' AND EXISTS (
          SELECT 1 FROM public.faculty_subjects AS assignment
          WHERE assignment.faculty_id = actor.id
            AND assignment.subject_id = subject.id
            AND assignment.institution_id = subject.institution_id
            AND (p_section_id IS NULL OR assignment.section_id IS NULL OR assignment.section_id = p_section_id)
        ))
      )
  );
$$;

CREATE OR REPLACE FUNCTION public.current_user_can_manage_assignment(
  p_subject_id uuid,
  p_section_ids uuid[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE
    WHEN NOT public.current_user_can_manage_subject(p_subject_id) THEN false
    WHEN public.current_user_role() IN ('HOD', 'PROGRAM_HEAD') THEN
      NOT EXISTS (SELECT FROM unnest(coalesce(p_section_ids, ARRAY[]::uuid[])) AS target(section_id)
        WHERE target.section_id IS NULL
          OR NOT public.current_user_can_manage_subject(p_subject_id, target.section_id))
    WHEN public.current_user_role() <> 'FACULTY' THEN
      NOT EXISTS (
        SELECT 1
        FROM unnest(coalesce(p_section_ids, ARRAY[]::uuid[])) AS target(section_id)
        WHERE NOT EXISTS (
          SELECT 1
          FROM public.sections AS section
          JOIN public.subjects AS subject ON subject.id = p_subject_id
          WHERE section.id = target.section_id
            AND section.institution_id = subject.institution_id
        )
      )
    ELSE
      cardinality(coalesce(p_section_ids, ARRAY[]::uuid[])) > 0
      AND NOT EXISTS (
        SELECT 1
        FROM unnest(p_section_ids) AS target(section_id)
        WHERE NOT EXISTS (
          SELECT 1
          FROM public.faculty_subjects AS assignment
          WHERE assignment.faculty_id = (SELECT auth.uid())
            AND assignment.subject_id = p_subject_id
            AND assignment.institution_id = public.current_user_institution_id()
            AND (assignment.section_id IS NULL OR assignment.section_id = target.section_id)
        )
      )
  END;
$$;
