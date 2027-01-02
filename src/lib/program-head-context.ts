import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentDashboardSession } from "@/lib/dashboard-session"
import { redirect } from "next/navigation"
import { ROLES } from "@/constants/roles"

// Never cache grants in the session. Teaching a section can permit its own
// academic reads but must not populate any program oversight view.
export async function getProgramHeadContext() {
  const profile = await getCurrentDashboardSession()
  if (!profile) redirect("/auth/login")
  if (profile.role !== ROLES.PROGRAM_HEAD || !profile.institution_id ||
      !profile.is_active || profile.isImpersonating) redirect("/dashboard")

  const db = await createSupabaseServerClient()
  const { data, error } = await db.from("program_head_assignments")
    .select("program_id").eq("head_id", profile.id).eq("institution_id", profile.institution_id)
  if (error) throw new Error("Program assignments could not be loaded")
  return { profile, db, institutionId: profile.institution_id, programs: data.map(row => row.program_id) }
}
