"use server"

import { ROLES } from "@/constants/roles"
import { getCurrentDashboardSession } from "@/lib/dashboard-session"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import {
  attendancePeriodOptions,
  attendanceWeekday,
  type AttendancePeriodRead,
} from "@/modules/attendance/period-picker"

const attendanceRoles: readonly string[] = [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD]
const identifier = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i
const unavailable = { error: "Period options could not be loaded. Try again." }

export async function getAttendancePeriods(
  sectionId: string,
  subjectId: string,
  date: string,
): Promise<AttendancePeriodRead> {
  const weekday = attendanceWeekday(date)
  if (!weekday || typeof sectionId !== "string" || typeof subjectId !== "string" ||
      !identifier.test(sectionId) || !identifier.test(subjectId)) {
    return { error: "Select a valid section, subject and date." }
  }

  const actor = await getCurrentDashboardSession()
  if (!actor?.is_active || actor.isImpersonating || !actor.institution_id ||
      !actor.organization_id || !attendanceRoles.includes(actor.role)) {
    return { error: "You do not have access to this timetable." }
  }

  const db = await createSupabaseServerClient()
  const institution = actor.institution_id
  const [section, assignment] = await Promise.all([
    db.from("sections").select("semester").eq("id", sectionId).eq("institution_id", institution).maybeSingle(),
    db.rpc("current_user_can_manage_subject", { p_subject_id: subjectId, p_section_id: sectionId }),
  ])
  if (section.error || assignment.error) return unavailable
  const semester = section.data?.semester
  if (typeof semester !== "number" || assignment.data !== true) {
    return { error: "You do not have attendance access for this subject and section." }
  }

  // The calendar table is server-only. Check for a closure only after authorizing the selection.
  const [settings, closure, savedSessions] = await Promise.all([
    db.from("institution_timetable_settings").select("period_timings")
      .eq("institution_id", institution).maybeSingle(),
    createSupabaseAdminClient().from("academic_calendar_events").select("id").eq("institution_id", institution)
      .eq("affects_classes", true).lte("start_date", date).gte("end_date", date).limit(1).maybeSingle(),
    db.from("attendance_sessions").select("period")
      .eq("section_id", sectionId).eq("subject_id", subjectId).eq("attendance_date", date),
  ])
  if (settings.error || closure.error || savedSessions.error) return unavailable

  const savedPeriods = savedSessions.data.map(session => session.period)
  const manual = (notice: string): AttendancePeriodRead => ({
    options: attendancePeriodOptions(settings.data?.period_timings, [], savedPeriods),
    notice,
  })
  if (closure.data) return manual("Campus closed on this date. Extra periods are available.")

  let weekId: string | null = null
  if (actor.features.includes("multi_week_timetable")) {
    const weekScope = () => db.from("timetable_weeks").select("id")
      .eq("institution_id", institution).eq("section_id", sectionId).eq("semester", semester)
    const current = await weekScope().lte("start_date", date).gte("end_date", date).limit(2)
    if (current.error || current.data.length > 1) return unavailable
    weekId = current.data[0]?.id ?? null
    if (!weekId) {
      const published = await weekScope().limit(1)
      if (published.error) return unavailable
      if (published.data.length) return manual("No published classes for this week.")
    }
  }

  const slots = db.from("timetable_slots").select("period")
    .eq("institution_id", institution).eq("organization_id", actor.organization_id)
    .eq("faculty_id", actor.id).eq("section_id", sectionId).eq("subject_id", subjectId)
    .eq("semester", semester).eq("day", weekday)
  const result = await (weekId ? slots.eq("week_id", weekId) : slots.is("week_id", null))
  if (result.error) return unavailable

  return {
    options: attendancePeriodOptions(settings.data?.period_timings, result.data.map(slot => slot.period), savedPeriods),
    notice: result.data.length ? null : "No scheduled periods for this selection.",
  }
}
