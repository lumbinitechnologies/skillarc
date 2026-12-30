import type { SupabaseClient } from "@supabase/supabase-js"
import { studentAttendanceRate } from "@/modules/attendance/student-rate"

type Counts = {
  assigned: number
  sessions: Set<string>
  present: number
  absent: number
  total: number
}

// Both queries run as the signed-in HOD. Current placement and historical
// class attendance have different sources. Never reassign past marks when
// the student's current section changes.
export async function readDepartmentCounts(db: SupabaseClient, campus: string, sectionIds: string[], withMarks = false) {
  const counts = new Map<string, Counts>()
  for (const id of sectionIds) counts.set(id, { assigned: 0, sessions: new Set(), present: 0, absent: 0, total: 0 })
  if (!counts.size) return counts

  const size = 500
  for (let offset = 0; ; offset += size) {
    const { data } = await db.from("students").select("section_id").eq("institution_id", campus)
      .order("id").range(offset, offset + size - 1).throwOnError()
    for (const student of data) {
      const section = counts.get(student.section_id)
      if (section) section.assigned++
    }
    if (data.length < size) break
  }
  if (!withMarks) return counts

  for (let offset = 0; ; offset += size) {
    const { data } = await db.from("attendance_records")
      .select("session_id,status,attendance_sessions!inner(section_id)")
      .neq("status", "NOT_MARKED").order("id").range(offset, offset + size - 1).throwOnError()
    for (const row of data) {
      const meeting = Array.isArray(row.attendance_sessions) ? row.attendance_sessions[0] : row.attendance_sessions
      const section = counts.get(meeting?.section_id)
      if (!section) continue
      section.sessions.add(row.session_id)
      section.total++
      if (["PRESENT", "LATE", "APPROVED_ABSENCE", "EXCUSED"].includes(row.status)) section.present++
      if (row.status === "ABSENT") section.absent++
    }
    if (data.length < size) break
  }
  return counts
}

export function sectionSummary(counts: Counts) {
  return {
    studentCount: counts.assigned,
    totalClasses: counts.sessions.size,
    present: counts.present,
    absent: counts.absent,
    rate: counts.total > 0 ? studentAttendanceRate(counts.present, counts.total) : null,
  }
}
