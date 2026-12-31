import { createSupabaseServerClient } from "@/lib/supabase-server"
import type { UserContext } from "@/lib/user-context"
import type {
  EventsDashboardData,
  PlacementDashboardData,
} from "@/lib/dashboard-read-model-types"
import { measureServer } from "@/lib/perf"

export function loadPlacementDashboardData(context: UserContext) {
  return measureServer("dashboard.placements.server-loader", async (): Promise<PlacementDashboardData | null> => {
    if (!context.is_active || context.isImpersonating) return null
    const client = await createSupabaseServerClient()
    const { data, error } = await client.rpc("career_board")
    if (error) throw new Error("Placement records unavailable")
    if (!data || data.role !== context.role) return null
    return data as PlacementDashboardData
  })
}

// The same signed-in query powers the page and its refresh route. A scoped
// detail lookup never returns a participant list or a storage path.
export function loadEventsDashboardData(context: UserContext, eventId?: string) {
  return measureServer("dashboard.events.server-loader", async (): Promise<EventsDashboardData | null> => {
    if (!context.is_active || context.isImpersonating) return null
    const client = await createSupabaseServerClient()
    const { data, error } = await client.rpc("event_board", { p_id: eventId ?? null })
    if (error) throw new Error("Event records unavailable")
    return data?.role === context.role ? data as EventsDashboardData : null
  })
}
