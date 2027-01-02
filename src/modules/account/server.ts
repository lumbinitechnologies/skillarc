import "server-only"
import { revalidateTag } from "next/cache"
import type { User, SupabaseClient } from "@supabase/supabase-js"
import { cookies } from "next/headers"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { previewCookie } from "@/modules/administration/preview"
import { preferenceFields, profileFields } from "./account"

export const personalHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" }
export const refuse = (status: number, error: string) =>
  Response.json({ error }, { status, headers: personalHeaders })
export const invalid = () => refuse(400, "Check the account details and try again.")
export const unavailable = () => refuse(503, "Could not confirm the change. Try again.")
const forbidden = () => refuse(403, "Account unavailable.")
type Actor = { user: User; client: SupabaseClient }
type Category = "profile" | "preferences" | "picture"
export async function withOwner(request: Request, action: (owner: Actor) => Promise<Response>) {
  try {
    if ((await cookies()).has(previewCookie) || request.headers.get("sec-fetch-site") === "cross-site")
      return forbidden()
    const client = await createSupabaseServerClient()
    const {
      data: { user },
      error,
    } = await client.auth.getUser()
    if (error || !user) return refuse(401, "Sign in to your account.")
    return await action({ user, client })
  } catch {
    return unavailable()
  }
}
function responseFor(kind: Category, user: User, data: Record<string, unknown>) {
  if (kind !== "preferences") return Response.json(data, { headers: personalHeaders })
  const logins = (user.identities ?? []).map((identity) => ({
    provider: identity.provider,
    identifier:
      typeof identity.identity_data?.email === "string" ? identity.identity_data.email : (user.email ?? "—"),
  }))
  return Response.json({ ...data, logins }, { headers: personalHeaders })
}
export async function updateAccount(user: User, kind: Category, p: object) {
  const { data, error } = await createSupabaseAdminClient().rpc("save_account", {
    p_actor: user.id,
    p_kind: kind,
    p,
  })
  if (error?.code === "P4090")
    return refuse(409, "This account changed. Load the saved version to review it before trying again.")
  if (error?.code === "42501") return forbidden()
  if (error?.code?.startsWith("22") || error?.code === "23514") return invalid()
  if (error || !data) return unavailable()
  if (kind !== "preferences") revalidateTag("dashboard:user-profile:" + user.id, "max")
  return responseFor(kind, user, data)
}

export async function readJson(request: Request): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return refuse(415, "Send account details as JSON.")
  const maximum = 32768
  const large = () => refuse(413, "Reduce the amount of information and try again.")
  if (Number(request.headers.get("content-length")) > maximum) return large()
  const stream = request.body?.getReader()
  if (!stream) return invalid()
  const buffer = Buffer.alloc(maximum)
  let size = 0
  try {
    while (true) {
      const { done, value } = await stream.read()
      if (done) break
      if (size + value.length > maximum) {
        await stream.cancel()
        return large()
      }
      buffer.set(value, size)
      size += value.length
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)))
  } catch {
    return invalid()
  }
}
export function getAccount(request: Request, kind: "profile" | "preferences") {
  return withOwner(request, async ({ user }) => {
    const { data, error } = await createSupabaseAdminClient().rpc("read_account", {
      p_actor: user.id,
      p_kind: kind,
    })
    if (error) return refuse(503, "Could not load your account. Try again.")
    if (!data) return forbidden()
    return responseFor(kind, user, data)
  })
}
export function putAccount(request: Request, kind: "profile" | "preferences") {
  return withOwner(request, async ({ user }) => {
    const input = await readJson(request)
    if (input instanceof Response) return input
    const parsed = (kind === "profile" ? profileFields : preferenceFields).safeParse(input)
    if (!parsed.success) return invalid()
    return updateAccount(user, kind, parsed.data)
  })
}
