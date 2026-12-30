import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { hasInstitutionFeature } from "@/lib/institution-feature"
import { relationOne } from "@/lib/academic-content-types"
import { campusCalendar } from "@/modules/timetable/campus-calendar"
import TimetableBuilder from "./builder-client"

type Query = { section?: string, program?: string, semester?: string }

export default async function TimetableBuilderPage({ searchParams }: { searchParams: Promise<Query> }) {
  const unavailable = <p role="alert">This timetable is not available to edit.</p>
  const [actor, query, db] = await Promise.all([getCurrentUserContext(), searchParams, createSupabaseServerClient()])
  if (!actor?.is_active || actor.isImpersonating || typeof query.section !== "string") return unavailable
  const allowed = await db.rpc("can_build_timetable", {p_section:query.section})
  if (allowed.error || allowed.data !== true) return unavailable
  const { data: section } = await db.from("sections")
    .select("id,institution_id,program_id,name,semester,programs(name)")
    .eq("id", query.section).maybeSingle()
  if (!section?.program_id || !section.semester ||
      (query.semester && query.semester !== String(section.semester)) ||
      (query.program && query.program !== section.program_id)) return unavailable

  const [campus, settings, multiWeekEnabled] = await Promise.all([
    db.from("institutions").select("name,academic_time_zone,organization_id").eq("id",section.institution_id).single(),
    db.from("institution_timetable_settings").select("period_timings").eq("institution_id",section.institution_id).maybeSingle(),
    hasInstitutionFeature(section.institution_id,"multi_week_timetable"),
  ])
  if (campus.error || settings.error) return <p role="alert">Unable to load campus settings. Please reload.</p>
  // Use the section's authoritative campus after the builder permission check.
  // The calendar itself is only readable on the server.
  const calendar = await campusCalendar({
    institution_id:section.institution_id,organization_id:campus.data.organization_id,
    is_active:actor.is_active,isImpersonating:actor.isImpersonating,
  })
  if (calendar.unavailable) return <p role="alert">Unable to load the campus calendar. Please reload.</p>
  return <TimetableBuilder key={section.id} academicEvents={calendar.events}
    institutionId={section.institution_id} sectionId={section.id} semester={String(section.semester)}
    programId={section.program_id} sectionName={section.name} programName={relationOne(section.programs)?.name ?? ""}
    campus={campus.data} multiWeekEnabled={multiWeekEnabled} timings={settings.data?.period_timings ?? []} />
}
