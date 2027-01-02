"use server"

import { revalidatePath } from "next/cache"
import { getAttendancePeriods } from "./period-picker-action"
import { getCurrentUserContext } from "@/lib/user-context"
import type { AttendanceStudent, AttendanceSessionStats } from "@/lib/academic-content-types"
import { studentAttendanceRate } from "@/modules/attendance/student-rate"
import { isCalendarDate } from "@/modules/mobile/student/academic-time"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"

interface Selection {
  sectionId: string
  subjectId: string
  attendanceDate: string
  period: number | null
}

interface Register {
  roster: AttendanceStudent[]
  sessionId: string | null
  revision: number
  sessionNotes: string
  facultyName: string | null
  canEdit: boolean
  advisories: boolean
  records: Record<string, string>
  notes: Record<string, string>
  rates: Record<string, { rate: number, total: number, missed: number }>
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const statuses = new Map([
  ["PRESENT", "Present"],
  ["ABSENT", "Absent"],
  ["LATE", "Late"],
  ["APPROVED_ABSENCE", "Approved Absence"],
  ["EXCUSED", "Approved Absence"],
])
const allowed = ["FACULTY", "HOD", "PROGRAM_HEAD", "INSTITUTION_ADMIN"]

async function staff() {
  const actor = await getCurrentUserContext()
  if (!actor?.is_active || actor.isImpersonating || !actor.institution_id ||
    !actor.organization_id || !allowed.includes(actor.role)) return null
  return actor
}

function validSelection(input: Selection) {
  return !!input && uuid.test(input.sectionId) && uuid.test(input.subjectId)
    && typeof input.attendanceDate === "string" && isCalendarDate(input.attendanceDate)
    && (input.period === null || (Number.isSafeInteger(input.period) && input.period >= 1))
}

export async function getRegisterSetupAction(sectionId: string, subjectId: string, attendanceDate: string) {
  const [result, preview] = await Promise.all([
    getAttendancePeriods(sectionId, subjectId, attendanceDate),
    readRegisterAction({ sectionId, subjectId, attendanceDate, period: null }),
  ])
  if ("error" in result) return { result, roster: [] }
  if ("error" in preview) return { result: { error: preview.error }, roster: [] }
  return { result, roster: preview.roster }
}

export async function readRegisterAction(input: Selection): Promise<Register | {error:string}> {
  const actor = await staff()
  if (!actor || !validSelection(input)) return { error: "Choose a valid class, subject and date." }
  const { data, error } = await createSupabaseAdminClient().rpc("attendance_sheet", {
    p_actor: actor.id, p_section: input.sectionId, p_subject: input.subjectId,
    p_date: input.attendanceDate, p_period: input.period,
  })
  if (error || !Array.isArray(data?.roster)) {
    if (error?.code === "23505") return { error: "Another subject already occupies this period." }
    if (error?.code === "23514") return { error: "Multiple sessions require administrator review." }
    if (error?.code === "42501") return { error: "You do not have access to this register." }
    return { error: "Attendance could not be loaded. Try again." }
  }
  const records: Register["records"] = {}
  const notes: Register["notes"] = {}
  const rates: Register["rates"] = {}
  for (const mark of data.marks ?? []) {
    const status = statuses.get(mark.status)
    if (!status || mark.student_id in records) return { error: "Check duplicate or unrecognized marks before editing." }
    records[mark.student_id] = status
    if (mark.notes) notes[mark.student_id] = mark.notes
  }
  for (const student of data.roster) {
    const counts = data.counts?.[student.id]
    if (counts) rates[student.id] = { ...counts, rate: studentAttendanceRate(counts.total-counts.missed, counts.total) }
  }
  return {
    records, notes, rates, advisories: data.advisories === true, roster: data.roster, facultyName: data.facultyName ?? null,
    sessionId: data.sessionId ?? null, revision: data.revision ?? 0,
    sessionNotes: data.sessionNotes ?? "", canEdit: data.canEdit === true,
  }
}

type SaveInput = Selection & Pick<Register, "records" | "notes" | "sessionId" | "revision" | "sessionNotes"> & { reason: string }

export async function saveAttendanceAction(input: SaveInput) {
  const actor = await staff()
  if (!actor) return { error: "You no longer have access to this register." }
  if (!validSelection(input) || input.period === null ||
      !Number.isSafeInteger(input.revision) || input.revision < 0 ||
      !(input.sessionId === null || uuid.test(input.sessionId)) ||
      typeof input.reason !== "string" || typeof input.sessionNotes !== "string" ||
      !input.records || typeof input.records !== "object" || !input.notes || typeof input.notes !== "object")
    return { error: "Check the selection and try again." }
  if (input.sessionId && !input.reason.trim()) return { error: "Explain the correction before saving." }

  const records = []
  for (const [id, value] of Object.entries(input.records)) {
    const status = [...statuses].find(([,label]) => label === value)?.[0]
    const notes = input.notes[id] ?? ""
    if (!uuid.test(id) || !status || typeof notes !== "string") return { error: "Check each attendance mark." }
    records.push({ student_id: id, status, notes })
  }
  if (!records.length) return { error: "Select at least one student status before saving." }
  const db = await createSupabaseServerClient()
  const { error } = await db.rpc("save_attendance_register", {
    p_section: input.sectionId, p_subject: input.subjectId, p_date: input.attendanceDate, p_period: input.period,
    p_session: input.sessionId, p_revision: input.revision, p_reason: input.reason.trim(),
    p_notes: input.sessionNotes, p_records: records,
  })
  if (error) {
    switch (error.code) {
      case "40001":
      case "23514":
        return { error: "The register changed. Reload it before saving.", stale: true }
      case "42501": return { error: "You no longer have access to edit this register.", stale: true }
      case "22008": return { error: "Attendance cannot be recorded for future dates." }
      case "P0002": return { error: "No attendance details have changed." }
      default: return { error: "Unable to save. Review your selection, marks and notes." }
    }
  }
  revalidatePath("/dashboard/faculty/attendance")
  revalidatePath("/dashboard/institution-admin/attendance")
  revalidatePath("/dashboard/institution-admin/warnings")
  revalidatePath("/dashboard/student/attendance")
  revalidatePath("/dashboard/parent/attendance")
  return { saved: true }
}

async function campusSummary(advisories: boolean) {
  const actor = await staff()
  if (actor?.role !== "INSTITUTION_ADMIN") throw new Error("Campus administrator access required.")
  const { data, error } = await createSupabaseAdminClient().rpc("campus_attendance_summary", {
    p_actor: actor.id, p_advisories: advisories,
  })
  if (error?.code === "42501" && advisories) return null
  if (error || !Array.isArray(data)) throw new Error("Campus attendance could not be loaded.")
  return data
}

export async function getInstitutionAllAttendanceAnalyticsAction(): Promise<AttendanceSessionStats[]> {
  return (await campusSummary(false)) ?? []
}

export async function getAttendanceAdvisories(): Promise<Array<{
  name: string, id: string, registration_number: string | null, attended: number, total: number,
}> | null> {
  return campusSummary(true)
}

export async function reviewLeaveApplicationAction({
  leaveId,
  status,
}: {
  leaveId: string
  status: "APPROVED" | "REJECTED"
}) {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { success: false, error: "Please sign in again to review leave requests." }
  }

  if (status !== "APPROVED" && status !== "REJECTED") {
    return { success: false, error: "Invalid leave decision." }
  }

  // The database checks the current section advisor and stamps the actor/time.
  const { data: saved, error: updateErr } = await supabase
    .from("leave_applications")
    .update({ status })
    .eq("id", leaveId)
    .select("id, status")
    .maybeSingle()

  if (updateErr || saved?.id !== leaveId || saved.status !== status) {
    return { success: false, error: "The decision was not saved. Refresh and try again." }
  }

  revalidatePath("/dashboard/faculty/attendance")
  revalidatePath("/dashboard/student/attendance")

  return { success: true }
}
