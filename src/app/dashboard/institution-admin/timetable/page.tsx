import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentUserContext } from "@/lib/user-context"
import Link from "next/link"
import { redirect } from "next/navigation"
import { ROLES } from "@/constants/roles"
import { TimetableClientPage } from "./timetable-client"

export default async function TimetablePage({searchParams}:{searchParams: Promise<{campus?:string}>}) {
  const [supabase, actor, query] = await Promise.all([createSupabaseServerClient(),getCurrentUserContext(),searchParams])
  if (!actor) redirect("/auth/login")
  const central = actor.role===ROLES.SUPER_ADMIN || actor.role===ROLES.ORG_ADMIN
  const local = actor.role===ROLES.INSTITUTION_ADMIN
  const faculty = actor.role===ROLES.FACULTY && actor.is_timetable_builder
  if (!actor.is_active || actor.isImpersonating || (!central && !local && !faculty &&
    actor.role!==ROLES.HOD && actor.role!==ROLES.PROGRAM_HEAD)) redirect("/dashboard")

  let institutionId = actor.institution_id
  if (central) {
    let institutions = supabase.from("institutions").select("id,name").order("name")
    if (actor.role===ROLES.ORG_ADMIN) {
      if (!actor.organization_id) redirect("/dashboard")
      institutions = institutions.eq("organization_id",actor.organization_id)
    }
    const result = await institutions
    if (result.error) return <p role="alert">Unable to load campuses.</p>
    if (!query.campus) return <div className="space-y-4 p-6">
      <h1 className="text-2xl font-bold">Choose a campus</h1>
      {result.data.map(row=><Link key={row.id} href={"?campus="+row.id} className="block underline">{row.name}</Link>)}
      {!result.data.length && <p>No campuses available.</p>}
    </div>
    institutionId = result.data.find(row=>row.id===query.campus)?.id ?? null
  }
  if (!institutionId || (query.campus && query.campus!==institutionId)) return <p role="alert">Campus not available.</p>

  const [departmentsRes, programsRes, sectionsRes] = await Promise.all([
    supabase
      .from("departments")
      .select("id, name")
      .eq("institution_id", institutionId)
      .order("name"),
    supabase
      .from("programs")
      .select("id, name, department_id")
      .eq("institution_id", institutionId)
      .order("name"),
    supabase
      .from("sections")
      .select("id, name, semester, program_id")
      .eq("institution_id", institutionId)
      .order("semester")
      .order("name"),
  ])

  if (sectionsRes.error || programsRes.error || departmentsRes.error)
    return <p role="alert">Unable to load timetable choices. Please reload.</p>
  // Teaching and advising assignments alone do not grant program oversight.
  const allowed = actor.role === ROLES.PROGRAM_HEAD
    ? new Set((await supabase.from("program_head_assignments").select("program_id")
        .eq("head_id",actor.id).eq("institution_id",institutionId)).data?.map(row=>row.program_id) ?? [])
    : null
  const programs = programsRes.data.filter(row=>!allowed || allowed.has(row.id))
  const departments = departmentsRes.data.filter(row=>!allowed || programs.some(p=>p.department_id===row.id))
  const sections = sectionsRes.data.filter(row=>!allowed || allowed.has(row.program_id))
  return <TimetableClientPage departments={departments} programs={programs} sections={sections}
    institutionId={institutionId} canConfigure={local} canImport={local || central} />
}
