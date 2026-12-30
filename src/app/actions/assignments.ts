"use server"

import type { QuizQuestion, CodingTestCase } from "@/lib/academic-content-types"

import { createSupabaseServerClient } from "@/lib/supabase-server"
import { revalidatePath } from "next/cache"
import { dispatchNotification, dispatchBatchNotifications } from "@/lib/notification-service"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { syncAssignmentKnowledge, archiveAssignmentKnowledge } from "@/lib/knowledge/assignment"
import { canManageAcademicSubject, getActiveActorProfile, getManagedAssignment } from "@/lib/assignment-authorization"
import { parsePrivateStoragePath } from "@/lib/private-storage"
import { assignmentDeadline, parseExplicitInstant } from "@/lib/assignment-deadline"

export async function createAssignmentAction(data: {
  subject_id: string
  faculty_id: string
  title: string
  description: string
  due_date: string | null
  type: string
  max_score: number
  questions: QuizQuestion[] | null
  language: string | null
  test_cases: CodingTestCase[] | null
  section_ids: string[]
  files: string[] | null
}) {
  const supabase = await createSupabaseServerClient()

  if (!data.title || !data.title.trim()) {
    return { success: false, error: "Assignment title is required." }
  }

  if (!data.section_ids || data.section_ids.length === 0) {
    return { success: false, error: "At least one target section must be selected." }
  }

  const { data: { user } } = await supabase.auth.getUser()
  const actor = user ? await getActiveActorProfile(user.id) : null
  const admin = createSupabaseAdminClient()
  const [{ data: subject }, selectedFaculty] = await Promise.all([
    admin.from("subjects").select("id, institution_id").eq("id", data.subject_id).maybeSingle(),
    getActiveActorProfile(data.faculty_id),
  ])
  if (!user || !actor || !subject || !selectedFaculty || (selectedFaculty.role !== "FACULTY"
      && !(["PROGRAM_HEAD","HOD"].includes(selectedFaculty.role) && selectedFaculty.id === user.id))
    || selectedFaculty.institution_id !== subject.institution_id
    || (actor.role === "FACULTY" && data.faculty_id !== user.id)
    || !await canManageAcademicSubject(user.id, data.subject_id, data.section_ids)) {
    return { success: false, error: "You are not authorized to create an assignment for this course and section." }
  }

  // Enforce mandatory/optional rules for content & attachments (ASG-003)
  if (data.type === "Assignment" && !data.description?.trim() && (!data.files || data.files.length === 0)) {
    return { success: false, error: "Assignment requires either instructions/description or at least one attached guideline file." }
  }

  if ((data.type === "Material" || data.type === "Syllabus") && !data.description?.trim() && (!data.files || data.files.length === 0)) {
    return { success: false, error: "Please provide description details or attach at least one resource file." }
  }

  if (data.type === "Coding Assignment" && !data.description?.trim()) {
    return { success: false, error: "Problem statement/description is required for coding assignments." }
  }

  if (data.type === "Quiz") {
    if (!data.questions || !Array.isArray(data.questions) || data.questions.length === 0) {
      return { success: false, error: "Quiz must have at least one question." }
    }
    for (let i = 0; i < data.questions.length; i++) {
      const q = data.questions[i]
      if (!q.q?.trim()) {
        return { success: false, error: `Question #${i + 1} cannot be empty.` }
      }
      if (!Array.isArray(q.options) || q.options.some((opt: unknown) => !String(opt || "").trim())) {
        return { success: false, error: `All options for Question #${i + 1} must be filled out.` }
      }
    }
  }

  const deadline = assignmentDeadline(data.due_date, data.type)
  if (deadline.error) return { success: false, error: deadline.error }

  const uniqueFiles = data.files && Array.isArray(data.files) ? Array.from(new Set(data.files)) : data.files

  const { data: assignment, error } = await supabase.from("assignments").insert({
    subject_id: data.subject_id,
    faculty_id: data.faculty_id,
    title: data.title.trim(),
    description: data.description?.trim() || "",
    due_date: deadline.value,
    due_at: deadline.value,
    type: data.type,
    max_score: data.type === "Material" || data.type === "Syllabus" ? 0 : data.max_score,
    questions: data.questions,
    language: data.language,
    test_cases: data.test_cases,
    section_ids: data.section_ids,
    files: uniqueFiles,
  }).select("id").single()

  if (error) {
    console.error("Error creating assignment:", error)
    return { success: false, error: "Could not publish. Check the course, teaching assignment and sections." }
  }

  await syncAssignmentKnowledge(createSupabaseAdminClient(), assignment.id)

  // Revalidate paths immediately so dashboards show the new assignment right away
  revalidatePath(`/dashboard/faculty/subjects/${data.subject_id}`)
  revalidatePath(`/dashboard/student/subjects/${data.subject_id}`)
  revalidatePath(`/dashboard/parent/assignments`)

  // Dispatch in-app + email notifications for all students in the selected sections
  // NOTE: Must use admin client here — the user (faculty) session cannot read other users' data
  if (data.section_ids && data.section_ids.length > 0) {
    try {
      const notifAdmin = createSupabaseAdminClient()

      // Fetch all students in the target sections (students.id === users.id)
      const { data: studentsList } = await notifAdmin.rpc("course_notification_recipients", {
        p_subject:data.subject_id, p_sections:data.section_ids,
      })

      if (studentsList && studentsList.length > 0) {
        const studentIds = studentsList.map((st: {id:string}) => st.id)

        // Notify students
        await dispatchBatchNotifications(
          studentIds,
          "due_date",
          "📚 New Assignment Assigned",
          `A new assignment "${data.title}" has been assigned for your class.`,
          `/dashboard/student/subjects/${data.subject_id}`
        )

        // Notify parents of affected students
        try {
          const { data: parentRelations } = await notifAdmin
            .from("parent_student_relations")
            .select("parent_id")
            .in("student_id", studentIds)

          if (parentRelations && parentRelations.length > 0) {
            const parentIds = [...new Set(parentRelations.map(r => r.parent_id))]
            await dispatchBatchNotifications(
              parentIds,
              "due_date",
              "📚 New Assignment for Your Child",
              `A new assignment "${data.title}" has been assigned. Check the Parent Portal for details.`,
              `/dashboard/parent/assignments`
            )
          }
        } catch (parentNotifErr) {
          console.warn("Failed to dispatch parent notifications:", parentNotifErr)
        }
      }
    } catch (notifErr) {
      console.error("Failed to dispatch assignment notifications:", notifErr)
    }
  }

  return { success: true }
}

