import { createSupabaseServerClient } from "@/lib/supabase-server"
import { redirect } from "next/navigation"
import { ROLES } from "@/constants/roles"
import AttendanceClient from "./attendance-client"
import { getCurrentDashboardSession } from "@/lib/dashboard-session"
import { measureServer } from "@/lib/perf"
import { academicTimeContext } from "@/lib/academic-time-zone"
import { getServerTime } from "@/lib/server-time"

export default async function AttendancePage() {


  const context = await measureServer("app.dashboard.faculty.attendance.context", () => getCurrentDashboardSession())


  if (!context) redirect("/auth/login")

  const supabase = await createSupabaseServerClient()
  const profile = context

  if (!profile || ![ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD].some(role => role === profile.role)) {
    redirect("/dashboard")
  }

  if (!profile.institution_id) redirect("/dashboard")
  const institutionId = profile.institution_id

  // Consolidated parallel batch: Fetch faculty assignments, programs, sections, subjects, joined students, and leave applications in ONE single Promise.all

  const [
    assignmentsRes,
    programsRes,
    sectionsRes,
    subjectsRes,
    studentsRes,
    leavesRes,
    institutionRes,
  ] = await measureServer("dashboard.faculty.attendance.data", () =>
    Promise.all([
      supabase
        .from("faculty_subjects")
        .select("subject_id, section_id, semester")
        .eq("faculty_id", profile.id)
        .eq("institution_id", institutionId),
      supabase
        .from("programs")
        .select("id, name")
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
        .from("students")
        .select(`
          id,
          institution_id,
          program_id,
          section_id,
          semester,
          registration_number,
          admission_year,
          dob,
          gender,
          users:users!id(id, name, email, role, profile_image_url)
        `)
        .eq("institution_id", institutionId)
        .order("id"),
      supabase
        .from("leave_applications")
        .select("id, student_id, section_id, advisor_id, from_date, to_date, reason, notes, status, created_at, approved_at, approved_by")
        .eq("institution_id", institutionId)
        .order("created_at", { ascending: false }),
      profile.organization_id
        ? supabase.from("institutions").select("academic_time_zone")
          .eq("id", institutionId).eq("organization_id", profile.organization_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ])
  )


  const facultyAssignments = assignmentsRes.data ?? []
  const programs = programsRes.data ?? []
  const sections = sectionsRes.data ?? []
  const allSubjects = subjectsRes.data ?? []
  const rawStudents = (studentsRes.data ?? [])
  const rawLeaves = leavesRes.data ?? []

  const assignedSubjectIds = new Set(facultyAssignments.map((row) => row.subject_id))

  const subjects = assignedSubjectIds.size > 0
    ? allSubjects.filter((s) => assignedSubjectIds.has(s.id))
    : allSubjects

  const students = rawStudents.map((s) => {
    const user = Array.isArray(s.users) ? s.users[0] : s.users
    return {
      ...s,
      name: user?.name || "Unknown",
      email: user?.email || "",
      role: user?.role || "",
      profile_image_url: user?.profile_image_url || null,
    }
  })

  // The advisor can have no teaching assignment. Resolve only identities for
  // these visible requests, and never populate the attendance roster with them.
  const canReview = profile.role === ROLES.FACULTY && !profile.isImpersonating
  const identityRes = canReview && rawLeaves.length
    ? await supabase.rpc("advisor_leave_identities", { p_leave_ids: rawLeaves.map((leave) => leave.id) })
    : { data: [] }
  type LeaveIdentity = { leave_id: string; student_name: string | null; registration_number: string | null }
  const identities = (identityRes.data ?? []) as LeaveIdentity[]
  const leaveIdentities = new Map(identities.map((identity) => [identity.leave_id, identity]))

  const studentMap = new Map(students.map((s) => [s.id, s]))
  const sectionMap = new Map((sections ?? []).map((sec) => [sec.id, sec.name]))

  const leaveApplications = (rawLeaves ?? []).map((leave) => {
    const st = studentMap.get(leave.student_id)
    const identity = leaveIdentities.get(leave.id)
    const identityResolved = Boolean(identity?.student_name?.trim())
    return {
      ...leave,
      identityResolved,
      studentName: identity?.student_name || st?.name || "Student",
      studentEmail: st?.email || "",
      studentProfileImageUrl: st?.profile_image_url || null,
      registrationNumber: identity?.registration_number || st?.registration_number || (identityResolved ? `Student ID ${leave.student_id}` : "—"),
      sectionName: sectionMap.get(leave.section_id) || "—",
    }
  })




  const now = await getServerTime()
  const clock = academicTimeContext(institutionRes.data?.academic_time_zone, now)

  return (
    <AttendanceClient
      facultyId={profile.id}
      institutionId={institutionId}
      academicTimeZone={clock.time_zone}
      initialDate={clock.today ?? now.toISOString().slice(0, 10)}
      programs={programs ?? []}
      sections={sections ?? []}
      subjects={subjects ?? []}
      mayReviewLeave={canReview}
      initialLeaveApplications={leaveApplications ?? []}
    />
  )
}
