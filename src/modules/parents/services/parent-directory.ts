import { ROLES } from "@/constants/roles"
import type { createSupabaseServerClient } from "@/lib/supabase-server"
import type { UserContext } from "@/lib/user-context"

type DirectoryParent = {
  id: string
  name: string | null
  email: string | null
  phone: string | null
  institution_id: string
  organization_id: string
  is_active: boolean | null
  membership_revision: number
  campus: { organization_id: string }
  links: Array<{
    id: string
    relationship: string | null
    student: {
      id: string
      name: string | null
      placement: {
        registration_number: string | null
        program_id: string | null
        section_id: string | null
        program: { department_id: string | null } | null
      }
    }
  }>
}

export async function getParentDirectory(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  profile: UserContext,
  institutionId: string | null,
  departmentId: string | null = null,
) {
  const canListCampus = profile.role === ROLES.SUPER_ADMIN || profile.role === ROLES.ORG_ADMIN ||
    profile.role === ROLES.INSTITUTION_ADMIN
  const requiresLink = Boolean(departmentId) || (!canListCampus && profile.role !== ROLES.PARENT)

  // Keep the whole expansion under the caller's row policies. A department
  // filter applies to both the returned parent and its expanded children.
  const query = supabase.from("users").select(`
    id, name, email, phone, institution_id, organization_id, is_active, membership_revision,
    campus:institutions!users_institution_id_fkey!inner(organization_id),
    links:parent_student_relations!parent_student_relations_parent_id_fkey${requiresLink ? "!inner" : ""}(
      id, relationship,
      student:users!parent_student_relations_student_id_fkey!inner(
        id, name,
        placement:students!students_id_fkey!inner(
          registration_number, section_id, program_id,
          program:programs!students_program_id_fkey${departmentId ? "!inner" : ""}(department_id)
        )
      )
    )
  `).eq("role", ROLES.PARENT)

  if (profile.role !== ROLES.SUPER_ADMIN && profile.role !== ROLES.ORG_ADMIN) {
    if (!profile.institution_id) return []
    query.eq("institution_id", profile.institution_id)
  }
  if (institutionId) query.eq("institution_id", institutionId)
  if (departmentId) query.eq("links.student.placement.program.department_id", departmentId)
  if (!canListCampus) query.eq("is_active", true)
  if (profile.role === ROLES.PARENT) query.eq("id", profile.id)

  const { data: parents, error } = await query.order("name").overrideTypes<DirectoryParent[], { merge: false }>()
  if (error) throw error

  return (parents ?? []).flatMap(({ campus, links, ...parent }) => {
    if (campus.organization_id !== parent.organization_id) return []
    const students = links.map(({ student, id, relationship }) => ({
      id: student.id,
      name: student.name || "Unknown",
      registration_number: student.placement.registration_number || "",
      relationship,
      relationId: id,
    }))
    const ids = (values: Array<string | null | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value)))]
    const placements = links.map(({ student }) => student.placement)
    return [{
      ...parent,
      name: parent.name ?? "",
      email: parent.email ?? "",
      students,
      ...(canListCampus && {
        _departmentIds: ids(placements.map(placement => placement.program?.department_id)),
        _programIds: ids(placements.map(placement => placement.program_id)),
        _sectionIds: ids(placements.map(placement => placement.section_id)),
      }),
    }]
  })
}
