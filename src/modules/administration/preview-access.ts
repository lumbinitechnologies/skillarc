import "server-only"
import { createHash, randomBytes } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import { cookies } from "next/headers"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { previewCookie, type Preview } from "./preview"

export const privateHeaders = { "Cache-Control": "private, no-store" }
export const rejectPreview = (status = 403) =>
  Response.json(
    {
      error:
        status === 400
          ? "Check the preview selection."
          : status === 404
            ? "Selection unavailable."
            : status === 409
              ? "Exit the current preview first."
              : status === 503
                ? "Could not confirm the selection. Try again."
                : "Use a direct platform administrator session.",
    },
    { status, headers: privateHeaders },
  )
export async function platformOperator() {
  const client = await createSupabaseServerClient()
  const {
    data: { user },
    error,
  } = await client.auth.getUser()
  if (!user || error) return null
  const profile = await client.from("users").select("role,is_active").eq("id", user.id).maybeSingle()
  if (profile.error || profile.data?.role !== "SUPER_ADMIN" || !profile.data?.is_active) return null
  return { actor: user.id, client }
}
export async function mayChoose() {
  if ((await cookies()).has(previewCookie)) return false
  return Boolean(await platformOperator())
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex")
}
export function newCredential() {
  return randomBytes(32).toString("hex")
}
export async function previewKey(client: SupabaseClient, actor: string, token: string) {
  if (!/^[0-9a-f]{64}$/.test(token)) return null
  // Refreshes keep their verified Auth session ID. A different browser or
  // another sign-in by the same person must not inherit this context.
  const { data, error } = await client.auth.getClaims()
  const claims = data?.claims
  if (error || claims?.sub !== actor || typeof claims.session_id !== "string" || !claims.session_id) return null
  return {
    p_actor: actor,
    p_session: digest("sign-in/" + claims.session_id),
    p_credential: digest("preview/" + token),
  }
}
export async function readPreview(client: SupabaseClient, actor: string, token: string): Promise<Preview | null> {
  const key = await previewKey(client, actor, token)
  if (!key) return null
  const { data, error } = await createSupabaseAdminClient().rpc("read_role_preview", key)
  return error ? null : data
}
export async function previewFailure() {
  return (await cookies()).has(previewCookie)
    ? rejectPreview()
    : Response.json({ error: "Unauthorized" }, { status: 401, headers: privateHeaders })
}
