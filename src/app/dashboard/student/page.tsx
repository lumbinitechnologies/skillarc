import { studentAttendanceRate } from "@/modules/attendance/student-rate"
import { relationOne } from "@/lib/academic-content-types"
import { getServerTime } from "@/lib/server-time"
import { redirect } from "next/navigation"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { ROLES } from "@/constants/roles"
import StudentPage from "./student-dashboard-client"
import { getCurrentDashboardSession } from "@/lib/dashboard-session"
import { measureServer } from "@/lib/perf"

export const dynamic = "force-dynamic"

export default async function DashboardPage() {


  const context = await measureServer("app.dashboard.student.context", () => getCurrentDashboardSession())


  if (!context) redirect("/auth/login")
  if (context.role !== ROLES.STUDENT) redirect("/dashboard")

  const supabase = await createSupabaseServerClient()

  // Consolidated parallel batch: Fetch student, timetable_slots, timetable_weeks, attendance, and institution in ONE single Promise.all

  const [studentRes, timetableRes, weeksRes, attendanceRes, institutionRes] = await measureServer(
    "dashboard.student.overview.data",
    () =>
      Promise.all([
        supabase
          .from("students")
          .select("id, section_id, semester, program_id, registration_number, admission_year, sections(id, name, semester, program_id), programs(name)")
          .eq("id", context.id)
          .maybeSingle(),
        supabase
          .from("timetable_slots")
          .select("day, period, week_id, subject_id, faculty_id, subjects(id, name, code), users!faculty_id(id, name)")
          .eq("institution_id", context.institution_id)
          .order("day")
          .order("period"),
        context.institution_id && context.features.includes("multi_week_timetable")
          ? supabase
              .from("timetable_weeks")
              .select("id, start_date, end_date")
              .eq("institution_id", context.institution_id)
          : Promise.resolve({ data: [] }),
        supabase
          .from("attendance_records")
          .select("status, attendance_sessions!inner(section_id, subject_id)")
          .eq("student_id", context.id),
        supabase
          .from("institutions")
          .select("id, name")
          .eq("id", context.institution_id)
          .maybeSingle(),
      ])
  )


  const studentData = studentRes.data
  const section = relationOne(studentData?.sections)
  const program = relationOne(studentData?.programs)
  const institution = institutionRes.data
  const allSlots = (timetableRes.data ?? [])
  const weeksData = (weeksRes.data ?? [])
  const attendanceRecords = attendanceRes.data ?? []

  // Determine active week in-memory without any sequential database round-trips
  let activeWeekId: string | null = null
  if (weeksData.length > 0) {
    const today = (await getServerTime()).toISOString().split("T")[0]
    const currentWeek = weeksData.find((w) => w.start_date <= today && today <= w.end_date)
    if (currentWeek) {
      activeWeekId = currentWeek.id
    }
  }

  // Filter slots for active week, falling back to default template slots (week_id === null)
  let timetableRows = activeWeekId ? allSlots.filter((s) => s.week_id === activeWeekId) : []
  if (timetableRows.length === 0) {
    timetableRows = allSlots.filter((s) => !s.week_id)
  }





  const sectionName = section?.name ?? "Not assigned"
  const programName = program?.name ?? "Not assigned"
  const sectionSemester = section?.semester ?? studentData?.semester ?? null

  // Extract distinct subjects and faculty from joined timetable slots
  const subjectMap = new Map<string, { id: string; name: string; code: string }>()
  const facultyMap = new Map<string, string>()

  timetableRows.forEach((slot) => {
    const sub = Array.isArray(slot.subjects) ? slot.subjects[0] : slot.subjects
    const fac = Array.isArray(slot.users) ? slot.users[0] : slot.users
    if (sub?.id) {
      subjectMap.set(sub.id, { id: sub.id, name: sub.name, code: sub.code })
    }
    if (slot.faculty_id && fac?.name) {
      facultyMap.set(slot.faculty_id, fac.name)
    }
  })

  // Per-subject attendance calculations
  const subjectAttendanceMap = new Map<string, { present: number; absent: number; late: number; total: number }>()
  attendanceRecords.forEach((record) => {
    const subId = relationOne(record.attendance_sessions)?.subject_id
    if (!subId) return
    const cur = subjectAttendanceMap.get(subId) || { present: 0, absent: 0, late: 0, total: 0 }
    if (record.status !== "NOT_MARKED") {
      cur.total += 1
      if (record.status === "PRESENT" || record.status === "APPROVED_ABSENCE" || record.status === "EXCUSED") {
        cur.present += 1
      } else if (record.status === "ABSENT") {
        cur.absent += 1
      } else if (record.status === "LATE") {
        cur.late += 1
      }
    }
    subjectAttendanceMap.set(subId, cur)
  })

  const formattedSubjects = Array.from(subjectMap.values()).map((subject) => {
    const subAtt = subjectAttendanceMap.get(subject.id) || { present: 0, absent: 0, late: 0, total: 0 }
    const effectivePresent = subAtt.present + subAtt.late
    const rate = studentAttendanceRate(effectivePresent, subAtt.total)
    const facultySlot = timetableRows.find((slot) => slot.subject_id === subject.id)
    return {
      id: subject.id,
      name: subject.name,
      code: subject.code,
      facultyName: (facultySlot?.faculty_id && facultyMap.get(facultySlot.faculty_id)) || "Faculty pending",
      attendanceRate: rate,
      attendedClasses: effectivePresent,
      totalClasses: subAtt.total,
    }
  })

  const todayName = (await getServerTime()).toLocaleDateString("en-US", { weekday: "long" })

  const schedule = timetableRows.map((slot) => {
    const sub = Array.isArray(slot.subjects) ? slot.subjects[0] : slot.subjects
    const fac = Array.isArray(slot.users) ? slot.users[0] : slot.users
    return {
      day: slot.day,
      period: slot.period,
      subjectName: sub?.name ?? "Subject pending",
      subjectCode: sub?.code ?? "—",
      facultyName: fac?.name ?? "Faculty pending",
    }
  })

  const todaySchedule = schedule.filter((slot) => slot.day === todayName)
  const upcomingSchedule = schedule.filter((slot) => slot.day !== todayName).slice(0, 4)

  const totalAttendance = attendanceRecords?.filter((r) => r.status !== "NOT_MARKED").length ?? 0
  const presentCount = attendanceRecords?.filter((record) => record.status === "PRESENT" || record.status === "APPROVED_ABSENCE" || record.status === "EXCUSED").length ?? 0
  const absentCount = attendanceRecords?.filter((record) => record.status === "ABSENT").length ?? 0
  const lateCount = attendanceRecords?.filter((record) => record.status === "LATE").length ?? 0
  const effectivePresent = presentCount + lateCount
  const attendanceRate = studentAttendanceRate(effectivePresent, totalAttendance)

  // 75% Criteria calculations
  const safeBuffer = attendanceRate >= 75 && totalAttendance > 0
    ? Math.max(0, Math.floor((effectivePresent - 0.75 * totalAttendance) / 0.75))
    : 0
  const requiredClasses = attendanceRate < 75 && totalAttendance > 0
    ? Math.max(0, Math.ceil((0.75 * totalAttendance - effectivePresent) / 0.25))
    : 0

  return (
    <StudentPage
      student={{
        name: context.name ?? context.email ?? "Student",
        email: context.email ?? "",
        institution: institution?.name ?? "Institution",
        sectionName,
        programName,
        semester: sectionSemester,
        registrationNumber: studentData?.registration_number ?? "",
        phone: context.phone ?? "",
        admissionYear: studentData?.admission_year ?? null,
      }}
      subjects={formattedSubjects}
      schedule={todaySchedule}
      upcomingSchedule={upcomingSchedule}
      attendance={{
        rate: attendanceRate,
        total: totalAttendance,
        present: presentCount,
        absent: absentCount,
        late: lateCount,
        safeBuffer,
        requiredClasses,
      }}
    />
  )
}
