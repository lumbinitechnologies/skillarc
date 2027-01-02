import { NextRequest, NextResponse } from "next/server"
import { getCurrentUserContext } from "@/lib/user-context"
import { importCatalog } from "@/modules/institutions/catalog-import"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { ROLES } from "@/constants/roles"
import { importIdentities } from "@/modules/institutions/identity-import"
import { hasInstitutionFeature } from "@/lib/institution-feature"
import { resolveAppOrigin } from "@/lib/invite-user"

import { createSupabaseServerClient } from "@/lib/supabase-server"
import { importSchedule } from "@/modules/timetable/schedule-import"

export async function POST(request: NextRequest) {
  try {
    const actor = await getCurrentUserContext()
    if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 })
    if (!actor.is_active || actor.isImpersonating ||
        ![ROLES.SUPER_ADMIN, ROLES.ORG_ADMIN, ROLES.INSTITUTION_ADMIN].some(role => role === actor.role)) {
      return forbidden()
    }
    const body = await request.json().catch(() => null)
    const { entity, rows } = body ?? {}
    const institution_id = body?.institution_id || actor.institution_id
    if (!entity || !Array.isArray(rows) || !rows.length || !institution_id ||
        rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
      return NextResponse.json({ error: "Invalid import payload" }, { status: 400 })
    }
    if (actor.role === ROLES.INSTITUTION_ADMIN && actor.institution_id !== institution_id) return forbidden()
    const admin = createSupabaseAdminClient()
    const { data: campus } = await admin.from("institutions").select("organization_id")
      .eq("id", institution_id).maybeSingle()
    if (!campus?.organization_id || (actor.role !== ROLES.SUPER_ADMIN &&
      actor.organization_id !== campus.organization_id)) return forbidden()
    if (["departments", "programs", "sections", "subjects"].includes(entity)) {
      const result = await importCatalog(admin, institution_id, campus.organization_id, entity, rows)
      return NextResponse.json({ success: !result.failedRows, ...result })
    }

    if (entity === "students" || entity === "faculty" || entity === "parents") {
      if (entity === "students" && !(await hasInstitutionFeature(institution_id, "direct_onboarding", campus.organization_id))) {
        return forbidden()
      }
      const result = await importIdentities({
        db: admin, actorId: actor.id, institutionId: institution_id, organizationId: campus.organization_id,
        origin: resolveAppOrigin(request.headers),
      }, entity, rows)
      return NextResponse.json({ success: !result.failedRows, ...result })
    }

    if (entity === "faculty-subjects" || entity === "timetable") {
      const client = await createSupabaseServerClient()
      const result = await importSchedule(admin, client, institution_id, campus.organization_id, entity, rows)
      return NextResponse.json({ success: !result.failedRows, ...result })
    }
    return NextResponse.json({ error: "Unsupported entity" }, { status: 400 })
  } catch {
    return NextResponse.json({ error: "Unable to import this file." }, { status: 500 })
  }
}