export async function updateAssignmentAction(
  id: string,
  subjectId: string,
  expected: string | null | undefined,
  data: Partial<{
    title: string
    description: string
    due_date: string | null
    type: string
    max_score: number
    questions: QuizQuestion[] | null
    language: string | null
    test_cases: CodingTestCase[] | null
    section_ids: string[]
    files: string[] | null
  }>
) {
  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { success: false, error: "Please sign in again before editing this assignment." }

  const currentAss = await getManagedAssignment(id, user.id, subjectId, true)
  if (!currentAss) return { success: false, error: "You are not assigned to manage this course assignment." }

  if (data.title !== undefined && !data.title.trim()) {
    return { success: false, error: "Assignment title cannot be empty." }
  }

  if (data.section_ids !== undefined && data.section_ids.length === 0) {
    return { success: false, error: "At least one target section must be selected." }
  }

  if (data.type === "Assignment" && data.description !== undefined && !data.description.trim() && (!data.files || data.files.length === 0)) {
    return { success: false, error: "Assignment requires either instructions/description or at least one attached guideline file." }
  }

  const deadline = assignmentDeadline(data.due_date, data.type ?? currentAss.type)
  if (deadline.error) return { success: false, error: deadline.error }

  // Omitted deadlines preserve both columns. An explicit clear updates both.
  if (expected === undefined) return {success:false,error:"Coursework changed. Reload before editing."}
  // Never copy a request's owner, identifiers or timestamps into a write.
  const updateData = {
    title:data.title, description:data.description, files:data.files,
    type:data.type, max_score:data.max_score, questions:data.questions, language:data.language,
    test_cases:data.test_cases, section_ids:data.section_ids,
    due_date:deadline.value, due_at:deadline.value,
  }
  if (data.title) updateData.title = data.title.trim()
  if (data.description !== undefined) updateData.description = data.description.trim()

  // Deduplicate files if provided
  if (data.files && Array.isArray(data.files)) {
    updateData.files = Array.from(new Set(data.files))
  }

  // A change of scale or answer key must never silently regrade submitted work.
  const update = supabase.from("assignments").update(updateData).eq("id",id).eq("subject_id",subjectId)
  const { data: updated, error } = await (expected === null
    ? update.is("updated_at", null) : update.eq("updated_at",expected)).select("id").maybeSingle()
  if (!error && !updated) return {success:false,error:"Coursework changed. Reload before editing."}
  if (error || !updated) {
    return {success:false,error:error?.code === "23514"
      ? "Saved or submitted work protects this assessment. Keep the original questions, scale and sections."
      : "Unable to update this assignment. Check its details and your teaching assignment."}
  }

  await syncAssignmentKnowledge(createSupabaseAdminClient(), id)

  revalidatePath(`/dashboard/faculty/subjects/${subjectId}`)
  revalidatePath(`/dashboard/student/subjects/${subjectId}`)
  return { success: true }
}

