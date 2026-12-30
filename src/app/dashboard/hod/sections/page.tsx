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

  // Student counts are real-time (change constantly) — not cached
  const sectionIds = rawSections.map((s) => s.id)
  const studentCountRes = sectionIds.length
    ? await db.from("students").select("section_id").in("section_id", sectionIds)
    : { data: [] }

  const studentRows = (studentCountRes.data ?? [])
  const countMap: Record<string, number> = {}
  for (const r of studentRows) {
    countMap[r.section_id] = (countMap[r.section_id] ?? 0) + 1
  }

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
      studentCount: countMap[s.id] ?? 0,
    }
  })

  return (
    <HodSectionsClient
      hodName={profile.name ?? "HOD"}
      sections={sections}
    />
  )
}

