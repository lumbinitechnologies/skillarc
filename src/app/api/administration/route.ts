import { revalidateTag } from "next/cache"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { sendInviteEmail } from "@/lib/auth-email"
import { getRequestAppOrigin } from "@/lib/invite-user"
import { directoryChange, type DirectoryChange } from "@/modules/administration/directory"
import { directoryActor, fetchDirectory } from "@/modules/administration/server"

export const dynamic = "force-dynamic"

const headers = { "Cache-Control": "private, no-store" }
const fail = (status: number, error: string) => Response.json({ error }, { status, headers })
const denied = () => fail(403, "Use a current administrator account to make this change.")
const unavailable = () => fail(503, "Unable to confirm this request. Retry or refresh the directory.")
const invalid = () => fail(400, "Check the fields and try again.")
const conflict = () =>
  fail(409, "This record has changed or is already in use. Check the directory before continuing.")

function failedCommand(code: string) {
  if (code === "42501") return denied()
  if (code === "P0002") return fail(404, "This record is unavailable.")
  if (code === "23505" || code === "23503") return conflict()
  if (code === "P0429") return fail(429, "Please wait before sending another invitation.")
  if (code.startsWith("22")) return invalid()
  return unavailable()
}

export async function GET() {
  try {
    const actor = await directoryActor()
    if (!actor) return denied()
    const data = await fetchDirectory(actor.role)
    return data ? Response.json(data, { headers }) : denied()
  } catch {
    return unavailable()
  }
}

type Outcome = { id?: string; status: number; revision?: number; delivery?: "sent" | "failed" }
type Reservation = { email: string; id?: string; binding: string }

function receipt(result: Outcome) {
  if (result.status === 409) return conflict()
  if (!result.id || ![200, 201, 202].includes(result.status)) return unavailable()
  const { id, revision, delivery } = result
  return Response.json({ id, revision, delivery }, { status: result.status, headers })
}

// A single caller receives a reservation. Save the membership before sending.
// Retrying the same request can only read its result, never send a second link.
async function invite(actor: string, change: DirectoryChange, destination: Reservation, origin: string) {
  if (change.action !== "invite" && change.action !== "resend") return invalid()
  const db = createSupabaseAdminClient()
  const finish = (step: "abort" | "bind" | "sent" | "failed", target: string | null) =>
    db.rpc("complete_directory_invite", {
      p_actor: actor,
      p_request: change.request,
      p_binding: destination.binding,
      p_target: target,
      p_step: step,
    })
  const redirectTo = origin + "/auth/callback"
  const email = destination.email
  const generated = await db.auth.admin.generateLink(
    change.action === "invite"
      ? { type: "invite", email, options: { redirectTo, data: { directory_reservation: destination.binding } } }
      : { type: "recovery", email, options: { redirectTo } },
  )
  const target = generated.data?.user
  const actionLink = generated.data?.properties?.action_link
  if (
    generated.error ||
    !target ||
    !actionLink ||
    target.email?.toLowerCase() !== email ||
    (change.action === "resend" && (target.id !== destination.id || target.id !== change.id))
  ) {
    // Auth may have committed before its response failed. Keep the original
    // marker-bound reservation available to directory recovery.
    if (change.action === "invite") return unavailable()
    await finish("abort", null)
    return conflict()
  }
  const bound = await finish("bind", target.id)
  if (bound.error || !bound.data || bound.data.email !== email) {
    if (change.action === "resend" && bound.error?.code === "23505") await finish("abort", null)
    return bound.error ? failedCommand(bound.error.code) : unavailable()
  }
  const sent = await sendInviteEmail({
    to: email,
    role: bound.data.role,
    institutionName: bound.data.name,
    actionLink,
  })
    .then((value) => value.success)
    .catch(() => false)
  const closed = await finish(sent ? "sent" : "failed", target.id)
  return closed.error || !closed.data ? unavailable() : receipt(closed.data)
}

export async function POST(request: Request) {
  try {
    const actor = await directoryActor()
    if (!actor || request.headers.get("sec-fetch-site") === "cross-site") return denied()
    if (
      !request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > 16000
    )
      return invalid()
    const input = directoryChange.safeParse(await request.json().catch(() => null))
    if (!input.success) return invalid()
    const change = input.data
    const origin = change.action === "invite" || change.action === "resend" ? await getRequestAppOrigin() : null
    const db = createSupabaseAdminClient()
    for (let attempt = 0; attempt < 14; attempt++) {
      const { data, error } = await db.rpc("change_directory", { p_actor: actor.id, p: change })
      if (error) return failedCommand(error.code)
      if (!data) return unavailable()
      if (data.status === 100 && origin) return await invite(actor.id, change, data, origin)
      if (data.status !== 102) {
        if (change.action === "organization") revalidateTag("dashboard-organization-features", { expire: 0 })
        return receipt(data)
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(400, 40 * (attempt + 1))))
    }
    return unavailable()
  } catch {
    return unavailable()
  }
}
