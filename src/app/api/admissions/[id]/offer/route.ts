import { actorHasFeature } from "@/lib/institution-feature"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"

type Context = { params: Promise<{ id: string }> }
const input = z.strictObject({
  agreementId: z.guid().optional(),
  renewal: z.strictObject({
    expected_offer_id: z.guid(),
    fee_configuration_id: z.guid(),
    course_start_date: z.iso.date(),
    course_end_date: z.iso.date(),
  }).optional(),
})

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await getCurrentUserContext()
  if (!actor || !(await actorHasFeature(actor, "admissions_workflow")) || !actor.institution_id ||
    !["SUPER_ADMIN", "ORG_ADMIN", "INSTITUTION_ADMIN"].includes(actor.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }
  const { id } = await params
  const raw = await request.text().catch(() => null)
  let payload: unknown
  if (raw !== null && raw.length <= 4096) {
    try { payload = raw ? JSON.parse(raw) : {} } catch { payload = null }
  }
  const parsed = input.safeParse(payload)
  if (!parsed.success) return NextResponse.json({ error: "Check the agreement and offer terms." }, { status: 400 })
  const admin = createSupabaseAdminClient()
  const { data: target } = await admin.from("admissions_applications").select("id")
    .eq("id", id).eq("institution_id", actor.institution_id).maybeSingle()
  if (!target) return NextResponse.json({ error: "Application unavailable" }, { status: 403 })
  const { data, error } = await admin.rpc("admissions_issue_offer", {
    p_application_id: id, p_actor_id: actor.id, p_agreement_id: parsed.data.agreementId ?? null,
    p_renewal: parsed.data.renewal ?? null,
  })
  if (error) return NextResponse.json({ error: error.message }, { status: 409 })
  return NextResponse.json(data, { status: 201, headers: { "Cache-Control": "private, no-store" } })
}
