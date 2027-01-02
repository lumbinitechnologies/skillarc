import { NextResponse } from "next/server"
import { previewFailure, privateHeaders } from "@/modules/administration/preview-access"
import { getCurrentUserContext } from "@/lib/user-context"

export async function GET() {
  try {
    const context = await getCurrentUserContext()
    if (!context) {
      return previewFailure()
    }

    if (!context.is_active) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
    return NextResponse.json({
      id: context.id,
      name: context.name,
      email: context.email,
      role: context.role,
      institution_id: context.institution_id,
      organization_id: context.organization_id,
      is_timetable_builder: context.is_timetable_builder,
      is_impersonating: context.isImpersonating,
      original_id: context.originalProfile.id,
      original_role: context.originalProfile.role,
      original_name: context.originalProfile.name,
      is_super_admin: context.isSuperAdmin,
    }, {headers:privateHeaders})
  } catch (err: unknown) {
    console.error("Auth profile API error:", err instanceof Error ? err.message : "unknown")
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}
