import { getParentContext } from "@/lib/parent-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import ParentGradesClient from "./grades-client"

export const dynamic = "force-dynamic"

export default async function ParentGradesPage() {
  const { profile, children: students } = await getParentContext()
  const session = await createSupabaseServerClient()

  const studentIds = students.map((c) => c.id)

  const submissionsRes = studentIds.length
    ? await session
        .from("submissions")
        .select(`
          student_id, grade, status, feedback, submitted_at,
          assignments:assignment_id(
            id, title, max_score, due_date, subject_id,
            subjects:subject_id(id, name, code)
          )
        `)
        .in("student_id", studentIds)
        .eq("status", "graded")
        .not("grade", "is", null)
    : { data: [], error: null }

  const entriesRes = studentIds.length ? await session
    .from("grade_entries")
    .select(`student_id, grade:score, feedback, submitted_at:graded_at,
      assignments:column_id!inner(id,title,max_score,subject_id,is_active,subjects:subject_id(id,name,code))`)
    .in("student_id",studentIds)
    .eq("assignments.is_active",true)
    .not("score","is",null)
    : { data: [], error: null }
  if (submissionsRes.error || entriesRes.error) throw new Error("Published results could not be loaded.")
  const raw = [...(submissionsRes.data ?? []), ...(entriesRes.data ?? [])]

  const childGrades = students.map((child) => {
    const records = raw
      .filter((s) => s.student_id === child.id)
      .map((s) => {
        const assignment = Array.isArray(s.assignments) ? s.assignments[0] : s.assignments
        const subject = Array.isArray(assignment?.subjects) ? assignment.subjects[0] : assignment?.subjects
        return {
          subjectId: assignment?.subject_id,
          assignmentTitle: assignment?.title ?? "—",
          subjectName: subject?.name ?? "—",
          subjectCode: subject?.code ?? "—",
          maxMarks: assignment?.max_score ?? null,
          grade: s.grade,
          feedback: s.feedback ?? null,
          submittedAt: s.submitted_at,
          percentage: assignment?.max_score && s.grade !== null
            ? Math.round((Number(s.grade) / Number(assignment.max_score)) * 100)
            : null,
        }
      })

    // Group by subject
    const bySubject: Record<string, { name: string; code: string; grades: typeof records }> = {}
    for (const r of records) {
      const key = r.subjectId ?? r.subjectCode
      if (!bySubject[key]) bySubject[key] = { name: r.subjectName, code: r.subjectCode, grades: [] }
      bySubject[key].grades.push(r)
    }

    const pointsPercentage = (items:typeof records) => {
      const max = items.reduce((total,r)=>total + Number(r.maxMarks ?? 0),0)
      const marks = items.reduce((total,r)=>total + Number(r.grade ?? 0),0)
      return max > 0 ? marks*100/max : null
    }
    const subjectSummaries = Object.values(bySubject).map((s) => {
      const pct = pointsPercentage(s.grades)
      const avg = pct == null ? null : Math.round(pct)
      return { ...s, avg }
    })

    const average = pointsPercentage(records)?.toFixed(1) ?? null
    return { ...child, records, subjectSummaries, average }
  })

  return (
    <ParentGradesClient
      parentName={profile.name ?? "Parent"}
      students={childGrades}
    />
  )
}
