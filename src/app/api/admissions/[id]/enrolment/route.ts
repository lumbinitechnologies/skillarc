import { actorHasFeature } from "@/lib/institution-feature"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"

type Context = { params: Promise<{ id: string }> }
const adminRoles = new Set(["SUPER_ADMIN", "ORG_ADMIN", "INSTITUTION_ADMIN"])

async function access(id: string) {
  const actor = await getCurrentUserContext()
  if (!actor || !(await actorHasFeature(actor, "admissions_workflow")) || !actor.institution_id || !adminRoles.has(actor.role)) return null
  const admin = createSupabaseAdminClient()
  const { data: application } = await admin
    .from("admissions_applications")
    .select("id,institution_id,program_id,intake_id,course_start_date,course_end_date,status,first_name,last_name,email")
    .eq("id", id)
    .eq("institution_id", actor.institution_id)
    .maybeSingle()
  return application ? { actor, admin, application } : null
}

export async function GET(_request: NextRequest, { params }: Context) {
  const { id } = await params
  const current = await access(id)
  if (!current) return NextResponse.json({ error: "Forbidden or application not found" }, { status: 403 })
  const { admin, actor, application } = current
  const { data: sectionRows } = await admin.from("sections").select("id,name,semester,program_id").eq("institution_id", actor.institution_id).eq("program_id", application.program_id)
  const { data: offer, error: offerError } = await admin.from("offer_letters")
    .select("id,status,term_start,term_end,course_fees,currency,signed_at,agreement_document_id")
    .eq("application_id", id).order("version", { ascending: false }).limit(1).maybeSingle()
  if (offerError) return NextResponse.json({ error: "Could not load the offer" }, { status: 503 })
  if (!offer || offer.status !== "ACCEPTED" || !offer.signed_at || !offer.agreement_document_id) {
    return NextResponse.json({ error: "A complete accepted offer is required. Review or renew the offer first." }, { status: 409 })
  }
  let end = offer.term_end
  if (!end) {
    const { data: agreement } = await admin.from("admission_documents_v2").select("template_id,source_data")
      .eq("application_id", id).eq("id", offer.agreement_document_id).eq("status", "SIGNED").maybeSingle()
    if (agreement?.template_id && /^\d{4}-\d{2}-\d{2}$/.test(agreement.source_data?.course_end_date ?? "")) {
      end = agreement.source_data.course_end_date
    }
  }
  if (!end) return NextResponse.json({ error: "The accepted end date could not be verified. Renew the offer first." }, { status: 409 })
  const terms = { course_start_date: offer.term_start, course_end_date: end }
  const sectionIds = (sectionRows ?? []).map((section) => section.id)
  const [programs, intakes, trainers, subjects, timetable, existing] = await Promise.all([
    admin.from("programs").select("id,name").eq("institution_id", actor.institution_id),
    admin.from("intakes").select("id,name,start_date,end_date").eq("institution_id", actor.institution_id).order("start_date"),
    admin.from("users").select("id,name,email").eq("institution_id", actor.institution_id).eq("role", "FACULTY").eq("is_active", true).order("name"),
    admin.from("subjects").select("id,name,code,semester,program_id").eq("institution_id", actor.institution_id).eq("program_id", application.program_id).order("semester").order("name"),
    sectionIds.length ? admin.from("timetable_slots").select("id,day,period,subject_id,faculty_id,semester,section_id").in("section_id", sectionIds) : Promise.resolve({ data: [] }),
    admin.from("enrolments").select("id,student_id,section_id,trainer_id,started_at,ended_at,status,enrolment_units(id,subject_id,planned_start,planned_end,trainer_id,status),enrolment_timetable_slots(id,enrolment_unit_id,timetable_slot_id,retired_at)").eq("source_application_id", id).is("enrolment_timetable_slots.retired_at", null).maybeSingle(),
  ])
  return NextResponse.json({ application: { ...application, ...terms }, programs: programs.data ?? [],
    intakes: intakes.data ?? [], sections: sectionRows ?? [], trainers: trainers.data ?? [],
    subjects: subjects.data ?? [], timetable: timetable.data ?? [],
    fee: { amount: offer.course_fees, currency: offer.currency }, accepted_offer_id: offer.id,
    enrolment: existing.data ?? null })
}

export async function POST(request: NextRequest, { params }: Context) {
  const { id } = await params
  const current = await access(id)
  if (!current) return NextResponse.json({ error: "Forbidden or application not found" }, { status: 403 })
  const payload = await request.json().catch(() => null)
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A complete enrolment package is required" }, { status: 400 })
  const { data, error } = await current.admin.rpc("admissions_convert_to_enrolment", { p_application_id: id, p_actor_id: current.actor.id, p_payload: payload })
  if (error) {
    const status = error.code === "42501" ? 403 : ["23505", "23514", "40001"].includes(error.code) ? 409 : 400
    return NextResponse.json({ error: error.message }, { status })
  }
  return NextResponse.json(data, { status: data?.idempotent ? 200 : 201 })
}
