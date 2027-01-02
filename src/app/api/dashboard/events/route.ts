import { loadEventsDashboardData } from "@/lib/dashboard-read-models"
import { forbidden, reply, withEventUser } from "@/lib/event-api"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  return withEventUser(request, async actor => {
    const data = await loadEventsDashboardData(actor)
    return data ? reply(data) : forbidden()
  })
}
