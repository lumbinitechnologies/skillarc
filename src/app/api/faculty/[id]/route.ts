import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { NextRequest, NextResponse } from "next/server"
import { ROLES } from "@/constants/roles"
import { getCurrentUserContext } from "@/lib/user-context"

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const profile = await getCurrentUserContext()
    if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

    if (!profile.is_active || profile.isImpersonating || !profile.institution_id || profile.role !== ROLES.INSTITUTION_ADMIN) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }

    const body = await request.json()
    if (!Number.isSafeInteger(body?.revision) || body.revision < 1 || body.revision > 2147483647) {
      return NextResponse.json({ error: "Refresh the staff list and review this member again." }, { status: 400 })
    }
    const { revision, ...changes } = body
    const { data: faculty, error } = await createSupabaseAdminClient().rpc("update_staff_profile", {
      p_actor: profile.id, p_target: id, p_revision: revision, p_changes: changes,
    })
    if (error?.code === "42501") return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    if (error?.code === "P0002") return NextResponse.json({ error: "Faculty member not found or access denied" }, { status: 404 })
    if (error?.code === "23505" && error.message === "Staff profile changed") return NextResponse.json({ error: "This staff member has changed. Reload and review before saving." }, { status: 409 })
    if (error) return NextResponse.json({ error: error.message || "Failed to update faculty" }, { status: 400 })
    return NextResponse.json(faculty)

  } catch (error) {
    console.error("Faculty update error:", error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal server error" },
      { status: 500 }
    )
  }
}

async function changeStatus(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
  restore: boolean
) {
  try {
    const profile = await getCurrentUserContext()
    if (!profile) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    if (!profile.is_active || profile.isImpersonating || !profile.institution_id || profile.role !== ROLES.INSTITUTION_ADMIN ||
        request.headers.get("sec-fetch-site") === "cross-site") {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    }
    const body = await request.json().catch(() => null)
    if (!Number.isSafeInteger(body?.revision) || body.revision < 1 || body.revision > 2147483647) {
      return NextResponse.json({ error: "Refresh the staff list and review this member again." }, { status: 400 })
    }
    const { id } = await params
    const { error } = await createSupabaseAdminClient().rpc(restore ? "restore_staff" : "suspend_staff", {
      p_actor: profile.id, p_target: id, p_revision: body.revision,
    })
    if (error?.code === "42501") return NextResponse.json({ error: "Your access has changed. Refresh and try again." }, { status: 403 })
    if (error?.code === "P0002") return NextResponse.json({ error: "Staff member not found or access denied." }, { status: 404 })
    if (error?.code === "23505") return NextResponse.json({ error: "This staff member has changed. Refresh and review again." }, { status: 409 })
    if (error) return NextResponse.json({ error: "Unable to confirm the change. Refresh the staff list before retrying." }, { status: 503 })
    return NextResponse.json({ success: true, status: restore ? "restored" : "suspended" })
  } catch {
    return NextResponse.json({ error: "Unable to confirm the change. Refresh the staff list before retrying." }, { status: 503 })
  }
}

export function DELETE(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return changeStatus(request, context, false)
}

export function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return changeStatus(request, context, true)
}
