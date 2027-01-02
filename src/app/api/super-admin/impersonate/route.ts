import { cookies } from "next/headers"
import { NextResponse, type NextRequest } from "next/server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { previewCookie, selectedPreview } from "@/modules/administration/preview"
import {
  platformOperator,
  newCredential,
  previewKey,
  privateHeaders,
  rejectPreview,
} from "@/modules/administration/preview-access"

const legacy = [
  "sa_impersonate_role",
  "sa_impersonate_org_id",
  "sa_impersonate_inst_id",
  "sa_impersonate_user_id",
]
export async function POST(request: NextRequest) {
  try {
    if (request.headers.get("sec-fetch-site") === "cross-site") return rejectPreview()
    const operator = await platformOperator()
    if (!operator) return rejectPreview()
    if (
      !request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > 4096
    )
      return rejectPreview(400)
    const body = await request.json().catch(() => null)
    const previous = (await cookies()).get(previewCookie)
    const response = NextResponse.json({ success: true }, { headers: privateHeaders })
    for (const name of legacy) response.cookies.delete(name)
    const admin = createSupabaseAdminClient()
    if (body?.clear === true && Object.keys(body).length === 1) {
      if (previous && /^[0-9a-f]{64}$/.test(previous.value)) {
        const key = await previewKey(operator.client, operator.actor, previous.value)
        if (!key) return rejectPreview(503)
        const { data, error } = await admin.rpc("end_role_preview", key)
        if (error || data !== true) return rejectPreview(error?.code === "42501" ? 403 : 503)
      }
      response.cookies.delete(previewCookie)
      return response
    }
    if (previous) return rejectPreview(409)
    const input = selectedPreview.safeParse(body)
    if (!input.success) return rejectPreview(400)
    const token = newCredential()
    const key = await previewKey(operator.client, operator.actor, token)
    if (!key) return rejectPreview(403)
    const { data, error } = await admin.rpc("begin_role_preview", { ...key, p: input.data })
    if (error || data !== true)
      return rejectPreview(
        error?.code === "P0002" ? 404 : error?.code === "42501" ? 403 : error?.code === "22023" ? 400 : 503,
      )
    // Server expiry is strict. Retain the session marker past that time so a
    // stale tab cannot silently fall through to elevated operations.
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(request.nextUrl.hostname)
    response.cookies.set(previewCookie, token, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: !local || request.nextUrl.protocol === "https:",
    })
    return response
  } catch {
    return rejectPreview(503)
  }
}
