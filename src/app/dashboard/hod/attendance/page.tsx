import { readDepartmentCounts, sectionSummary } from "@/modules/attendance/section-summary"
import { getHodContext } from "@/lib/hod-context"
import HodAttendanceClient from "./attendance-client"

export const dynamic = "force-dynamic"

export default async function HodAttendancePage() {
  const { db, institutionId, profile } = await getHodContext()

  // The signed-in HOD can see only their department.
  const sectionsRes = await db
    .from("sections")
    .select("id, name, semester, programs:program_id(id, name)")
    .eq("institution_id", institutionId)
    .order("name")

  if (sectionsRes.error) throw sectionsRes.error
  const rawSections = sectionsRes.data
  const counts = await readDepartmentCounts(db, institutionId, rawSections.map(s => s.id), true)
  const sectionStats = rawSections.map((sec) => {
    const prog = Array.isArray(sec.programs) ? sec.programs[0] : sec.programs
    return {
      id: sec.id, name: sec.name, semester: sec.semester, programName: prog?.name ?? "—",
      ...sectionSummary(counts.get(sec.id)!),
    }
  })

  return (
    <HodAttendanceClient
      hodName={profile.name ?? "HOD"}
      sectionStats={sectionStats}
    />
  )
}
