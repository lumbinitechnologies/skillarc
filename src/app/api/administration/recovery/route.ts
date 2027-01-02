import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { directoryActor } from "@/modules/administration/server"
import { z } from "zod"

const headers = { "Cache-Control": "private, no-store" }
const fail = (status: number, error: string) => Response.json({ error }, { status, headers })

export async function GET() {
  const actor = await directoryActor()
  if (!actor) return fail(403, "Use a current direct administrator account.")
  const { data, error } = await createSupabaseAdminClient().rpc("pending_directory_recoveries", { p_actor: actor.id })
  if (error) return fail(503, "Recovery list unavailable. Refresh and try again.")
  return Response.json(data, { headers })
}

export async function POST(request: Request) {
  const actor = await directoryActor()
  if (!actor || request.headers.get("sec-fetch-site") === "cross-site") return fail(403, "Use a current direct administrator account.")
  if (!request.headers.get("content-type")?.startsWith("application/json") || Number(request.headers.get("content-length")) > 1000)
    return fail(400, "Invalid request.")
  const input = z.strictObject({ request: z.string().uuid() }).safeParse(await request.json().catch(() => null))
  if (!input.success) return fail(400, "Invalid request.")
  const { data, error } = await createSupabaseAdminClient().rpc("recover_directory_invite", {
    p_actor: actor.id, p_request: input.data.request,
  })
  if (error?.code === "42501") return fail(403, "Your access has changed. Refresh the directory.")
  if (error?.code === "23505") return fail(409, "This invitation has changed or cannot be verified. Refresh the directory.")
  if (error || !data) return fail(503, "Unable to confirm recovery. Refresh the directory before retrying.")
  return Response.json(data, { headers })
}
