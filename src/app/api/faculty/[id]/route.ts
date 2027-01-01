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

    const supabase = createSupabaseAdminClient()

    // Verify faculty belongs to the same institution
    const { data: existingFaculty } = await supabase
      .from("users")
      .select("id, institution_id")
      .eq("id", id)
      .eq("institution_id", profile.institution_id)
      .in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD])
      .maybeSingle()

    if (!existingFaculty || existingFaculty.institution_id !== profile.institution_id) {
      return NextResponse.json({ error: "Faculty member not found or access denied" }, { status: 404 })
    }

    const body = await request.json()
    const { name, department_id, role, is_timetable_builder, phone, employee_id } = body

    if (department_id) {
      const { data: campusDepartment } = await supabase.from("departments").select("id")
        .eq("id", department_id).eq("institution_id", profile.institution_id).maybeSingle()
      if (!campusDepartment) return NextResponse.json({ error: "Unknown department" }, { status: 400 })
    }
    if (role && ![ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD].includes(role)) {
      return NextResponse.json({ error: "Unsupported staff role" }, { status: 400 })
    }
    const updateData: Record<string, unknown> = {}
    if (name) updateData.name = name
    if (role && [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD].includes(role)) {
      updateData.role = role
    }
    if (department_id !== undefined) {
      updateData.department_id = department_id || null
    }
    if (phone !== undefined) {
      updateData.phone = phone || null
    }

    const { data: faculty, error } = await supabase
      .from("users")
      .update(updateData)
      .eq("id", id)
      .eq("institution_id", profile.institution_id)
      .in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD])
      .select(`
        *,
        department:department_id(
          id,
          name
        )
      `)
      .single()

    if (error) {
      console.error("Faculty update error:", error)
      return NextResponse.json({ error: error.message || "Failed to update faculty" }, { status: 400 })
    }

    // Save employee_id to staff table if provided
    if (employee_id !== undefined && faculty?.id) {
      const trimmed = String(employee_id || "").trim()
      if (trimmed) {
        await supabase.from("staff").upsert({
          id: faculty.id,
          institution_id: existingFaculty.institution_id,
          employee_id: trimmed,
        }, { onConflict: "id" })
      } else {
        await supabase.from("staff").update({
          employee_id: null,
        }).eq("id", faculty.id)
      }
    }

    // Handle Timetable Builder permission
    if (is_timetable_builder !== undefined) {
      let { data: perm } = await supabase
        .from("permissions")
        .select("id")
        .eq("name", "timetable_builder")
        .maybeSingle()

      if (!perm) {
        const { data: newPerm } = await supabase
          .from("permissions")
          .insert({ name: "timetable_builder" })
          .select("id")
          .single()
        perm = newPerm
      }

      if (perm?.id) {
        if (is_timetable_builder) {
          await supabase
            .from("user_permissions")
            .upsert({ user_id: id, permission_id: perm.id })
        } else {
          await supabase
            .from("user_permissions")
            .delete()
            .eq("user_id", id)
            .eq("permission_id", perm.id)
        }
      }
    }

    return NextResponse.json({
      ...faculty,
      employee_id: employee_id !== undefined ? (String(employee_id || "").trim() || null) : undefined,
    })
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
