import "server-only"
import { getCurrentDashboardSession } from "@/lib/dashboard-session"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { academicTimeContext } from "@/lib/academic-time-zone"
import { getServerTime } from "@/lib/server-time"
import type { Plan } from "./ledger"

export async function readBilling(role: "INSTITUTION_ADMIN" | "PARENT" | "STUDENT") {
  const account = await getCurrentDashboardSession()
  if (!account?.is_active || account.role !== role || !account.institution_id || account.isImpersonating) {
    return { error: "Sign in directly with an active campus account to see billing." } as const
  }

  // Read only the current campus configuration outside the cached dashboard menu.
  // All financial data, including family statements, uses the caller's session.
  const { data: campus, error } = await createSupabaseAdminClient().from("institutions")
    .select("academic_time_zone, organizations!inner(features)")
    .eq("id", account.institution_id).eq("organization_id", account.organization_id).single()
  const organization = Array.isArray(campus?.organizations) ? campus.organizations[0] : campus?.organizations
  if (error) return { error: "Unable to check billing right now. Reload to try again." } as const
  if (!organization?.features?.includes("billing")) {
    return { error: "Billing is unavailable at this institution." } as const
  }

  const client = await createSupabaseServerClient()
  const { data, error: statementError } = await client.rpc("billing_statement", {
    p_institution: account.institution_id,
    p_student: role === "STUDENT" ? account.id : null,
  })
  if (statementError || !Array.isArray(data)) {
    return { error: "We could not load your statement. Reload to try again." } as const
  }
  const { today } = academicTimeContext(campus?.academic_time_zone, await getServerTime())
  return { campus: account.institution_id, today, plans: data as Plan[] } as const
}
