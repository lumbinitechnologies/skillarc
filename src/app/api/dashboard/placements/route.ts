import { z } from "zod"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { loadPlacementDashboardData } from "@/lib/dashboard-read-models"

export const dynamic = "force-dynamic"

const headers = { "Cache-Control": "private, no-store" }
const fail = (status: number, error: string) => Response.json({ error }, { status, headers })
const unavailable = () => fail(403, "Placements are unavailable at this institution.")
const uuid = z.string().uuid()
const version = z.number().int().positive()
const details = z.string().trim().max(4000).optional()
const edit = { id: uuid.optional(), version: version.optional() }
const change = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("company"), request: uuid, ...edit, campus: uuid,
    name: z.string().trim().min(1).max(180), website: z.string().trim().max(400).optional(), description: details }),
  z.strictObject({ action: z.enum(["archive", "restore"]), request: uuid, campus: uuid, id: uuid, version }),
  z.strictObject({ action: z.literal("drive"), request: uuid, ...edit, company: uuid,
    title: z.string().trim().min(1).max(180), description: details, deadline: z.union([z.iso.date(), z.literal("")]).optional() }),
  z.strictObject({ action: z.enum(["close", "reopen"]), request: uuid, id: uuid, version }),
  z.strictObject({ action: z.literal("apply"), request: uuid, post: uuid, version, document: uuid }),
  z.strictObject({ action: z.enum(["claim", "release", "withdraw"]), request: uuid, application: uuid, version }),
  z.strictObject({ action: z.literal("remove-resume"), request: uuid, document: uuid, version }),
])

export async function GET() {
  const context = await getCurrentUserContext()
  if (!context) return fail(401, "Sign in to continue.")
  try {
    const data = await loadPlacementDashboardData(context)
    return data ? Response.json(data, { headers }) : unavailable()
  } catch {
    return fail(503, "Unable to load placements right now.")
  }
}

export async function POST(request: Request) {
  const actor = await getCurrentUserContext()
  if (!actor?.is_active || actor.isImpersonating || request.headers.get("sec-fetch-site") === "cross-site") return unavailable()
  if (!request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > 24000) return fail(400, "Check the form fields.")
  const input = change.safeParse(await request.json().catch(() => null))
  if (!input.success) return fail(400, "Check the form fields.")
  try {
    const client = await createSupabaseServerClient()
    const { data, error } = await client.rpc("career_change", { p: input.data })
    if (!error && data) return Response.json(data, { headers })
    if (error?.code === "42501") return unavailable()
    if (error?.code === "23514") return fail(400, "Check the company or posting details.")
    if (["23505", "40001"].includes(error?.code ?? "")) {
      return fail(409, "This record already exists or has changed. Refresh and check the current details.")
    }
  } catch {
    // The client can safely retry with its original identifier.
  }
  return fail(503, "Unable to confirm the change. Retry or refresh to verify it.")
}
