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
    const ctx = { db: admin, actorId: auth.actor.id, institutionId: student.institution_id, organizationId: student.organization_id,
      origin: resolveAppOrigin(request.headers) }
    if (body.name !== undefined && (typeof body.name !== "string" || !body.name.trim())) {
      throw new RowError("Enter a name.")
    }
    for (const field of ["section_id", "program_id", "semester", "intake_id", "withdrawn_on", "placement_revision"]) {
      if (body[field] !== undefined && body[field] !== record[field])
        return NextResponse.json({ error: "Use Manage enrolment to change the student’s placement." }, { status: 409 })
    }
    const guardian = await validateGuardian(ctx, body, student.email)
    const fields = ["registration_number", "admission_year", "dob", "gender"]
    if (fields.some(field => body[field] !== undefined)) {
      const values = await studentPlacement(ctx, { ...record, ...body }, id)
      const changes = Object.fromEntries(Object.entries(values).filter(([key]) =>
        fields.includes(key) && body[key] !== undefined))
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
