import "server-only"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import type { ReportQuery } from "./reporting"

export async function reportActor() {
  const current = await getCurrentUserContext()
  return current?.is_active && current.role === "SUPER_ADMIN" && !current.isImpersonating ? current.id : null
}
export async function readReport(actor: string, query: ReportQuery) {
  return createSupabaseAdminClient().rpc("platform_report", { p_actor: actor, p: query })
}
