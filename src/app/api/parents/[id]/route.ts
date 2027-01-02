import { NextRequest, NextResponse } from "next/server"
import { ROLES } from "@/constants/roles"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const admin = createSupabaseAdminClient()

    const profile = await getCurrentUserContext()
    if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    if (!profile.is_active || profile.isImpersonating || !profile.institution_id || profile.role !== ROLES.INSTITUTION_ADMIN) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const body = await request.json()
    const { name, phone } = body

    const update: Record<string, string | null> = {}
    if (name !== undefined) update.name = name
    if (phone !== undefined) update.phone = phone || null

    const { data: parent, error } = await admin
      .from("users")
      .update(update)
      .eq("id", id)
      .eq("role", ROLES.PARENT)
      .eq("institution_id", profile.institution_id)
      .eq("organization_id", profile.organization_id ?? "")
      .select()
      .single()

    if (error) throw error

    return NextResponse.json(parent)
  } catch (error) {
    console.error("Parent update error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

async function changeAccess(request: NextRequest, id: string, suspend = false) {
  const profile = await getCurrentUserContext()
  if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!profile.is_active || profile.isImpersonating || !profile.institution_id ||
      profile.role !== ROLES.INSTITUTION_ADMIN || request.headers.get("sec-fetch-site") === "cross-site") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const body = await request.json().catch(() => null)
  const active = suspend ? false : body?.active
  if (typeof active !== "boolean" || !Number.isSafeInteger(body?.revision) || body.revision < 1)
    return NextResponse.json({ error: "Reload the parent record and confirm the access change." }, { status: 400 })

  const { data, error } = await createSupabaseAdminClient().rpc("set_parent_access", {
    p_actor: profile.id, p_parent: id, p_revision: body.revision, p_active: active,
  })
  if (!error) return NextResponse.json(data)
  if (error.code === "42501") return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  if (error.code === "P0002") return NextResponse.json({ error: "Parent not found" }, { status: 404 })
  if (error.code === "23505") return NextResponse.json({ error: "Parent access changed. Reload and review it." }, { status: 409 })
  if (error.code === "23514") return NextResponse.json({ error: "Parent identity needs review before access can be restored." }, { status: 409 })
  return NextResponse.json({ error: "Unable to confirm parent access. Reload the record before retrying." }, { status: 503 })
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return changeAccess(request, (await params).id)
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return changeAccess(request, (await params).id, true)
}
