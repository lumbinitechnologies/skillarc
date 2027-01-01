import { hasHeader } from "@/lib/file-header"
import "server-only"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { applicationBatchLimit, applicationFileLimit, fileType, validApplicationFile } from "./file-rules"

export const applicationBucket = "student-documents"

type SlotFile = { path: string; name: string; label: string; type: string; size: number }
const secretHash = (secret: string) => createHash("sha256").update(secret).digest("hex")

export class ApplicantUploadError extends Error {
  constructor(message: string, readonly status: 409 | 422) {
    super(message)
  }
}

async function privateBucket() {
  const db = createSupabaseAdminClient()
  const { data, error } = await db.storage.getBucket(applicationBucket)
  if (error || !data || data.public || data.file_size_limit !== 20 * 1024 * 1024) {
    throw new Error("Private application storage unavailable")
  }
  return db.storage.from(applicationBucket)
}

// Cleanup is deliberately opportunistic: there is no promise of deletion by a
// deadline when there is no traffic. The database claim fences finalization.
export async function cleanupApplicationSlots() {
  const db = createSupabaseAdminClient()
  try {
    const { data, error } = await db.rpc("claim_applicant_upload_cleanup")
    if (error || !data?.length) return
    const slot = data[0]
    const bucket = await privateBucket()
    const paths = (slot.files as SlotFile[]).map(file => file.path)
    const removed = await bucket.remove(paths)
    if (removed.error) throw removed.error
    await db.from("applicant_upload_slots").update({ state: "cleaned", last_cleanup_at: new Date().toISOString(), cleanup_claimed_at: null })
      .eq("id", slot.id).eq("state", "cleaning").eq("cleanup_claimed_at", slot.cleanup_claimed_at)
  } catch {
    // A later request retries the durable cleaning claim.
    console.error("Application upload cleanup requires reconciliation")
  }
}

function tokenExpiry(token: string) {
  try {
    const value = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()) as { exp?: number }
    return Number.isSafeInteger(value.exp) && value.exp! > Date.now() / 1000 ? value.exp! : null
  } catch { return null }
}

export async function createApplicationSlot(campus: string, input: unknown) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 12) throw new Error("Invalid files")
  const id = randomUUID()
  let total = 0
  const files: SlotFile[] = input.map(item => {
    if (!item || typeof item !== "object" || typeof item.name !== "string" || typeof item.type !== "string" ||
      typeof item.size !== "number" || !Number.isSafeInteger(item.size) || !validApplicationFile(item.name, item.type, item.size)) throw new Error("Invalid files")
    total += item.size
    return { name: item.name, type: item.type.toLowerCase(), size: item.size,
      label: typeof item.label === "string" ? item.label.trim().slice(0, 100) : "Supporting document",
      path: `${campus}/applications/${id}/${randomUUID()}.${item.name.split(".").pop()?.toLowerCase()}` }
  })
  if (total > applicationBatchLimit) throw new Error("Invalid files")
  const bucket = await privateBucket()
  const db = createSupabaseAdminClient()
  const secret = randomBytes(32).toString("base64url")
  const hash = secretHash(secret)
  await cleanupApplicationSlots()
  const allocation = await db.rpc("create_applicant_upload_slot", { p_id: id, p_campus: campus, p_hash: hash, p_files: files })
  if (allocation.error || !allocation.data) throw new Error("Upload capacity unavailable")
  const grants = []
  let earliest = Infinity
  let latest = 0
  for (const file of files) {
    const signed = await bucket.createSignedUploadUrl(file.path)
    if (signed.error || !signed.data) throw new Error("Upload unavailable")
    const exp = tokenExpiry(signed.data.token)
    if (!exp) throw new Error("Upload unavailable")
    earliest = Math.min(earliest, exp)
    latest = Math.max(latest, exp)
    grants.push({ path: file.path, token: signed.data.token })
  }
  // No grant is returned unless its expiry is durably recorded. A cleanup
  // claim racing a slow signer prevents this state change and token release.
  const ready = await db.from("applicant_upload_slots").update({ state: "ready", ready_expires_at: new Date(earliest * 1000).toISOString(), grant_expires_at: new Date(latest * 1000).toISOString() })
    .eq("id", id).eq("state", "signing").select("id").maybeSingle()
  if (ready.error || !ready.data) throw new Error("Upload unavailable")
  return { id, secret, grants }
}

