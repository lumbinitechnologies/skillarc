import { createMember } from "@/modules/institutions/create-member"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentUserContext } from "@/lib/user-context"
import { NextRequest, NextResponse } from "next/server"
import { getParentDirectory } from "@/modules/parents/services/parent-directory"

export function POST(request: NextRequest) {
  return createMember(request, "parents")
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
    const supabase = await createSupabaseServerClient()
    return NextResponse.json(await getParentDirectory(supabase, profile, institutionId, departmentId))
  } catch (error) {
    console.error("Parent fetch error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
