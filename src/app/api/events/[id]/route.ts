import { cancelEvent, changeEvent, eventBody, eventError, forbidden, getEvent, invalid,
  reply, updateEvent, withEventUser } from "@/lib/event-api"
import { createSupabaseServerClient } from "@/lib/supabase-server"

export const dynamic = "force-dynamic"
type Route = { params: Promise<{ id: string }> }

export async function GET(request: Request, { params }: Route) {
  return withEventUser(request, async actor => {
    const event = await getEvent(actor, (await params).id)
    if (event instanceof Response) return event
    if (new URL(request.url).searchParams.get("roster") !== "1") return reply(event)
    if (!event.can_manage) return forbidden()
    const client = await createSupabaseServerClient()
    const { data, error } = await client.rpc("event_roster", { p_id: event.id })
    return error || !data ? eventError(error?.code) : reply(data)
  })
}

export async function PATCH(request: Request, { params }: Route) {
  return withEventUser(request, async actor => {
    const event = await getEvent(actor, (await params).id)
    if (event instanceof Response) return event
    if (!event.can_manage) return forbidden()
    const form = updateEvent.safeParse(await eventBody(request))
    if (!form.success) return invalid()
    return changeEvent({ ...form.data, id: event.id })
  })
}

// Cancellation keeps the event, participants and original organizer intact.
export async function DELETE(request: Request, { params }: Route) {
  return withEventUser(request, async actor => {
    const event = await getEvent(actor, (await params).id)
    if (event instanceof Response) return event
    if (!event.can_manage) return forbidden()
    const form = cancelEvent.safeParse(await eventBody(request))
    if (!form.success) return invalid()
    return changeEvent({ ...form.data, id: event.id, action: "cancel" })
  })
}
