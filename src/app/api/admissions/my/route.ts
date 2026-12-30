import { actorHasFeature } from "@/lib/institution-feature"
import { NextResponse } from "next/server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"
import { ROLES } from "@/constants/roles"

export async function GET() {
  const actor = await getCurrentUserContext()
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!(await actorHasFeature(actor, "admissions_workflow")) || actor.role !== ROLES.STUDENT || !actor.institution_id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }
  // The student can recover their own reference here. Apply the same email
  // verification as the public tracker before returning status or documents.
  const { data, error } = await createSupabaseAdminClient()
    .from("admissions_applications")
    .select("reference_number")
    .eq("student_id", actor.id)
    .eq("institution_id", actor.institution_id)
    .not("reference_number", "is", null)
    .order("created_at", { ascending: false })
  if (error) return NextResponse.json({ error: "Unable to load references" }, { status: 500 })
  return NextResponse.json({ applications: data }, { headers: { "Cache-Control": "private, no-store" } })
}
