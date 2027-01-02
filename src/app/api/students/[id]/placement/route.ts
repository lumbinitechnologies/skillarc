import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { ROLES } from "@/constants/roles"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { academicTimeContext } from "@/lib/academic-time-zone"

type Context = { params: Promise<{ id: string }> }
const common = {
  request_id: z.uuid(), revision: z.number().int().min(0).max(2147483646),
  enrolment_id: z.uuid().nullable(), section_id: z.uuid(),
}
const command = z.discriminatedUnion("action", [
  z.strictObject({ ...common, action: z.literal("TRANSFER"), target_section_id: z.uuid() }),
  z.strictObject({ ...common, action: z.literal("WITHDRAW"), confirmed: z.literal(true),
    reason: z.string().trim().min(1).max(1000) }),
])

const fail = (status: number, error: string) => NextResponse.json({ error }, { status })
async function access(id: string) {
  const actor = await getCurrentUserContext()
  if (!actor || !actor.is_active || actor.isImpersonating || actor.role !== ROLES.INSTITUTION_ADMIN ||
      !actor.institution_id || !actor.organization_id || !z.uuid().safeParse(id).success) return null
  const db = createSupabaseAdminClient()
  const { data } = await db.from("students")
    .select("id, program_id, section_id, semester, placement_revision, withdrawn_on, users!id!inner(name,role,institution_id,organization_id)")
    .eq("id",id).eq("institution_id", actor.institution_id)
    .eq("users.institution_id", actor.institution_id).eq("users.organization_id",actor.organization_id)
    .eq("users.role",ROLES.STUDENT).maybeSingle().throwOnError()
  if (!data) return null
  return { actor, db, student:data, campus:actor.institution_id }
}

export async function GET(_request: NextRequest, { params }: Context) {
  try {
    const { id } = await params
    const current = await access(id)
    if (!current) return fail(403, "Placement unavailable.")
    const { actor, db, student, campus } = current
    const [institution, sections, records, events] = await Promise.all([
      db.from("institutions").select("academic_time_zone").eq("id",campus)
        .eq("organization_id",actor.organization_id).single().throwOnError(),
      student.program_id ? db.from("sections").select("id,name,semester")
        .eq("institution_id",campus).eq("program_id",student.program_id).order("name").throwOnError()
        : { data: [] },
      db.from("enrolments").select("id,institution_id,program_id,section_id,started_at,ended_at,status")
        .eq("student_id",id).throwOnError(),
      db.from("student_placement_events")
        .select("revision,actor_id,created_at,effective_on,action,reason,previous_state,resulting_state")
        .eq("student_id",id).eq("institution_id",campus).order("revision",{ ascending:false }).throwOnError(),
    ])
    const clock = academicTimeContext(institution.data.academic_time_zone,new Date())
    const active = records.data.filter(e => e.institution_id === campus &&
      e.program_id === student.program_id && e.section_id === student.section_id &&
      ["ENROLLED","ACTIVE"].includes(e.status) && clock.today && e.started_at <= clock.today &&
      (!e.ended_at || e.ended_at >= clock.today))
    const from = sections.data.find(s => s.id === student.section_id)
    const issue = student.withdrawn_on ? "Withdrawn on " + student.withdrawn_on :
      !clock.today ? "Configure the campus time zone before making changes." :
      !from ? "No current placement in this program." :
      records.data.length && active.length !== 1 ? "Check enrolment dates and status before making changes." : null
    const user = Array.isArray(student.users) ? student.users[0] : student.users
    const names = new Map(sections.data.map(s => [s.id,s.name]))
    return NextResponse.json({
      name:user?.name, revision:student.placement_revision, section_id:student.section_id,
      section:from?.name, enrolment_id:active[0]?.id ?? null, today:clock.today, zone:clock.time_zone, issue,
      destinations:issue ? [] : sections.data.filter(s => s.id !== student.section_id),
      history:events.data.map(({ previous_state: prior, resulting_state: next, ...event }) => ({
        ...event, from:names.get(prior.section_id) ?? prior.section_id,
        to:names.get(next.section_id) ?? next.section_id ?? "Withdrawn",
      })),
    }, { headers: { "Cache-Control":"private, no-store" } })
  } catch {
    return fail(500,"Placement could not be loaded. Please retry.")
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  try {
    const { id } = await params
    const current = await access(id)
    if (!current || request.headers.get("sec-fetch-site") === "cross-site") return fail(403,"Placement unavailable.")
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json"))
      return fail(400,"Send a placement request.")
    const parsed = command.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return fail(400,"Choose a destination or confirm withdrawal with a reason.")
    const input = parsed.data
    const { data, error } = await current.db.rpc("change_student_placement", {
      p_actor:current.actor.id, p_student:id, p_action:input.action, p_request:input.request_id,
      p_revision:input.revision, p_section:input.section_id, p_enrolment:input.enrolment_id,
      p_target:input.action === "TRANSFER" ? input.target_section_id : null,
      p_confirmed:input.action === "WITHDRAW", p_reason:input.action === "WITHDRAW" ? input.reason : null,
    })
    if (error?.code === "42501") return fail(403,"Placement unavailable.")
    if (error?.code === "22023") return fail(400,"Check the destination or withdrawal details.")
    if (error && ["23505","23514","40001","40P01"].includes(error.code))
      return fail(409,"The placement or request has changed. Reload and review the latest details.")
    if (error) throw error
    return NextResponse.json(data)
  } catch {
    return fail(500,"Could not confirm the result. Check the placement history before retrying.")
  }
}
