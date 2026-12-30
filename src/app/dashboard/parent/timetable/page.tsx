import { campusCalendar } from "@/modules/timetable/campus-calendar"
import { getParentContext } from "@/lib/parent-context"
import ParentTimetableClient from "./timetable-client"

export const dynamic = "force-dynamic"

export default async function ParentTimetablePage() {
  const { profile, children: students, admin } = await getParentContext()

  const { events, timeZone, unavailable } = await campusCalendar(profile)
  const error = <p role="alert">The timetable could not be loaded. Please try again.</p>
  if (unavailable || !profile.institution_id) return error
  const linked = students.filter(c => c.institutionId === profile.institution_id)
  const sectionIds = [...new Set(linked.map(c => c.sectionId).filter(Boolean))] as string[]
  const multiWeek = profile.features.includes("multi_week_timetable")
  const [slotsData, weekData] = await Promise.all([
    sectionIds.length ? admin.from("timetable_slots")
      .select("section_id, semester, day, period, week_id, subjects:subject_id(id, name, code), faculty:faculty_id(id, name)")
      .in("section_id", sectionIds).eq("institution_id", profile.institution_id)
      : { data: [], error: null },
    multiWeek && sectionIds.length ? admin.from("timetable_weeks")
      .select("id, section_id, semester, week_number, title, start_date, end_date")
      .in("section_id", sectionIds).eq("institution_id", profile.institution_id)
      : { data: [], error: null },
  ])
  if (slotsData.error || weekData.error) return error
  const childTimetables = linked.map(child => {
    const belongs = (row: { section_id: string, semester: number }) =>
      row.section_id === child.sectionId && row.semester === child.semester
    const weeks = (weekData.data ?? []).filter(belongs)
    const slots = (slotsData.data ?? []).filter(belongs)
      .filter(s => multiWeek || !s.week_id)
      .map((s) => {
        const sub = Array.isArray(s.subjects) ? s.subjects[0] : s.subjects
        const fac = Array.isArray(s.faculty) ? s.faculty[0] : s.faculty
        return {
          section_id: s.section_id,
          week_id: s.week_id,
          day: s.day as string,
          period: s.period as number,
          subjectName: sub?.name ?? "—",
          subjectCode: sub?.code ?? "—",
          facultyName: fac?.name ?? "—",
        }
      })

    return { id: child.id, name: child.name, sectionName: child.sectionName,
      programName: child.programName, semester: child.semester, weeks, slots }
  })

  return (
    <ParentTimetableClient
      timeZone={timeZone}
      events={events}
      students={childTimetables}
    />
  )
}
