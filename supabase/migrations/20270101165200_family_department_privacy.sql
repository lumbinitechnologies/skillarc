-- Validate both sides of a family link before applying the caller's authority.
-- Administrators can review or remove a valid link while either portal is inactive.
CREATE FUNCTION skillarc_private.family_relation_access(
  p_parent uuid, p_student uuid, p_admin_only boolean, p_require_active_members boolean DEFAULT false
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT
    FROM public.users AS actor
    JOIN public.users AS parent ON parent.id = p_parent AND parent.role = 'PARENT'
    JOIN public.institutions AS campus ON campus.id = parent.institution_id
      AND campus.organization_id = parent.organization_id
    JOIN public.users AS learner ON learner.id = p_student AND learner.role = 'STUDENT'
      AND learner.institution_id = campus.id
      AND learner.organization_id = campus.organization_id
    JOIN public.students AS placement ON placement.id = learner.id AND placement.institution_id = campus.id
    WHERE actor.id = (SELECT auth.uid()) AND actor.is_active IS TRUE
      AND (NOT p_require_active_members OR (parent.is_active IS TRUE AND learner.is_active IS TRUE))
      AND (
        actor.role = 'SUPER_ADMIN'
        OR (actor.role = 'ORG_ADMIN' AND actor.organization_id = campus.organization_id)
        OR (actor.institution_id = campus.id AND actor.organization_id = campus.organization_id AND (
          actor.role = 'INSTITUTION_ADMIN'
          OR (NOT p_admin_only AND parent.is_active IS TRUE AND learner.is_active IS TRUE AND CASE actor.role
            WHEN 'PARENT' THEN actor.id = parent.id
            WHEN 'STUDENT' THEN actor.id = learner.id
            WHEN 'HOD' THEN skillarc_private.hod_learner(learner.id, campus.id)
            WHEN 'PROGRAM_HEAD' THEN skillarc_private.head_student(learner.id)
            WHEN 'FACULTY' THEN skillarc_private.current_faculty_learner(learner.id)
            ELSE false
          END)
        ))
      )
  )
$$;
REVOKE ALL ON FUNCTION skillarc_private.family_relation_access(uuid, uuid, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION skillarc_private.family_relation_access(uuid, uuid, boolean, boolean) TO authenticated;

ALTER POLICY parent_student_relations_read_scoped ON public.parent_student_relations
  USING (skillarc_private.family_relation_access(parent_id, student_id, false));
ALTER POLICY parent_student_relations_manage_scoped ON public.parent_student_relations
  USING (skillarc_private.family_relation_access(parent_id, student_id, true))
  WITH CHECK (skillarc_private.family_relation_access(parent_id, student_id, true, true));

CREATE OR REPLACE FUNCTION public.user_is_linked_student(p_student_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT public.current_user_role() = 'PARENT' AND EXISTS (
    SELECT
    FROM public.parent_student_relations AS relation
    WHERE relation.parent_id = (SELECT auth.uid())
      AND relation.student_id = p_student_id
      AND skillarc_private.family_relation_access(relation.parent_id, relation.student_id, false)
  )
$$;

ALTER POLICY complaints_select_scoped ON public.complaints
  USING (
    (student_id = (SELECT auth.uid()) AND public.current_user_role() = 'STUDENT')
    OR public.current_user_role() = 'SUPER_ADMIN'
    OR (public.current_user_role() IN ('ORG_ADMIN', 'INSTITUTION_ADMIN')
      AND public.user_is_in_current_tenant(student_id))
    OR (public.current_user_role() = 'HOD' AND public.user_is_in_current_tenant(student_id)
      AND skillarc_private.hod_learner(student_id, public.current_user_institution_id()))
  );

ALTER POLICY user_permissions_read_scoped ON public.user_permissions
  USING (
    (user_id = (SELECT auth.uid()) AND public.current_user_role() IS NOT NULL)
    OR (public.user_is_in_current_tenant(user_id) AND CASE public.current_user_role()
      WHEN 'SUPER_ADMIN' THEN true
      WHEN 'ORG_ADMIN' THEN true
      WHEN 'INSTITUTION_ADMIN' THEN true
      WHEN 'HOD' THEN EXISTS (
        SELECT FROM public.users AS target
        WHERE target.id = user_permissions.user_id AND target.role IN ('STUDENT', 'HOD', 'FACULTY', 'PROGRAM_HEAD')
      )
      WHEN 'PROGRAM_HEAD' THEN skillarc_private.head_profile(user_id)
      ELSE false
    END)
  );
