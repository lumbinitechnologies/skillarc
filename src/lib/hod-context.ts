/**
 * Shared server-side context helper for HOD dashboard pages.
 */
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { getCurrentDashboardSession } from "@/lib/dashboard-session"
import { redirect } from "next/navigation"
import { ROLES } from "@/constants/roles"

export async function getHodContext() {
  const session = await getCurrentDashboardSession()
  if (!session) redirect("/auth/login")
  if (session.role !== ROLES.HOD) redirect("/auth/login")
  if (!session.institution_id) redirect("/dashboard")

  if (!session.department_id || session.isImpersonating) redirect("/dashboard")
  const db = await createSupabaseServerClient()

  return { profile: session, db, institutionId: session.institution_id }
}
