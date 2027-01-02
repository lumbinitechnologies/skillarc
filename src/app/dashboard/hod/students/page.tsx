import { getHodContext } from "@/lib/hod-context"
import HodStudentsClient from "./students-client"

export const dynamic = "force-dynamic"

export default async function HodStudentsPage() {
  const { db, institutionId, profile } = await getHodContext()

  const [studentsRes, sectionsRes] = await Promise.all([
    db
      .from("users")
      .select("id, name, email, phone, created_at")
      .eq("institution_id", institutionId)
      .eq("role", "STUDENT")
      .order("name"),
    db
      .from("sections")
      .select("id, name, semester, programs:program_id(id, name)")
      .eq("institution_id", institutionId)
      .order("name"),
  ])

  const users = (studentsRes.data ?? [])
  const sections = (sectionsRes.data ?? [])

  // Fetch student records to get section mapping
  const studentIds = users.map((u) => u.id)
  const studentRecordsRes = studentIds.length
    ? await db
        .from("students")
        .select("id, section_id, registration_number, semester, admission_year")
        .in("id", studentIds)
    : { data: [] }

  const studentRecords = (studentRecordsRes.data ?? [])

  const usersById = new Map(users.map(user => [user.id, user]))
  const students = studentRecords.flatMap((rec) => {
    const u = usersById.get(rec.id)
    if (!u) return []
    const section = sections.find((s) => s.id === rec?.section_id)
    const program = Array.isArray(section?.programs) ? section.programs[0] : section?.programs
    return [{
      id: u.id,
      name: u.name ?? "—",
      email: u.email ?? "—",
      phone: u.phone ?? "",
      registrationNumber: rec?.registration_number ?? "—",
      semester: section?.semester ?? rec?.semester ?? null,
      admissionYear: rec?.admission_year ?? null,
      sectionName: section?.name ?? "—",
      programName: program?.name ?? "—",
      joinedAt: u.created_at,
    }]
  }).sort((first, second) => first.name.localeCompare(second.name))

  const sectionSummaries = sections.map((s) => {
    const prog = Array.isArray(s.programs) ? s.programs[0] : s.programs
    const count = studentRecords.filter((r) => r.section_id === s.id).length
    return { id: s.id, name: s.name, semester: s.semester, programName: prog?.name ?? "—", count }
  })

  return (
    <HodStudentsClient
      hodName={profile.name ?? "HOD"}
      students={students}
      sectionSummaries={sectionSummaries}
      totalCount={students.length}
    />
  )
}