export async function deleteAssignmentAction(id: string, subjectId: string, expected: string | null | undefined) {
  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || !await getManagedAssignment(id, user.id, subjectId, true)) {
    return { success: false, error: "You are not assigned to manage this course assignment." }
  }

  // A submission is an academic record. The existing foreign key is also
  // the atomic safeguard when a student submits after the page was loaded.
  if (expected === undefined) return {success:false,error:"Coursework changed. Reload before removing it."}
  const removal = supabase.from("assignments")
    .delete()
    .eq("id", id)
    .eq("subject_id", subjectId)
  const {data:removed,error} = await (expected === null
    ? removal.is("updated_at",null) : removal.eq("updated_at",expected)).select("id").maybeSingle()
  if (!error && !removed) return {success:false,error:"Coursework changed. Reload before removing it."}
  if (error?.code === "23503") return { success: false, error: "Cannot remove coursework with saved or submitted work." }
  if (error || !removed) return { success: false, error: "Coursework unavailable. Refresh and try again." }

  await archiveAssignmentKnowledge(createSupabaseAdminClient(), id)

  revalidatePath(`/dashboard/faculty/subjects/${subjectId}`)
  revalidatePath(`/dashboard/student/subjects/${subjectId}`)
  return { success: true }
}

export async function submitAssignmentAction(data: {
  revision?: number
  assignment_id: string
  student_id: string
  file_url: string | null
  quiz_answers: Array<string | number | null> | null
  code_content: string | null
  language: string | null
  subject_id: string
}) {
  const supabase = await createSupabaseServerClient()
  const { data: { user }, error: userError } = await supabase.auth.getUser()
  if (userError || !user) return { success: false, error: "Please sign in again before submitting." }
  if (data.student_id !== user.id) return { success: false, error: "You can only submit work for your own account." }

  const { data: profile, error: profileError } = await supabase
    .from("users")
    .select("role, is_active")
    .eq("id", user.id)
    .maybeSingle()
  if (profileError || profile?.role !== "STUDENT" || profile.is_active !== true) {
    return { success: false, error: "Only an active student can submit course work." }
  }

  // Query through the verified session. RLS confirms this student has access
  // through an eligible enrollment or their validated current section.
  const { data: assignment } = await supabase
    .from("assignments")
    .select("id, title, faculty_id, due_date, subject_id, type, max_score")
    .eq("id", data.assignment_id)
    .maybeSingle()
  if (!assignment || assignment.subject_id !== data.subject_id) {
    return { success: false, error: "This assignment is unavailable for your account." }
  }
  // The student projection excludes due_at. Use only the already authorized
  // assignment for this server-only check. Never infer an open deadline on error.
  const { data: deadline, error: deadlineError } = await createSupabaseAdminClient()
    .from("assignments")
    .select("due_at")
    .eq("id", assignment.id)
    .eq("subject_id", assignment.subject_id)
    .maybeSingle()
  if (deadlineError || !deadline) {
    return { success: false, error: "The submission deadline could not be verified." }
  }
  const dueInstant = parseExplicitInstant(deadline.due_at ?? assignment.due_date)
  if (dueInstant && Date.now() - dueInstant.getTime() > 60_000) {
    return { success: false, error: "Submissions are closed for this assignment." }
  }
  if (typeof data.code_content === "string" && data.code_content.length > 100_000) {
    return { success: false, error: "The submitted response is too large." }
  }
  if (data.file_url) {
    const filePath = parsePrivateStoragePath(data.file_url, "assignments")
    if (!filePath || filePath.split("/")[0] !== user.id) {
      return { success: false, error: "Choose a file uploaded to your own assignment folder." }
    }
  }
  if (assignment.type === "Quiz" && !Array.isArray(data.quiz_answers)) {
    return { success: false, error: "Quiz answers are required." }
  }
  if (assignment.type !== "Quiz" && data.quiz_answers !== null) {
    return { success: false, error: "Quiz answers are not accepted for this assignment." }
  }

  const { data: saved, error } = await supabase.rpc("submit_coursework",{
    p_assignment:assignment.id,
    p_subject:assignment.subject_id,
    p_revision:data.revision ?? 0,
    p_content:data.code_content,
    p_language:data.language,
    p_file:data.file_url,
    p_answers:data.quiz_answers,
  })
  if (error || !saved?.id) {
    if (error?.code === "40001" || error?.code === "23505") {
      return {success:false,error:"This submission changed. Reload and review the latest version."}
    }
    if (error?.message === "Submissions are closed") {
      return {success:false,error:"Submissions are closed for this assignment."}
    }
    if (error?.message === "No new eligible work") {
      return {success:false,error:"Change your answer or attachment before resubmitting."}
    }
    return {success:false,error:"Could not submit. Check your answers, attachment and access, then retry."}
  }

  // Insert notification for the faculty member
  try {
    const { data: assignment } = await supabase
      .from("assignments")
      .select("title, faculty_id")
      .eq("id", data.assignment_id)
      .single()

    if (assignment) {
      const { data: faculty } = await supabase
        .from("staff")
        .select("user_id")
        .eq("id", assignment.faculty_id)
        .single()

      const { data: studentUser } = await supabase
        .from("students")
        .select("users(name)")
        .eq("id", user.id)
        .single()

      if (faculty?.user_id) {
        const studentName = (Array.isArray(studentUser?.users) ? studentUser.users[0] : studentUser?.users)?.name || "A student"
        await dispatchNotification({
          userId: faculty.user_id,
          category: "submissions",
          title: "📥 New Submission Received",
          message: `${studentName} submitted their solution for "${assignment.title}".`,
          link: `/dashboard/faculty/subjects/${data.subject_id}`,
        })
      }
    }
  } catch (notifErr) {
    console.error("Failed to dispatch submission notification:", notifErr)
  }

  revalidatePath(`/dashboard/faculty/subjects/${data.subject_id}`)
  revalidatePath(`/dashboard/student/subjects/${data.subject_id}`)
  return {
    success:true, submissionId:saved.id as string, revision:saved.revision as number,
    publishedRevision:saved.published_revision as number|null,
    grade:saved.grade as number|null, status:saved.status as string,
    feedback:saved.feedback as string|null, submittedAt:saved.submitted_at as string,
  }
}

export async function runPlagiarismScanAction(submissionId: string, revision: number) {
  const { compareSubmission } = await import("@/lib/course-comparison")
  return compareSubmission(submissionId,revision)
}
