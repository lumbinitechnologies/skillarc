import { changeCatalog } from "@/modules/institutions/catalog"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentUserContext } from "@/lib/user-context"

export async function GET(request: NextRequest) {
  const profile = await getCurrentUserContext()
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (profile.isImpersonating || !profile.is_active) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  const campus = request.nextUrl.searchParams.get("institution_id") || profile.institution_id
  if (!campus) return NextResponse.json([])
  const db = await createSupabaseServerClient()
  const { data, error } = await db.from("departments").select("*").eq("institution_id", campus).order("name")
  if (error) return NextResponse.json({ error: "Catalog unavailable" }, { status: 503 })
  return NextResponse.json(data)
}

export async function POST(request: Request) {
  return changeCatalog(request, "departments")
}
