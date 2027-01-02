import { getProgramHeadContext } from "@/lib/program-head-context"
import ProgramHeadDashboardClient from "./program-head-dashboard-client"

export const dynamic = "force-dynamic"

export default async function ProgramHeadDashboardPage() {
  const { db, profile, programs, institutionId } = await getProgramHeadContext()
  const [campus, sections, students, subjects] = await Promise.all([
    db.from("institutions").select("name").eq("id", institutionId).maybeSingle(),
    db.from("sections").select("id, name").eq("institution_id", institutionId).in("program_id", programs).order("name"),
    db.from("students").select("section_id").eq("institution_id", institutionId).in("program_id", programs),
    db.from("subjects").select("id, name, code").eq("institution_id", institutionId).in("program_id", programs).order("name"),
  ])
  if (sections.error || students.error || subjects.error) throw new Error("Program overview could not be loaded")
  const counts = new Map<string, number>()
  for (const student of students.data) {
    if (student.section_id) counts.set(student.section_id, (counts.get(student.section_id) ?? 0) + 1)
  }
  return (
    <ProgramHeadDashboardClient
      programHead={{ name: profile.name ?? profile.email ?? "Program Head", email: profile.email ?? "", institution: campus.data?.name ?? "Institution" }}
      stats={{ studentsCount: students.data.length, coursesCount: subjects.data.length }}
      courses={subjects.data}
      cohorts={sections.data.map(section => ({ ...section, students: counts.get(section.id) ?? 0 }))}
      assigned={programs.length > 0}
    />
  )
}
