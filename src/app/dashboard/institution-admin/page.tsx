import { getServerTime } from "@/lib/server-time"
import { measureServer } from "@/lib/perf"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { redirect } from "next/navigation"
import InstitutionAdminDashboardClient from "./institution-admin-dashboard-client"
import { ROLES } from "@/constants/roles"
import { loadEventsDashboardData } from "@/lib/dashboard-read-models"
import { getCurrentUserContext } from "@/lib/user-context"

export default async function InstitutionAdminPage() {


  const context = await measureServer("app.dashboard.institution-admin.context", () => getCurrentUserContext())


  if (!context) redirect("/auth/login")
  if (context.role !== ROLES.INSTITUTION_ADMIN) redirect("/auth/login")

  const profile = context
  const supabase = await createSupabaseServerClient()

  // 2. Fetch counts, timetable, periods, logs, and attendance concurrently in ONE single parallel batch
  const todayStr = (await getServerTime()).toISOString().split("T")[0]


  const [
    institutionRes,
    facultyCountRes,
    studentCountRes,
    parentCountRes,
    departmentCountRes,
    programCountRes,
    sectionCountRes,
    subjectCountRes,
    timetableSlotsRes,
    periodsRes,
    allFacultyRes,
    assignedFacultyRes,
    programsListRes,
    sectionsListRes,
    inactiveStaffRes,
    eventsRes,
    auditLogsRes,
    attendanceRecordsRes,
  ] = await measureServer("app.dashboard.institution-admin.data", () => Promise.all([
    // Institution Details
    supabase.from("institutions").select("id, name, domain").eq("id", profile.institution_id).maybeSingle(),

    // Basic counts
    supabase.from("users").select("*", { count: "exact", head: true }).eq("institution_id", profile.institution_id).in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD]),
    supabase.from("users").select("*", { count: "exact", head: true }).eq("institution_id", profile.institution_id).eq("role", ROLES.STUDENT),
    supabase.from("users").select("*", { count: "exact", head: true }).eq("institution_id", profile.institution_id).eq("role", ROLES.PARENT),
    supabase.from("departments").select("*", { count: "exact", head: true }).eq("institution_id", profile.institution_id),
    supabase.from("programs").select("*", { count: "exact", head: true }).eq("institution_id", profile.institution_id),
    supabase.from("sections").select("*", { count: "exact", head: true }).eq("institution_id", profile.institution_id),
    supabase.from("subjects").select("*", { count: "exact", head: true }).eq("institution_id", profile.institution_id),

    // Timetable & Periods
    supabase.from("timetable_slots").select(`
      id,
      day,
      period,
      subject:subject_id(
        id,
        name,
        code,
        program:program_id(
          id,
          name,
          department:department_id(id, name)
        )
      ),
      faculty:faculty_id(id, name),
      section:section_id(id, name)
    `).eq("institution_id", profile.institution_id),
    supabase.from("periods").select("period_number, start_time, end_time").eq("institution_id", profile.institution_id).order("period_number"),

    // Unassigned faculty metrics
    supabase.from("users").select("id, name, email").eq("institution_id", profile.institution_id).in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD]),
    supabase.from("faculty_subjects").select("faculty_id").eq("institution_id", profile.institution_id),

    // Programs without sections metrics
    supabase.from("programs").select("id, name").eq("institution_id", profile.institution_id),
    supabase.from("sections").select("program_id").eq("institution_id", profile.institution_id),

    // A revoked administrator or former learner is not a pending invitation.
    supabase.from("users").select("id", { count: "exact", head: true })
      .eq("institution_id", profile.institution_id).eq("is_active", false)
      .in("role", [ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD]),

    // Events
    loadEventsDashboardData(profile).catch(() => null),

    // Direct Audit Logs by institution
    supabase.from("audit_logs").select("id, action, entity_type, created_at, user:user_id(name, email, institution_id)").order("created_at", { ascending: false }).limit(30),

    // Today's Attendance Records
    supabase.from("attendance_records").select("status, attendance_sessions!inner(attendance_date, section:section_id!inner(institution_id))").eq("attendance_sessions.section.institution_id", profile.institution_id).eq("attendance_sessions.attendance_date", todayStr),
  ]))





  const institution = institutionRes.data

  // Filter audit logs by institution (audit_logs has no institution_id, so filter via joined user)
  const rawAuditLogs = (auditLogsRes.data ?? [])
  const auditLogs = rawAuditLogs
    .filter(log => {
      const user = Array.isArray(log.user) ? log.user[0] : log.user
      return user?.institution_id === profile.institution_id
    })
    .slice(0, 6)
    .map(log => {
      const user = Array.isArray(log.user) ? log.user[0] : log.user
      return {
        id: log.id,
        action: log.action,
        entity_type: log.entity_type,
        created_at: log.created_at,
        user_name: user?.name ?? "Unknown",
        user_email: user?.email ?? "",
      }
    })

  // The board resolves each start on the institution clock.
  const mappedEvents = eventsRes?.events
    .filter(event => event.future && event.state !== "CANCELLED")
    .slice(0, 5)
    .map(event => ({
      id: event.id, title: event.title, start_time: event.event_date!.slice(0, 16),
      location: event.venue, zone: event.zone,
    })) ?? null

  const attendanceRecords = attendanceRecordsRes.data ?? []

  const presentCount = attendanceRecords.filter(r => r.status === "PRESENT" || r.status === "LATE").length
  const totalAttendanceCount = attendanceRecords.length
  const attendanceRate = totalAttendanceCount > 0 ? Math.round((presentCount / totalAttendanceCount) * 100) : null

  // Calculate unassigned faculty
  const facultyList = allFacultyRes.data ?? []
  const assignedFacultyIds = new Set((assignedFacultyRes.data ?? []).map(af => af.faculty_id))
  const unassignedFaculty = facultyList.filter(f => !assignedFacultyIds.has(f.id))

  // Calculate programs without sections
  const programsList = programsListRes.data ?? []
  const sectionsList = sectionsListRes.data ?? []
  const activeProgramIds = new Set(sectionsList.map(s => s.program_id))
  const programsWithoutSections = programsList.filter(p => !activeProgramIds.has(p.id))

  // Format timetable slots to prevent array types issues
  const rawSlots = (timetableSlotsRes.data ?? [])
  const formattedSlots = rawSlots.map(s => {
    const subjectVal = Array.isArray(s.subject) ? s.subject[0] : s.subject
    const facultyVal = Array.isArray(s.faculty) ? s.faculty[0] : s.faculty
    const sectionVal = Array.isArray(s.section) ? s.section[0] : s.section
    
    const programVal = subjectVal ? (Array.isArray(subjectVal.program) ? subjectVal.program[0] : subjectVal.program) : null
    const deptVal = programVal ? (Array.isArray(programVal.department) ? programVal.department[0] : programVal.department) : null

    return {
      id: s.id,
      day: s.day,
      period: s.period,
      subject: subjectVal ? { id: subjectVal.id, name: subjectVal.name, code: subjectVal.code } : undefined,
      department: deptVal ? { id: deptVal.id, name: deptVal.name } : undefined,
      faculty: facultyVal ? { id: facultyVal.id, name: facultyVal.name } : undefined,
      section: sectionVal ? { id: sectionVal.id, name: sectionVal.name } : undefined,
    }
  })

  return (
    <InstitutionAdminDashboardClient
      institution={institution}
      stats={{
        faculty: facultyCountRes.count ?? 0,
        students: studentCountRes.count ?? 0,
        parents: parentCountRes.count ?? 0,
        departments: departmentCountRes.count ?? 0,
        programs: programCountRes.count ?? 0,
        sections: sectionCountRes.count ?? 0,
        courses: subjectCountRes.count ?? 0,
      }}
      timetableSlots={formattedSlots}
      periods={periodsRes.data ?? []}
      attendanceRate={attendanceRate}
      attentionMetrics={{
        unassignedFacultyCount: unassignedFaculty.length,
        inactiveStaffCount: inactiveStaffRes.count ?? 0,
        programsWithoutSectionsCount: programsWithoutSections.length,
      }}
      recentActivity={auditLogs}
      upcomingEvents={mappedEvents}
    />
  )
}