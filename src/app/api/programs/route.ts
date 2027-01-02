import { changeCatalog } from "@/modules/institutions/catalog"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentUserContext } from "@/lib/user-context"

export async function GET(
  request: NextRequest
) {
  try {
    const profile = await getCurrentUserContext()
    if (!profile) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }

    const institutionId =
      request.nextUrl.searchParams.get("institution_id") || profile.institution_id
    const departmentId = request.nextUrl.searchParams.get("department_id")

    if (profile.isImpersonating || !profile.is_active) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    const supabase = await createSupabaseServerClient()

    let query = supabase
      .from("programs")
      .select(`
        *,
        department:department_id(
          id,
          name
        )
      `)

    if (institutionId) {
      query = query.eq(
        "institution_id",
        institutionId
      )
    }

    if (departmentId) {
      query = query.eq(
        "department_id",
        departmentId
      )
    }

    const { data, error } =
      await query.order("name")


    if (error) throw error

    return NextResponse.json(data)
  } catch (error) {
    console.error(
      "Programs fetch error:",
      error
    )

    return NextResponse.json(
      {
        error:
          "Internal server error",
      },
      { status: 500 }
    )
  }
}

export async function POST(request: Request) {
  return changeCatalog(request, "programs")
}
