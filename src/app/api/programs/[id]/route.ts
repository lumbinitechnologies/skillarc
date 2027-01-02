import { changeCatalog } from "@/modules/institutions/catalog"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params

    const supabase = await createSupabaseServerClient()

    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (!user) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      )
    }

    const { data, error } = await supabase
      .from("programs")
      .select(`
        *,
        department:department_id(
          id,
          name
        )
      `)
      .eq("id", id)
      .maybeSingle()

    if (error) throw error
    if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 })
    return NextResponse.json(data)
  } catch (error) {
    console.error("Program fetch error:", error)

    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    )
  }
}

type Route = { params: Promise<{ id: string }> }

export async function PUT(request: Request, { params }: Route) {
  return changeCatalog(request, "programs", (await params).id)
}

export async function DELETE(request: Request, { params }: Route) {
  return changeCatalog(request, "programs", (await params).id)
}
