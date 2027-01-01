import { z } from "zod"
import { InvitationConflict, inviteUser, resolveAppOrigin } from "@/lib/invite-user"
import { actorHasFeature } from "@/lib/institution-feature"
import { getCurrentUserContext } from "@/lib/user-context"
import { NextResponse } from "next/server"

const roles = new Set(["STUDENT", "FACULTY", "HOD", "PROGRAM_HEAD"])

export async function POST(req: Request) {
  const actor = await getCurrentUserContext()
  const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 })
  if (!actor?.is_active || actor.isImpersonating || actor.role !== "INSTITUTION_ADMIN" ||
      !actor.institution_id || !actor.organization_id) return forbidden()
  const body = await req.json().catch(() => null)
  if (!body || typeof body.email !== "string" || !z.email().safeParse(body.email.trim()).success) {
    return NextResponse.json({ error: "A valid email address is required." }, { status: 400 })
  }
  if (!roles.has(body.role) || body.institutionId !== actor.institution_id ||
      (body.organizationId && body.organizationId !== actor.organization_id)) return forbidden()
  if (body.role === "STUDENT" && !(await actorHasFeature(actor, "direct_onboarding"))) return forbidden()
  try {
    const result = await inviteUser({
      actorId: actor.id, email: body.email, role: body.role, institutionId: actor.institution_id,
      organizationId: actor.organization_id, origin: resolveAppOrigin(req.headers), resend: true,
    })
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof InvitationConflict) return NextResponse.json({ error: error.message }, { status: 409 })
    return NextResponse.json({ error: "Check the member record. Retry the same invitation with the same administrator account." }, { status: 503 })
  }
}
