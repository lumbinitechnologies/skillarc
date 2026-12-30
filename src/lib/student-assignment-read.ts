import "server-only"

import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { localSimulationEnabled } from "@/lib/local-simulation"
import type { CourseAttempt } from "@/lib/course-attempt"
import { toStudentAssignmentView } from "@/lib/student-assignment-view"

const STUDENT_ASSIGNMENT_COLUMNS =
  "id, subject_id, faculty_id, title, description, due_date, created_at, updated_at, type, max_score, language, section_ids, files"
const STUDENT_SUBMISSION_COLUMNS =
  "id, assignment_id, student_id, file_url, quiz_answers, code_content, language, grade, feedback, status, submitted_at, revision, published_revision"

export async function loadStudentAssignment(
  assignmentId: string,
  options: { subjectId?: string; expectedType?: string } = {},
) {
  const supabase = await createSupabaseServerClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return null

  const { data: profile, error: profileError } = await supabase
    .from("users")
    .select("id, name, role, is_active")
    .eq("id", user.id)
    .maybeSingle()
  if (profileError || profile?.role !== "STUDENT" || profile.is_active !== true) return null

  // This read is deliberately performed through the student's session. RLS
  // must authorize the row before obtaining its deadline. Prompts use a
  // separate student-authorized read, without answer keys or test cases.
  let assignmentQuery = supabase
    .from("assignments")
    .select(STUDENT_ASSIGNMENT_COLUMNS)
    .eq("id", assignmentId)
  if (options.subjectId) assignmentQuery = assignmentQuery.eq("subject_id", options.subjectId)
  if (options.expectedType) assignmentQuery = assignmentQuery.eq("type", options.expectedType)

  const { data: assignment, error: assignmentError } = await assignmentQuery.maybeSingle()
  if (assignmentError || !assignment) return null

  // Use the canonical timestamp only for the assignment authorized above.
  const {data:secured,error:detailsError} = await createSupabaseAdminClient()
    .from("assignments")
    .select("due_at")
    .eq("id",assignment.id)
    .eq("subject_id",assignment.subject_id)
    .maybeSingle()
  if (detailsError || !secured) return null
  let attempt:CourseAttempt|null = null
  if(assignment.type==="Quiz" || assignment.type==="Coding Assignment"){
    const {data,error}=await supabase.rpc("course_attempt",{
      p_assignment:assignment.id,p_subject:assignment.subject_id,p_action:"read",
    })
    if(error || !data) return null
    attempt=data
  }

  const { data: submission, error: submissionError } = await supabase
    .from("submissions")
    .select(STUDENT_SUBMISSION_COLUMNS)
    .eq("assignment_id", assignment.id)
    .eq("student_id", user.id)
    .maybeSingle()
  if (submissionError) return null

  return {
    studentId: user.id,
    studentName: profile.name || "Student",
    subjectId: assignment.subject_id || "",
    assignment: toStudentAssignmentView({
      ...assignment,
      due_date: secured.due_at ?? assignment.due_date,
      questions:attempt?.questions ?? null,
      attempt,
      simulation:assignment.type==="Coding Assignment" && localSimulationEnabled(),
      test_cases: null,
    }),
    submission,
  }
}
