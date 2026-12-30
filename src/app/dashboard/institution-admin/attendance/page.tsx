import { actorHasFeature } from "@/lib/institution-feature"
import { attendanceClock } from "@/modules/attendance/clock"
import { measureServer } from "@/lib/perf"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { redirect } from "next/navigation"
import { ROLES } from "@/constants/roles"
import AttendanceClient from "./attendance-client"
import { getCurrentUserContext } from "@/lib/user-context"
import { getInstitutionAllAttendanceAnalyticsAction } from "../../faculty/attendance/actions"

export default async function AttendancePage() {


  const context = await measureServer("app.dashboard.institution-admin.attendance.context", () => getCurrentUserContext())


  if (!context) redirect("/auth/login")
  if (!context.is_active || context.isImpersonating || context.role !== ROLES.INSTITUTION_ADMIN) redirect("/dashboard")
  if (!context.institution_id) redirect("/dashboard")

  const institutionId = context.institution_id
  const supabase = await createSupabaseServerClient()

  // Student identity is loaded only after a register has been selected.
  const [
    programsRes,
    sectionsRes,
    subjectsRes,
    departmentsRes,
    allStats,
    clock,
    showAdvisories,
  ] = await measureServer("app.dashboard.institution-admin.attendance.data", () => Promise.all([
    supabase
      .from("programs")
      .select("id, name, department_id")
      .eq("institution_id", institutionId)
      .order("name"),
    supabase
      .from("sections")
      .select("id, name, semester, program_id")
      .eq("institution_id", institutionId)
      .order("semester"),
    supabase
      .from("subjects")
      .select("id, name, code, semester")
      .eq("institution_id", institutionId)
      .order("semester"),
    supabase
      .from("departments")
      .select("id, name")
      .eq("institution_id", institutionId)
      .order("name"),
    getInstitutionAllAttendanceAnalyticsAction(),
    attendanceClock(institutionId),
    actorHasFeature(context, "interventions"),
  ]))



  const programs = programsRes.data ?? []
  const sections = sectionsRes.data ?? []
  const subjects = subjectsRes.data ?? []
  const departments = departmentsRes.data ?? []

  return (
    <AttendanceClient
      clock={clock}
      showAdvisories={showAdvisories}
      programs={programs}
      sections={sections}
      subjects={subjects}
      departments={departments}
      allStats={allStats}
    />
  )
}