import { readDepartmentCounts } from "@/modules/attendance/section-summary"
import { getHodContext } from "@/lib/hod-context"
import HodSectionsClient from "./sections-client"

export const dynamic = "force-dynamic"

export default async function HodSectionsPage() {
  const { db, institutionId, profile } = await getHodContext()

  // Campus-wide cached data would bypass the signed-in HOD's policies.
  const { data: rawSections, error } = await db.from("sections")
    .select("id, name, semester, programs:program_id(id, name), advisor:users!sections_faculty_advisor_id_fkey(name, email)")
    .eq("institution_id", institutionId)
    .order("name")
  if (error) throw error

  const counts = await readDepartmentCounts(db, institutionId, rawSections.map(s => s.id))

  const sections = rawSections.map((s) => {
    const program = Array.isArray(s.programs) ? s.programs[0] : s.programs
    const advisor = Array.isArray(s.advisor) ? s.advisor[0] : s.advisor
    return {
      id: s.id,
      name: s.name,
      semester: s.semester,
      programName: program?.name ?? "—",
      advisorName: advisor?.name ?? "Not assigned",
      advisorEmail: advisor?.email ?? "",
      studentCount: counts.get(s.id)?.assigned ?? 0,
    }
  })

  return (
    <HodSectionsClient
      hodName={profile.name ?? "HOD"}
      sections={sections}
    />
  )
}

