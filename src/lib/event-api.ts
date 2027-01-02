import "server-only"
import { z } from "zod"
import { type UserContext, getCurrentUserContext } from "@/lib/user-context"
import { loadEventsDashboardData } from "@/lib/dashboard-read-models"
import { createSupabaseServerClient } from "@/lib/supabase-server"

export const eventHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }
export const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: eventHeaders })
export const invalid = () => reply({ error: "Check the event details and campus time." }, 400)
export const forbidden = () => reply({ error: "This action is unavailable for your account." }, 403)
export const absent = () => reply({ error: "Event or attachment unavailable." }, 404)
export const conflict = () => reply({ error: "The event, available places or your booking changed. Refresh to check." }, 409)
export const unavailable = () => reply({ error: "Unable to confirm the event. Refresh before trying again." }, 503)

export function eventError(code?: string) {
  if (code === "P0002") return absent()
  if (code === "42501") return forbidden()
  if (code === "23505" || code === "40001") return conflict()
  if (code === "23514" || code?.startsWith("22")) return invalid()
  return unavailable()
}

export async function withEventUser(request: Request, handle: (actor: UserContext) => Promise<Response>) {
  try {
    const user = await getCurrentUserContext()
    if (!user) return reply({ error: "Sign in to view events." }, 401)
    if (!user.is_active || user.isImpersonating || request.headers.get("sec-fetch-site") === "cross-site") {
      return forbidden()
    }
    if (request.method !== "GET") {
      const origin = request.headers.get("origin")
      if (origin && URL.parse(origin)?.host !== request.headers.get("host")) return forbidden()
    }
    return await handle(user)
  } catch {
    return unavailable()
  }
}

export const id = z.string().uuid()
export const version = z.number().int().min(1).max(2147483647)
const details = {
  title: z.string().trim().min(1).max(180),
  venue: z.string().trim().min(1).max(180),
  institution_id: id,
  event_date: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  department_id: id.nullable().optional(),
  description: z.string().trim().max(4000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  capacity: z.number().int().min(1).max(2147483647),
}
export const createEvent = z.strictObject({ request: id, ...details })
export const updateEvent = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("edit"), request: id, version, ...details }),
  z.strictObject({ action: z.enum(["open", "close", "restore"]), request: id, version }),
])
export const cancelEvent = z.strictObject({ request: id, version })
export const bookEvent = z.strictObject({ request: id, event_id: id, version })
export const leaveEvent = z.strictObject({ request: id, event_id: id, ticket: id })

export async function eventBody(request: Request): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      Number(request.headers.get("content-length")) > 24000) return null
  return request.json().catch(() => null)
}

export async function getEvent(actor: UserContext, key: string) {
  if (!id.safeParse(key).success) return invalid()
  const dashboard = await loadEventsDashboardData(actor, key)
  if (!dashboard) return forbidden()
  return dashboard.events.find(event => event.id === key) ?? absent()
}

export async function changeEvent(body: Record<string, unknown>, status = 200) {
  const client = await createSupabaseServerClient()
  const { data, error } = await client.rpc("event_change", { p: body })
  return error || !data ? eventError(error?.code) : reply(data, status)
}
