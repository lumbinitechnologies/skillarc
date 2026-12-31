import { loadEventsDashboardData } from "@/lib/dashboard-read-models"
import { changeEvent, createEvent, eventBody, forbidden, id, invalid, reply, withEventUser } from "@/lib/event-api"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  return withEventUser(request, async actor => {
    const campus = new URL(request.url).searchParams.get("institution_id")
    if (campus !== null && !id.safeParse(campus).success) return invalid()
    const data = await loadEventsDashboardData(actor)
    if (!data) return forbidden()
    return reply(data.events.filter(event => campus === null || event.institution_id === campus))
  })
}

export async function POST(request: Request) {
  return withEventUser(request, async () => {
    const form = createEvent.safeParse(await eventBody(request))
    if (!form.success) return invalid()
    return changeEvent({ ...form.data, action: "create" }, 201)
  })
}
