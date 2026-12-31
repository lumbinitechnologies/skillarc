import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { reportActor, readReport } from "@/modules/administration/reports-server"
import { reportQuery, reportSubmission } from "@/modules/administration/reporting"

export const dynamic = "force-dynamic"
const headers = { "Cache-Control": "private, no-store" }
const fail = (status: number, error: string) => Response.json({ error }, { status, headers })
const denied = () => fail(403, "Use a direct platform administrator session.")
const invalid = () => fail(400, "Check the selected fields and date range.")
function response(data: unknown, error?: { code: string } | null) {
  if (error?.code === "42501") return denied()
  if (error?.code === "P0002") return fail(404, "That reporting scope is unavailable.")
  if (error?.code === "23505")
    return fail(409, "These settings changed in another session. Reload settings to continue.")
  if (error?.code.startsWith("22")) return invalid()
  if (error || !data) return fail(503, "Unable to confirm the report. Please retry.")
  return Response.json(data, { headers })
}

export async function GET(request: Request) {
  try {
    const actor = await reportActor()
    if (!actor) return denied()
    const params = new URL(request.url).searchParams
    if (new Set(params.keys()).size !== params.size) return invalid()
    const input = reportQuery.safeParse(Object.fromEntries(params))
    if (!input.success) return invalid()
    const { data, error } = await readReport(actor, input.data)
    return response(data, error)
  } catch {
    return response(null)
  }
}

export async function POST(request: Request) {
  try {
    const actor = await reportActor()
    if (!actor || request.headers.get("sec-fetch-site") === "cross-site") return denied()
    if (
      !request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > 4096
    )
      return invalid()
    const input = reportSubmission.safeParse(await request.json().catch(() => null))
    if (!input.success) return invalid()
    const { data, error } = await createSupabaseAdminClient().rpc("save_report_settings", {
      p_actor: actor,
      p: input.data,
    })
    return response(data, error)
  } catch {
    return response(null)
  }
}