export async function cancelApplicationSlot(id: string, secret: string) {
  const db = createSupabaseAdminClient()
  const result = await db.from("applicant_upload_slots").update({ state: "cancelled" })
    .eq("id", id).eq("secret_hash", secretHash(secret)).eq("state", "ready").select("id").maybeSingle()
  if (result.error) throw result.error
  return Boolean(result.data)
}

export async function applicationSlotResult(id: string, secret: string) {
  const { data, error } = await createSupabaseAdminClient().from("applicant_upload_slots").select("state,result")
    .eq("id", id).eq("secret_hash", secretHash(secret)).maybeSingle()
  if (error || !data) throw new Error("Upload unavailable")
  return { state: data.state, result: data.state === "committed" ? data.result : null }
}

export async function submitApplicationSlot(draft: { institution_id: string }, id: string, secret: string) {
  const db = createSupabaseAdminClient()
  const hash = secretHash(secret)
  const { data: slot, error } = await db.from("applicant_upload_slots").select("*")
    .eq("id", id).eq("secret_hash", hash).maybeSingle()
  if (error) throw error
  if (!slot || slot.institution_id !== draft.institution_id) throw new ApplicantUploadError("Upload unavailable. Start again with your attachments.", 409)
  if (slot.state === "committed") return slot.result
  if (slot.state !== "ready" || Date.parse(slot.ready_expires_at) <= Date.now()) throw new ApplicantUploadError("Upload expired or cancelled. Start again with your attachments.", 409)
  const bucket = await privateBucket()
  const records = []
  const documents = []
  let total = 0
  for (const file of slot.files as SlotFile[]) {
    const { data, error: downloadError } = await bucket.download(file.path)
    if (downloadError || !data || data.size !== file.size || !validApplicationFile(file.name, file.type, data.size)) throw new ApplicantUploadError("Check that each attachment finished uploading.", 422)
    const bytes = Buffer.from(await data.arrayBuffer())
    if (!hasHeader(file.type, bytes)) throw new ApplicantUploadError("An attachment does not match its selected file type.", 422)
    total += bytes.length
    if (total > applicationBatchLimit) throw new ApplicantUploadError("Attachments exceed the total file size limit.", 422)
    records.push({ document_name: file.label + " (" + file.name + ")", file_url: file.path })
    documents.push({ name: file.label, file_name: file.name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") })
  }
  const result = await db.rpc("finish_applicant_upload_slot", {
    p_id: id, p_hash: hash, p_application: { ...draft, id, application_data: { documents } }, p_files: records,
  })
  if (result.error) throw result.error
  return result.data
}

export function decodeApplicationFile(content: unknown) {
  if (typeof content !== "string" || content.length > Math.ceil(applicationFileLimit / 3) * 4 + 128) return null
  const match = /^data:([\w.+/-]+);base64,/.exec(content)
  if (!match) return null
  const type = match[1].toLowerCase()
  const encoded = content.slice(match[0].length)
  const bytes = Buffer.from(encoded, "base64")
  if (bytes.length > applicationFileLimit || bytes.toString("base64") !== encoded || !hasHeader(type, bytes)) return null
  return { type, bytes }
}

export function parseApplicationFiles(input: unknown) {
  if (!Array.isArray(input) || input.length > 12) return null
  const files = []
  let total = 0
  for (const item of input) {
    if (!item || typeof item !== "object") return null
    const name = item.file_name ?? item.fileName
    const file = decodeApplicationFile(item.file_url ?? item.fileData)
    if (!file || typeof name !== "string" || !validApplicationFile(name, file.type, file.bytes.length)) return null
    total += file.bytes.length
    if (total > applicationBatchLimit) return null
    const label = typeof item.name === "string" ? item.name.trim().slice(0, 100) : "Supporting document"
    files.push({ ...file, name, label, checksum: createHash("sha256").update(file.bytes).digest("hex") })
  }
  return files
}

export async function submitApplication(
  draft: { institution_id: string }, files: NonNullable<ReturnType<typeof parseApplicationFiles>>,
) {
  const db = createSupabaseAdminClient()
  const id = randomUUID()
  if (!files.length) {
    const result = await db.rpc("submit_public_application", {
      p_application: { ...draft, id, application_data: { documents: [] } }, p_files: [],
    })
    if (result.error) throw result.error
    return result.data
  }
  const bucket = await privateBucket()
  const hash = secretHash(randomBytes(32).toString("base64url"))
  const slotFiles: SlotFile[] = files.map(file => ({
    name: file.name, label: file.label, type: file.type, size: file.bytes.length,
    path: `${draft.institution_id}/applications/${id}/${randomUUID()}.${file.name.split(".").pop()?.toLowerCase()}`,
  }))
  await cleanupApplicationSlots()
  const allocation = await db.rpc("create_applicant_upload_slot", { p_id: id, p_campus: draft.institution_id, p_hash: hash, p_files: slotFiles })
  if (allocation.error || !allocation.data) throw new Error("Upload capacity unavailable")
  const records = []
  const documents = []
  let finishing = false
  try {
    for (const [index, file] of files.entries()) {
      const path = slotFiles[index].path
      const { error } = await bucket.upload(path, file.bytes, { contentType: file.type, upsert: false })
      if (error) throw new Error("Private document upload failed")
      records.push({ document_name: file.label + " (" + file.name + ")", file_url: path })
      documents.push({ name: file.label, file_name: file.name, size: file.bytes.length, sha256: file.checksum })
    }
    // No signed grants exist for this server-side upload. Cleanup waits ten
    // minutes after this timestamp and locks the same slot as finalization.
    const ready = await db.from("applicant_upload_slots").update({ state: "ready", ready_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(), grant_expires_at: new Date().toISOString() })
      .eq("id", id).eq("secret_hash", hash).eq("state", "signing").select("id").maybeSingle()
    if (ready.error || !ready.data) throw new Error("Upload unavailable")
    finishing = true
    const result = await db.rpc("finish_applicant_upload_slot", {
      p_id: id, p_hash: hash, p_application: { ...draft, id, application_data: { documents } }, p_files: records,
    })
    if (result.error) throw result.error
    return result.data
  } catch (error) {
    if (!finishing) {
      // No finalization was sent. Make this slot eligible for fenced cleanup;
      // if this update is uncertain, the signing/ready expiry still recovers it.
      try {
        await db.from("applicant_upload_slots").update({ state: "cancelled", grant_expires_at: new Date(Date.now() - 11 * 60 * 1000).toISOString() })
          .eq("id", id).eq("secret_hash", hash).in("state", ["signing", "ready"])
        await cleanupApplicationSlots()
      } catch { console.error("Application upload requires reconciliation") }
    }
    // Once finish has been sent, even an error can hide an in-flight commit.
    // The durable cleanup claim waits for the transaction's row lock and can
    // only remove objects if the slot did not become committed.
    throw error
  }
}

export async function readApplicationFile(campus: string, id: string, path: string) {
  // Older applications can have embedded data, never follow arbitrary URLs.
  if (path.startsWith("data:")) return decodeApplicationFile(path)
  const prefix = campus + "/applications/" + id + "/"
  if (!path.startsWith(prefix) || !/^[a-f0-9-]{36}\.[a-z]+$/.test(path.slice(prefix.length))) return null
  const type = fileType(path)
  if (!type) return null
  const { data } = await createSupabaseAdminClient().storage.from(applicationBucket).download(path)
  if (!data || data.size > applicationFileLimit) return null
  const bytes = Buffer.from(await data.arrayBuffer())
  return hasHeader(type, bytes) ? { type, bytes } : null
}
