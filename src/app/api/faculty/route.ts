import { createMember } from "@/modules/institutions/create-member"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { NextRequest, NextResponse } from "next/server"
import { ROLES } from "@/constants/roles"

export function POST(request: NextRequest) {
  return createMember(request, "faculty")
}

export async function GET(request: NextRequest) {
  try {
    const supabase = await createSupabaseServerClient()

    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    const institutionId = request.nextUrl.searchParams.get("institution_id")
    const departmentId = request.nextUrl.searchParams.get("department_id")

    const query = supabase
      .from("users")
      .select(`
        *,
        department:department_id(
          id,
          name
        )
      `)
      .in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD])

    if (institutionId) query.eq("institution_id", institutionId)
    if (departmentId) query.eq("department_id", departmentId)

    const { data = [], error } = await query.order("name")

    if (error) throw error

    // Load timetable builder permissions
    const { data: perm, error: permissionError } = await supabase
      .from("permissions")
      .select("id")
      .eq("name", "timetable_builder")
      .maybeSingle()
    if (permissionError) throw permissionError

    const { data: userPerms = [], error: grantError } = perm
      ? await supabase
          .from("user_permissions")
          .select("user_id")
          .eq("permission_id", perm.id)
      : { data: [], error: null }
    if (grantError) throw grantError

    const builderUserIds = new Set((userPerms || []).map(up => up.user_id))

    // Fetch employee IDs from staff table
    const facultyIds = (data || []).map((u) => u.id)
    const adminSupabase = createSupabaseAdminClient()
    const { data: staffRecords = [], error: staffError } = facultyIds.length
      ? await adminSupabase
          .from("staff")
          .select("id, employee_id")
          .in("id", facultyIds)
      : { data: [], error: null }
    if (staffError) throw staffError

    const staffMap = new Map((staffRecords || []).map((s) => [s.id, s.employee_id]))

    const mapped = (data || []).map((u) => ({
      ...u,
      is_timetable_builder: builderUserIds.has(u.id),
      employee_id: staffMap.get(u.id) ?? null,
    }))

    return NextResponse.json(mapped)
  } catch (error) {
    console.error("Faculty fetch error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}