import { redirect } from "next/navigation"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import ProjectGroupsClient from "./project-groups-client"
import { getStudentProjectGroupsAction } from "@/app/actions/project-groups"
import { ROLES } from "@/constants/roles"

export default async function ProjectGroupsPage() {
  const actor = await getCurrentUserContext()
  if (!actor?.is_active) redirect("/auth/login")
  if (actor.isImpersonating || actor.role === ROLES.PARENT) redirect("/dashboard")
  const profile = {id: actor.id, name: actor.name, role: actor.role}
  const supabase = await createSupabaseServerClient()
  const learner = actor.role === ROLES.STUDENT
  const [classes, projects, studentGroups] = await Promise.all([
    [ROLES.FACULTY,ROLES.PROGRAM_HEAD,ROLES.HOD].some(role => role === actor.role)
      ? supabase.rpc("my_project_classes")
      : {data:[], error:null},
    learner ? {data:[],error:null} : supabase.from("projects").select(`
        id,title,description,created_at,subject_id,section_id,faculty_id,
        project_groups(id,group_name,revision,group_members(student_id,users:student_id(name)))
      `).order("created_at", {ascending:false}),
    learner ? getStudentProjectGroupsAction(actor.id) : [],
  ])
  if (classes.error || projects.error) {
    return <p role="alert" className="p-8">Could not load project teams. Reload to try again.</p>
  }

  return (
    <ProjectGroupsClient
      profile={profile}
      initialProjects={projects.data ?? []}
      subjects={classes.data ?? []}
      studentGroups={studentGroups}
    />
  )
}
