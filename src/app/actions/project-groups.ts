"use server"

import { revalidatePath } from "next/cache"
import type { CourseProject, CourseGroup, RosterStudent } from "@/lib/academic-content-types"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentUserContext } from "@/lib/user-context"

const projectColumns = `
  id,title,description,created_at,subject_id,section_id,faculty_id,
  project_groups (id,group_name,revision,group_members(student_id,users:student_id(name)))
`

async function instructor() {
  const user = await getCurrentUserContext()
  return user?.is_active && !user.isImpersonating && ["FACULTY", "HOD", "PROGRAM_HEAD"].includes(user.role)
    ? user : null
}

function explain(code?: string) {
  if (code === "40001") return "This team changed. Reload to check the latest members."
  if (code === "23505") return "This request was already used. Reload to check the saved version."
  if (code === "23514") return "Check the team name and current enrolments. Use each student once per project."
  return "Could not save. Check your course access and try again."
}

function refresh(subject: string) {
  revalidatePath("/dashboard/project-groups")
  revalidatePath("/dashboard/faculty/subjects/" + subject)
  revalidatePath("/dashboard/student/subjects/" + subject)
}

export async function createProjectWithGroupsAction(data: {
  title: string
  description: string
  subject_id: string
  section_id: string
  request: string
  groups: Array<{name: string; memberIds: string[]}>
}) {
  if (!await instructor() || !Array.isArray(data.groups)) return {success: false as const, error: "Course unavailable."}
  const supabase = await createSupabaseServerClient()
  const {data: id, error} = await supabase.rpc("publish_project_teams", {
    p_request: data.request,
    p_subject: data.subject_id,
    p_section: data.section_id,
    p_title: data.title,
    p_description: data.description,
    p_groups: data.groups.map(group => ({name: group?.name, memberIds: group?.memberIds})),
  })
  if (error || !id) return {success: false as const, error: explain(error?.code)}
  refresh(data.subject_id)
  const {data: project} = await supabase.from("projects").select(projectColumns).eq("id", id).maybeSingle()
  if (!project) return {success: false as const, error: "Saved. Reload before making further changes."}
  return {success: true as const, project: project as CourseProject}
}

export async function updateProjectGroupAction(data: {
  groupId: string
  groupName: string
  memberIds: string[]
  subjectId: string
  revision: number
}) {
  if (!await instructor()) return {success: false as const, error: "Team unavailable."}
  const supabase = await createSupabaseServerClient()
  const {data: revision, error} = await supabase.rpc("revise_project_team", {
    p_subject: data.subjectId, p_group: data.groupId, p_expected: data.revision,
    p_name: data.groupName, p_members: data.memberIds,
  })
  if (error || !revision) return {success: false as const, error: explain(error?.code)}
  refresh(data.subjectId)
  return {success: true as const, revision: Number(revision)}
}

export async function sendProjectGroupUpdateAction(data: {
  groupId: string
  title: string
  message: string
  subjectId: string
  revision: number
  request: string
}) {
  if (!await instructor()) return {success:false, error:"Team unavailable."}
  const supabase = await createSupabaseServerClient()
  const {data: count, error} = await supabase.rpc("send_team_notice", {
    p_request: data.request, p_subject: data.subjectId, p_group: data.groupId,
    p_revision: data.revision, p_title: data.title, p_message: data.message,
  })
  if (error || !count) return {success:false,error:explain(error?.code)}
  refresh(data.subjectId)
  return {success:true}
}

export async function getProjectsBySubjectAction(subjectId: string): Promise<CourseProject[]> {
  const user = await instructor()
  if (!user) return []
  const supabase = await createSupabaseServerClient()
  const {data, error} = await supabase.from("projects").select(projectColumns)
    .eq("subject_id",subjectId).eq("faculty_id",user.id).order("created_at", {ascending:false})
  if (error) throw new Error("Projects unavailable. Please try again.")
  return data ?? []
}

type StudentTeam = {
  project: {id:string; title:string; description: string | null; subject_id:string}
  group: {id:string; group_name:string}
  members: CourseGroup["group_members"]
}

export async function getStudentProjectGroupsAction(studentId: string): Promise<StudentTeam[]> {
  const user = await getCurrentUserContext()
  if (!user?.is_active || user.isImpersonating || user.role !== "STUDENT" || user.id !== studentId) return []
  const supabase = await createSupabaseServerClient()
  const {data, error} = await supabase.rpc("my_project_teams")
  if (error || !Array.isArray(data)) throw new Error("Teams unavailable. Please try again.")
  return data
}

export async function getSubjectStudentsAction(subjectId: string,sectionId: string): Promise<RosterStudent[] | null> {
  if (!subjectId || !sectionId || !await instructor()) return null
  const supabase = await createSupabaseServerClient()
  const {data, error} = await supabase.rpc("project_team_roster", {p_subject:subjectId,p_section:sectionId})
  return error || !Array.isArray(data) ? null : data
}
