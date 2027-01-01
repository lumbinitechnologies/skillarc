import { createMember } from "@/modules/institutions/create-member"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentUserContext } from "@/lib/user-context"
import { NextRequest, NextResponse } from "next/server"
import { ROLES } from "@/constants/roles"

export function POST(request: NextRequest) {
  return createMember(request, "parents")
}

type DirectoryParent = {
  id: string
  name: string | null
  email: string | null
  phone: string | null
  institution_id: string
  organization_id: string
  is_active: boolean | null
  campus: { organization_id: string }
  links: Array<{
    id: string
    relationship: string | null
    student: {
      id: string
      name: string | null
      placement: { registration_number: string | null }
    }
  }>
}

export async function GET(request: NextRequest) {
  try {
    const profile = await getCurrentUserContext()
    if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    if (!profile.is_active || profile.isImpersonating) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const { searchParams } = request.nextUrl
    const institutionId = searchParams.get("institution_id")
    const departmentId = searchParams.get("department_id")
    const canListCampus = profile.role === ROLES.SUPER_ADMIN || profile.role === ROLES.ORG_ADMIN ||
      profile.role === ROLES.INSTITUTION_ADMIN
    const requiresLink = Boolean(departmentId) || (!canListCampus && profile.role !== ROLES.PARENT)
    const supabase = await createSupabaseServerClient()

    // Keep the whole expansion under the caller's row policies. A department
    // filter applies to both the returned parent and its expanded children.
    const query = supabase.from("users").select(`
      id, name, email, phone, institution_id, organization_id, is_active,
      campus:institutions!users_institution_id_fkey!inner(organization_id),
      links:parent_student_relations!parent_student_relations_parent_id_fkey${requiresLink ? "!inner" : ""}(
        id, relationship,
        student:users!parent_student_relations_student_id_fkey!inner(
          id, name,
          placement:students!students_id_fkey!inner(
            registration_number${departmentId ? ", program:programs!students_program_id_fkey!inner(department_id)" : ""}
          )
        )
      )
    `).eq("role", ROLES.PARENT)

    if (profile.role !== ROLES.SUPER_ADMIN && profile.role !== ROLES.ORG_ADMIN) {
      if (!profile.institution_id) return NextResponse.json([])
      query.eq("institution_id", profile.institution_id)
    }
    if (institutionId) query.eq("institution_id", institutionId)
    if (departmentId) query.eq("links.student.placement.program.department_id", departmentId)
    if (!canListCampus) query.eq("is_active", true)
    if (profile.role === ROLES.PARENT) query.eq("id", profile.id)

    const { data: parents, error } = await query.order("name").overrideTypes<DirectoryParent[], { merge: false }>()
    if (error) throw error

    const parentList = (parents ?? []).flatMap(({ campus, links, ...parent }) => {
      if (campus.organization_id !== parent.organization_id) return []
      return [{
        ...parent,
        students: links.map(({ student, id, relationship }) => ({
          id: student.id,
          name: student.name || "Unknown",
          registration_number: student.placement.registration_number || "",
          relationship,
          relationId: id,
        })),
      }]
    })

    return NextResponse.json(parentList)
  } catch (error) {
    console.error("Parent fetch error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
