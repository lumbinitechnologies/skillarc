import { NextRequest, NextResponse } from "next/server"
import { ROLES } from "@/constants/roles"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"
import { InvitationConflict, resolveAppOrigin } from "@/lib/invite-user"
import { validateGuardian, studentPlacement } from "@/modules/institutions/identity-import"
import { RowError } from "@/modules/institutions/catalog-import"

const adminRoles = new Set<string>([ROLES.SUPER_ADMIN, ROLES.ORG_ADMIN, ROLES.INSTITUTION_ADMIN])

async function authorizeStudent(id: string) {
  const actor = await getCurrentUserContext()
  if (!actor) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) }
  if (!actor.is_active || actor.isImpersonating || !adminRoles.has(actor.role)) {
    return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }
  }
  const admin = createSupabaseAdminClient()
  const { data: student } = await admin.from("users")
    .select("id,email,institution_id,organization_id")
    .eq("id", id).eq("role", ROLES.STUDENT).maybeSingle()
  if (!student?.institution_id || !student.organization_id) {
    return { response: NextResponse.json({ error: "Student not found" }, { status: 404 }) }
  }
  if ((actor.role === ROLES.INSTITUTION_ADMIN && actor.institution_id !== student.institution_id) ||
      (actor.role !== ROLES.SUPER_ADMIN && actor.organization_id !== student.organization_id)) {
    return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) }
  }
  const { data: record } = await admin.from("students").select("*")
    .eq("id", id).eq("institution_id", student.institution_id).maybeSingle()
  if (!record) return { response: NextResponse.json({ error: "Student record unavailable" }, { status: 404 }) }
  return { actor, admin, student, record }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const auth = await authorizeStudent(id)
    if ("response" in auth) return auth.response
    const { admin, student, record } = auth
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid details" }, { status: 400 })
    }
    const ctx = { db: admin, institutionId: student.institution_id, organizationId: student.organization_id,
      origin: resolveAppOrigin(request.headers) }
    if (body.name !== undefined && (typeof body.name !== "string" || !body.name.trim())) {
      throw new RowError("Enter a name.")
    }
    const guardian = await validateGuardian(ctx, body, student.email)
    const fields = ["section_id", "program_id", "semester", "registration_number", "admission_year", "dob", "gender"]
    if (fields.some(field => body[field] !== undefined)) {
      // Resolve related fields together before saving anything. A profile
      // correction cannot silently move an active dated enrolment.
      const values = await studentPlacement(ctx, { ...record, ...body }, id)
      const moving = values.section_id !== record.section_id || values.program_id !== record.program_id ||
        (body.semester !== undefined && values.semester !== record.semester)
      if (moving) {
        const { data: active } = await admin.from("enrolments").select("id")
          .eq("student_id", id).eq("status", "ENROLLED").limit(1).throwOnError()
        if (active.length) throw new RowError("Use the enrolment workflow to change an active placement.")
      }
      const changes = Object.fromEntries(Object.entries(values).filter(([key]) =>
        body[key] !== undefined || (body.section_id && ["program_id", "semester"].includes(key))))
      await admin.from("students").update(changes).eq("id", id).eq("institution_id", student.institution_id)
        .select("id").single().throwOnError()
    }
    if (body.name !== undefined || body.phone !== undefined) {
      await admin.from("users").update({
        ...(body.name !== undefined && { name: body.name.trim() }),
        ...(body.phone !== undefined && { phone: body.phone || null }),
      }).eq("id", id).eq("institution_id", student.institution_id).select("id").single().throwOnError()
    }
    if (guardian) {
      const { invite } = await guardian(id)
      await invite?.deliver()
    }

    const { data: updatedStudent } = await admin
      .from("students")
      .select(`
        *,
        section:section_id(
          id,
          name,
          semester,
          program_id,
          program:program_id(id, name)
        )
      `)
      .eq("id", id)
      .single()

    const { data: userData } = await admin
      .from("users")
      .select("name, email, role, is_active")
      .eq("id", id)
      .single()

    return NextResponse.json({ ...updatedStudent, ...userData })
  } catch (error) {
    if (error instanceof RowError) return NextResponse.json({ error: error.message }, { status: 400 })
    if (error instanceof InvitationConflict) return NextResponse.json({ error: error.message }, { status: 409 })
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params
    const auth = await authorizeStudent(id)
    if ("response" in auth) return auth.response
    const { admin, student } = auth

    // 1. Clean up all child/dependent records that reference this student to prevent foreign key errors
    await Promise.allSettled([
      // Parent relations
      admin.from("parent_student_relations").delete().eq("student_id", id),
      // Student profile & documents
      admin.from("student_documents").delete().eq("student_id", id),
      admin.from("student_profile_details").delete().eq("student_id", id),
      admin.from("student_addresses").delete().eq("student_id", id),
      admin.from("student_emergency_contacts").delete().eq("student_id", id),
      admin.from("student_notes").delete().eq("student_id", id),
      admin.from("student_communications").delete().eq("student_id", id),
      admin.from("student_portal_access").delete().eq("student_id", id),
      admin.from("student_portal_access").delete().eq("auth_user_id", id),
      // Attendance & Academics
      admin.from("attendance_records").delete().eq("student_id", id),
      admin.from("attendance_warning_letters").delete().eq("student_id", id),
      admin.from("leave_applications").delete().eq("student_id", id),
      admin.from("warning_letters").delete().eq("student_id", id),
      admin.from("submissions").delete().eq("student_id", id),
      admin.from("grade_entries").delete().eq("student_id", id),
      admin.from("enrolments").delete().eq("student_id", id),
      admin.from("payment_plans").delete().eq("student_id", id),
      admin.from("applications").delete().eq("student_id", id),
      admin.from("complaints").delete().eq("student_id", id),
      admin.from("group_members").delete().eq("student_id", id),
      admin.from("user_permissions").delete().eq("user_id", id),
      admin.from("audit_logs").delete().eq("user_id", id),
      // Notifications & preferences
      admin.from("notifications").delete().eq("user_id", id),
      admin.from("notification_preferences").delete().eq("user_id", id),
    ])

    // 2. Delete specialized student record if present
    await admin
      .from("students")
      .delete()
      .eq("id", id)
      .eq("institution_id", student.institution_id)

    // 3. Delete from users table
    const { error } = await admin
      .from("users")
      .delete()
      .eq("id", id)
      .eq("role", ROLES.STUDENT)
      .eq("institution_id", student.institution_id)

    if (error) {
      console.error("Student user delete error:", error)
      return NextResponse.json({ error: error.message || "Failed to delete student" }, { status: 400 })
    }

    // 4. Also remove from Supabase Auth if auth account exists
    try {
      await admin.auth.admin.deleteUser(id)
    } catch (authError) {
      console.warn("Could not delete student from Supabase Auth:", authError)
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("Student delete unexpected error:", error)
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal server error" },
      { status: 500 }
    )
  }
}
