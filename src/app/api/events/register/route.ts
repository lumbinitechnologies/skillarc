import { bookEvent, changeEvent, eventBody, forbidden, getEvent, invalid, leaveEvent, withEventUser } from "@/lib/event-api"

export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  return withEventUser(request, async actor => {
    const form = bookEvent.safeParse(await eventBody(request))
    if (!form.success) return invalid()
    const { event_id, ...receipt } = form.data
    const event = await getEvent(actor, event_id)
    if (event instanceof Response) return event
    if (!event.can_attend) return forbidden()
    return changeEvent({ ...receipt, id: event.id, action: "register" }, 201)
  })
}

export async function DELETE(request: Request) {
  return withEventUser(request, async actor => {
    const query = new URL(request.url).searchParams
    const input = query.size ? Object.fromEntries(query) : await eventBody(request)
    const form = leaveEvent.safeParse(input)
    if (!form.success || query.size > 3) return invalid()
    const { event_id, ...receipt } = form.data
    const event = await getEvent(actor, event_id)
    if (event instanceof Response) return event
    if (!event.can_attend) return forbidden()
    return changeEvent({ ...receipt, id: event.id, action: "withdraw" })
  })
}
