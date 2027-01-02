import { changeCatalog } from "@/modules/institutions/catalog"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentUserContext } from "@/lib/user-context"

export async function GET(request: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient()

    const userProfile = await getCurrentUserContext()
    if (!userProfile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const institutionId = request.nextUrl.searchParams.get("institution_id")
    if (userProfile.isImpersonating || !userProfile.is_active) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const departmentId = request.nextUrl.searchParams.get("department_id")

    let query = supabase
      .from("sections")
      .select(`
        *,
        faculty_advisor:faculty_advisor_id(
          id,
          name,
          email
        ),
        program:program_id(
          id,
          name
        )
      `)

    if (institutionId) {
      query = query.eq("institution_id", institutionId)
    } else if (userProfile?.institution_id) {
      query = query.eq("institution_id", userProfile.institution_id)
    }

    if (departmentId) {
      const { data: deptPrograms } = await supabase
        .from("programs")
        .select("id")
        .eq("department_id", departmentId)

      const programIds = (deptPrograms ?? []).map((p) => p.id)

      if (programIds.length > 0) {
        query = query.in("program_id", programIds)
      } else {
        return NextResponse.json([])
      }
    }

    const { data: sections, error } = await query.order("semester").order("name")

    if (error) throw error

    return NextResponse.json(sections)
  } catch (error) {
    console.error("Sections fetch error:", error)
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    )
  }
}

export async function POST(request: Request) {
  return changeCatalog(request, "sections")
}
