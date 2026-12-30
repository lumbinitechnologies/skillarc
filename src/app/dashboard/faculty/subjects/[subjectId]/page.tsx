import type { AcademicStudent } from "@/lib/academic-content-types"
import { redirect } from "next/navigation"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { ROLES } from "@/constants/roles"
import { attendanceClock } from "@/modules/attendance/clock"
import { FacultySubjectDetailClient } from "./faculty-subject-detail-client"
import { getProjectsBySubjectAction } from "@/app/actions/project-groups"
import { getSubjectAnnouncementsAction } from "@/app/actions/announcements"
import {
  getGradeColumnsBySubjectAction,
  getGradeEntriesBySubjectAction,
} from "@/app/actions/gradebook"
import { authorizedResults } from "@/app/actions/results"
import { getCurrentDashboardSession } from "@/lib/dashboard-session"
import { canManageAcademicSubject } from "@/lib/assignment-authorization"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"

export const dynamic = "force-dynamic"

interface PageProps {
  params: Promise<{
    subjectId: string
  }>
}

export default async function FacultySubjectDetailPage({ params }: PageProps) {
  const { subjectId } = await params
  const context = await getCurrentDashboardSession()
  if (!context) redirect("/auth/login")
  if (![ROLES.FACULTY, ROLES.HOD, ROLES.PROGRAM_HEAD].some(role => role === context.role)) redirect("/dashboard")

  const supabase = await createSupabaseServerClient()
  const profile = context

  const [subjectResult, slotsResult, announcementItems, clock, assignmentsForActor] = await Promise.all([
    supabase.from("subjects").select("id, name, code").eq("id", subjectId).single(),
    supabase.from("timetable_slots").select("section_id, semester").eq("faculty_id", context.id).eq("subject_id", subjectId),
    getSubjectAnnouncementsAction(subjectId),
    attendanceClock(context.institution_id),
    supabase.from("faculty_subjects").select("section_id")
      .eq("faculty_id", context.id).eq("subject_id", subjectId),
  ])
  const subject = subjectResult.data

  if (!subject) {
    redirect("/dashboard/faculty/subjects")
  }

  if (context.isImpersonating || !await canManageAcademicSubject(context.id, subjectId)) {
    redirect("/dashboard/faculty/subjects")
  }

  // Keep answer keys server-only until the session has selected the exact
  // worksheets an instructor is entitled to manage.
  const { data: visible } = await supabase.from("assignments").select("id").eq("subject_id", subjectId)
  const { data: assignmentsResult = [] } = visible?.length ? await createSupabaseAdminClient()
    .from("assignments")
    .select("*")
    .eq("subject_id", subjectId)
    .in("id", visible.map(row => row.id))
    .order("created_at", { ascending: false }) : { data: [] }

  // 2. Fetch Sections taught by this faculty for this subject
  const slots = slotsResult.data

  const teaching = assignmentsForActor.data ?? []
  // A class may have an assigned teacher before timetable slots are created.
  const assigned = teaching.map(row => row.section_id).filter(Boolean)
  const scheduled = (slots ?? []).map(row => row.section_id).filter(Boolean)
  const sectionIds = Array.from(new Set(teaching.some(row => !row.section_id)
    ? [...assigned, ...scheduled] : assigned)) as string[]

  // Fetch sections details
  const { data: sections = [] } = sectionIds.length
    ? await supabase
        .from("sections")
        .select("id, name")
        .in("id", sectionIds)
    : { data: [] }

  const assignments = assignmentsResult ?? []

  const assignmentIds = (assignments ?? []).map((a) => a.id)

  // 4. Fetch Submissions for these assignments
  const { data: submissionsRaw = [] } = assignmentIds.length
    ? await supabase
        .from("submissions")
        .select("*")
        .in("assignment_id", assignmentIds)
    : { data: [] }

  // A cached navigation feature must not decide access after revocation.
  const { data: flags } = context.organization_id ? await createSupabaseAdminClient()
    .from("organizations").select("features").eq("id",context.organization_id).maybeSingle()
    : { data:null }
  const comparisonEnabled = flags?.features?.includes("plagiarism") === true && teaching.length > 0
  const subIds = (submissionsRaw || []).map((s) => s.id)
  type ComparisonRecord = {submission_id:string;revision:number;plagiarism_rate:number;compared:number}
  const { data: verifications } = comparisonEnabled && subIds.length
    ? await supabase.rpc("my_course_comparisons",{p_submissions:subIds}) : {data:[]}
  const submissions = (submissionsRaw || []).map((s) => {
    const v = (verifications as ComparisonRecord[] | null)?.find(ver=>ver.submission_id===s.id && ver.revision===s.revision)
    return {...s,plagiarism_rate:v ? Number(v.plagiarism_rate) : null,compared:v?.compared}
  })

  // 5. Fetch Students enrolled in the sections taught
  let students: AcademicStudent[] = []
  if (sectionIds.length) {
    const { data: studentRecords } = await supabase
      .from("students")
      .select("id, section_id, registration_number")
      .in("section_id", sectionIds)

    if (studentRecords?.length) {
      const sIds = studentRecords.map((s) => s.id)
      const { data: userRecords } = await supabase
        .from("users")
        .select("id, name, email, profile_image_url")
        .in("id", sIds)
        .order("name")

      students = (studentRecords || []).map((st) => {
        const u = (userRecords || []).find((usr) => usr.id === st.id)
        return {
          id: st.id,
          name: u?.name || "Unknown",
          email: u?.email || "",
          profile_image_url: u?.profile_image_url || null,
          section_id: st.section_id,
          registration_number: st.registration_number,
        }
      })
    }
  }

  const classroomSections = (sections ?? []).filter(section =>
    teaching?.some(row => !row.section_id || row.section_id === section.id))
  // 6. Fetch Meetings for this subject
  const { data: meetings = [] } = await supabase
    .from("meetings")
    .select("*")
    .eq("subject_id", subjectId)
    .order("created_at", { ascending: false })

  // 7. Fetch Project Groups for this subject
  const projects = await getProjectsBySubjectAction(subjectId)

  // 8. Fetch custom gradebook columns and entries
  const [gradeColumns, gradeEntries, resultEvents] = await Promise.all([
    getGradeColumnsBySubjectAction(subjectId),
    getGradeEntriesBySubjectAction(subjectId),
    authorizedResults(subjectId),
  ])

  return (
    <FacultySubjectDetailClient
      clock={clock}
      facultyId={context.id}
      facultyName={profile.name}
      institutionId={profile.institution_id ?? ""}
      subject={subject}
      announcements={announcementItems ?? []}
      sections={sections ?? []}
      assignments={assignments ?? []}
      submissions={submissions ?? []}
      students={students ?? []}
      classroomSections={classroomSections}
      comparisonEnabled={comparisonEnabled}
      videoEnabled={context.features.includes("video_call") && classroomSections.length > 0 && !context.isImpersonating}
      meetings={meetings ?? []}
      projects={projects ?? []}
      resultEvents={resultEvents}
      gradeColumns={gradeColumns}
      gradeEntries={gradeEntries}
    />
  )
}
