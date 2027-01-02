import { NextResponse } from "next/server"
import { actorHasFeature } from "@/lib/institution-feature"
import { InvitationConflict, resolveAppOrigin } from "@/lib/invite-user"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"
import { RowError } from "./catalog-import"
import { saveIdentity, type IdentityKind } from "./identity-import"

export async function createMember(request: Request, kind: IdentityKind) {
  const actor = await getCurrentUserContext()
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 })
  if (!actor.is_active || actor.isImpersonating || actor.role !== "INSTITUTION_ADMIN" ||
      !actor.institution_id || !actor.organization_id) return forbidden()
  if (kind === "students" && !(await actorHasFeature(actor, "direct_onboarding"))) return forbidden()
  const row = await request.json().catch(() => null)
  if (!row?.email || !row.name || !row.institution_id) {
    return NextResponse.json({ error: "Enter a name, email and institution." }, { status: 400 })
  }
  if (row.institution_id !== actor.institution_id ||
      (row.organization_id && row.organization_id !== actor.organization_id)) return forbidden()
  if (row.password) return NextResponse.json({ error: "Members set their password through the invitation." }, { status: 400 })
  try {
    const ctx = { db: createSupabaseAdminClient(), actorId: actor.id, institutionId: actor.institution_id,
      organizationId: actor.organization_id, origin: resolveAppOrigin(request.headers) }
    const { id } = await saveIdentity(ctx, kind, {
      ...row, admission_year: row.admission_year || new Date().getFullYear(),
      // Separate staff permission management remains an explicit action.
      is_timetable_builder: undefined,
      student_email: undefined, student_registration_number: undefined,
    })
    const { data: member } = await ctx.db.from("users")
      .select("id,name,email,phone,institution_id,organization_id,department_id,is_active,role")
      .eq("id", id).eq("institution_id", ctx.institutionId).single().throwOnError()
    if (kind === "students") {
      const { data } = await ctx.db.from("students").select("*").eq("id", id)
        .eq("institution_id", ctx.institutionId).single().throwOnError()
      return NextResponse.json({ ...member, ...data })
    }
    if (kind === "faculty") {
      return NextResponse.json({ ...member, employee_id: String(row.employee_id || "").trim() || null })
    }
    return NextResponse.json(member)
  } catch (error) {
    if (error instanceof InvitationConflict) return NextResponse.json({ error: error.message }, { status: 409 })
    if (error instanceof RowError) return NextResponse.json({ error: error.message }, { status: 400 })
    return NextResponse.json({ error: "Check the member record. If it is missing, retry with the same account and details." }, { status: 503 })
  }
}
