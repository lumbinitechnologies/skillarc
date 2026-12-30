import "server-only"
import { createHash, randomUUID } from "node:crypto"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { applicationBatchLimit, applicationFileLimit, fileType, validApplicationFile } from "./file-rules"

export const applicationBucket = "student-documents"

// Check declared formats against their containers. These checks are separate
// from the scanner required for production by the document storage policy.
function hasHeader(type: string, bytes: Buffer) {
  const header = bytes.subarray(0, 8).toString("hex")
  switch (type) {
    case "image/png": return header === "89504e470d0a1a0a" && bytes.subarray(-8, -4).toString() === "IEND"
    case "image/jpeg": return header.startsWith("ffd8ff") && bytes.subarray(-2).toString("hex") === "ffd9"
    case "application/pdf": return header.startsWith("255044462d") && bytes.subarray(-1024).includes("%%EOF")
    case "application/msword": return header === "d0cf11e0a1b11ae1" && bytes.length >= 512
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return header.startsWith("504b0304") && bytes.includes("[Content_Types].xml") && bytes.includes("word/document.xml")
    default: return false
  }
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
  const bucket = db.storage.from(applicationBucket)
  const uploaded: string[] = []
  const records = []
  const documents = []
  if (files.length) {
    const { data } = await db.storage.getBucket(applicationBucket)
    if (!data || data.public) throw new Error("Private application storage unavailable")
  }
  try {
    for (const file of files) {
      const extension = file.name.split(".").pop()?.toLowerCase()
      const path = draft.institution_id + "/applications/" + id + "/" + randomUUID() + "." + extension
      const { error } = await bucket.upload(path, file.bytes, { contentType: file.type, upsert: false })
      if (error) throw new Error("Private document upload failed")
      uploaded.push(path)
      records.push({ document_name: file.label + " (" + file.name + ")", file_url: path })
      documents.push({ name: file.label, file_name: file.name, size: file.bytes.length, sha256: file.checksum })
    }
    const result = await db.rpc("submit_public_application", {
      p_application: { ...draft, id, application_data: { documents } },
      p_files: records,
    })
    if (result.error) throw result.error
    return result.data
  } catch (error) {
    // A network interruption can hide a successful commit. Never discard a
    // document if the corresponding application might have been committed.
    if (uploaded.length) {
      const check = await db.from("admissions_applications").select("id").eq("id", id).maybeSingle()
      if (!check.error && !check.data) {
        const cleanup = await bucket.remove(uploaded)
        if (cleanup.error) console.error("Application upload requires reconciliation")
      }
    }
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
