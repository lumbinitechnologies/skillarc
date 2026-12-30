import { actorHasFeature } from "@/lib/institution-feature"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"

type Context = { params: Promise<{ id: string }> }

export async function POST(_request: NextRequest, { params }: Context) {
  const actor = await getCurrentUserContext()
  if (!actor || !(await actorHasFeature(actor, "admissions_workflow")) || !actor.institution_id || !["SUPER_ADMIN", "ORG_ADMIN", "INSTITUTION_ADMIN"].includes(actor.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  const { id } = await params
  const admin = createSupabaseAdminClient()
  const { data: target } = await admin.from("admissions_applications").select("id")
    .eq("id", id).eq("institution_id", actor.institution_id).maybeSingle()
  if (!target) return NextResponse.json({ error: "Application unavailable" }, { status: 403 })
  const { data, error } = await admin.rpc("admissions_generate_offer", { p_application_id: id, p_actor_id: actor.id })
  if (error) return NextResponse.json({ error: error.message }, { status: 409 })
  return NextResponse.json(data, { status: 201 })
}
