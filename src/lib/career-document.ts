import "server-only"
import type { UserContext } from "./user-context"
import { createSupabaseAdminClient } from "./supabase-admin"
import { createSupabaseServerClient } from "./supabase-server"
import { applicationFileLimit, validApplicationFile } from "@/modules/admissions/file-rules"
import { hasHeader } from "./file-header"

const headers = { "Cache-Control": "private, no-store" }
const reject = (status: number, error: string) => Response.json({ error }, { status, headers })

export async function uploadCareerDocument(request: Request, actor: UserContext) {
  const unavailable = () => reject(403, "Résumé upload unavailable.")
  if (actor.role !== "STUDENT" || !actor.institution_id || !actor.is_active || actor.isImpersonating ||
      request.headers.get("sec-fetch-site") === "cross-site") return unavailable()
  const length = Number(request.headers.get("content-length"))
  if (!Number.isSafeInteger(length) || length < 1 || length > applicationFileLimit + 8192) {
    return reject(413, "Choose a file up to 15 MiB.")
  }
  const client = await createSupabaseServerClient()
  const { data, error: boardError } = await client.rpc("career_board")
  if (boardError) return reject(503, "Unable to check your current file. Try again.")
  if (!data?.profile || data.role !== "STUDENT") return unavailable()

  const form = await request.formData().catch(() => null)
  const file = form?.get("file")
  const revision = form?.get("revision")
  if (typeof revision !== "string" || !/^[0-9]{1,9}$/.test(revision)) return reject(400, "Check your current résumé.")
  if (Number(revision) !== data.profile.revision) return reject(409, "Your résumé changed. Refresh the page.")
  if (!(file instanceof File) || !/\.(pdf|docx?)$/i.test(file.name) ||
      !validApplicationFile(file.name, file.type, file.size) || form?.getAll("file").length !== 1) {
    return reject(400, "Choose one PDF or Word file up to 15 MiB.")
  }
  const bytes = Buffer.from(await file.arrayBuffer())
  if (!hasHeader(file.type, bytes)) return reject(415, "The file content does not match its format.")

  const admin = createSupabaseAdminClient()
  const bucket = admin.storage.from("resumes")
  const path = ["verified", actor.institution_id, actor.id,
    crypto.randomUUID() + "." + file.name.split(".").pop()?.toLowerCase()].join("/")
  const privacy = await admin.storage.getBucket("resumes")
  if (privacy.error || privacy.data?.public !== false) return unavailable()
  const stored = await bucket.upload(path, bytes, { contentType: file.type, upsert: false })
  if (stored.error) return reject(503, "Unable to upload your résumé. Try again.")

  const result = await admin.rpc("set_career_document", {
    p_actor: actor.id, p_revision: Number(revision), p_path: path, p_name: file.name,
  })
  if (result.error) {
    // A confirmed rejection cannot have linked this new object. Never
    // discard a document after an ambiguous response or an earlier version.
    if (["23514", "42501", "40001"].includes(result.error.code)) {
      await bucket.remove([path])
      if (result.error.code === "40001") return reject(409, "Your résumé changed. Refresh the page.")
      return unavailable()
    }
    return reject(503, "Unable to confirm the upload. Refresh to check your résumé.")
  }
  return Response.json(result.data, { headers })
}
