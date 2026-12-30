import { getHodContext } from "@/lib/hod-context"
import HodFacultyClient from "./faculty-client"

export const dynamic = "force-dynamic"

export default async function HodFacultyPage() {
  const { db, institutionId, profile } = await getHodContext()

  const facultyRes = await db
    .from("users")
    .select("id, name, email, phone, created_at")
    .eq("department_id", profile.department_id)
    .eq("institution_id", institutionId)
    .in("role", ["FACULTY", "HOD", "PROGRAM_HEAD"])
    .order("name")

  const faculty = (facultyRes.data ?? [])
  const facultyIds = faculty.map((f) => f.id)

  const [subjectsRes, usersRoleRes] = await Promise.all([
    facultyIds.length
      ? db
          .from("faculty_subjects")
          .select("faculty_id, subject_id, subjects:subject_id(id, name, code), sections:section_id(id, name)")
          .in("faculty_id", facultyIds)
      : Promise.resolve({ data: [] }),
    facultyIds.length
      ? db
          .from("users")
          .select("id, role")
          .in("id", facultyIds)
      : Promise.resolve({ data: [] }),
  ])

  const fsRows = (subjectsRes.data ?? [])
  const roleMap = Object.fromEntries(((usersRoleRes.data ?? [])).map((u) => [u.id, u.role]))

  const enriched = faculty.map((f) => {
    const assignments = fsRows.filter((r) => r.faculty_id === f.id).map((r) => {
      const sub = Array.isArray(r.subjects) ? r.subjects[0] : r.subjects
      const sec = Array.isArray(r.sections) ? r.sections[0] : r.sections
      return { subjectName: sub?.name ?? "—", subjectCode: sub?.code ?? "—", sectionName: sec?.name ?? "—" }
    })
    return {
      id: f.id,
      name: f.name ?? "—",
      email: f.email ?? "—",
      phone: f.phone ?? "",
      role: roleMap[f.id] ?? "FACULTY",
      joinedAt: f.created_at,
      subjectCount: assignments.length,
      assignments,
    }
  })

  return (
    <HodFacultyClient
      hodName={profile.name ?? "HOD"}
      faculty={enriched}
    />
  )
}
