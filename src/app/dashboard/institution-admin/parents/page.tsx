import { createSupabaseServerClient } from "@/lib/supabase-server"
import { redirect } from "next/navigation"
import { ParentsClientPage } from "./parents-client"
import { ROLES } from "@/constants/roles"
import { getCurrentUserContext } from "@/lib/user-context"
import { getParentDirectory } from "@/modules/parents/services/parent-directory"

export default async function ParentsPage() {
  const context = await getCurrentUserContext()

  if (!context) redirect("/auth/login")
  if (context.role !== ROLES.INSTITUTION_ADMIN || !context.is_active ||
      context.isImpersonating || !context.institution_id) redirect("/dashboard")

  const institutionId = context.institution_id
  const supabase = await createSupabaseServerClient()
  const [parents, sections, programs, departments] = await Promise.all([
    getParentDirectory(supabase, context, institutionId),
    supabase.from("sections").select("id, name, program_id").eq("institution_id", institutionId).order("name").throwOnError(),
    supabase.from("programs").select("id, name, department_id").eq("institution_id", institutionId).order("name").throwOnError(),
    supabase.from("departments").select("id, name").eq("institution_id", institutionId).order("name").throwOnError(),
  ])

  return (
    <ParentsClientPage
      initialParents={parents}
      institutionId={institutionId}
      departments={departments.data ?? []}
      programs={programs.data ?? []}
      sections={sections.data ?? []}
    />
  )
}
