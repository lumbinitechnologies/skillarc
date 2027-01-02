import { changeCatalog } from "@/modules/institutions/catalog"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentUserContext } from "@/lib/user-context"

export async function GET(request: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient()

    const profile = await getCurrentUserContext()
    if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    if (profile.isImpersonating || !profile.is_active) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const departmentId = request.nextUrl.searchParams.get("department_id")

    let query = supabase
      .from("subjects")
      .select(`
        *,
        program:program_id(
          id, name,
          department:department_id(id, name)
        )
      `)
      .eq("institution_id", profile?.institution_id)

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

    const { data, error } = await query.order("semester").order("name")

    if (error) throw error

    return NextResponse.json(data)
  } catch (error) {
    console.error("Subjects fetch error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function POST(request: Request) {
  return changeCatalog(request, "subjects")
}
