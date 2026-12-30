import "server-only"
import type { DashboardSession } from "@/lib/dashboard-session"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"

// Calendar events are server-only. Read only the timetable fields for the
// authorized session campus. Never accept a browser-supplied institution.
export async function campusCalendar(actor: Pick<DashboardSession, "is_active" | "isImpersonating" | "institution_id" | "organization_id">) {
  if (!actor.is_active || actor.isImpersonating || !actor.institution_id || !actor.organization_id)
    return { events: [], campusName: "", timeZone: null, unavailable: true }
  const db = createSupabaseAdminClient()
  const campus = await db.from("institutions").select("name, academic_time_zone")
    .eq("id", actor.institution_id).eq("organization_id", actor.organization_id).maybeSingle()
  if (!campus.data || campus.error) return { events: [], campusName: "", timeZone: null, unavailable: true }
  const events = []
  let after: string | undefined
  for (;;) {
    const query = db.from("academic_calendar_events")
      .select("id, institution_id, title, event_type, start_date, end_date, affects_classes")
      .eq("institution_id", actor.institution_id).order("id").limit(200)
    const page = await (after ? query.gt("id", after) : query)
    if (page.error) return { events: [], campusName: "", timeZone: null, unavailable: true }
    if (!page.data.length) break
    events.push(...page.data)
    after = page.data[page.data.length - 1].id
  }
  events.sort((left, right) => left.start_date.localeCompare(right.start_date))
  return { events, campusName: campus.data.name, timeZone: campus.data.academic_time_zone, unavailable: false }
}
