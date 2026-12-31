import sharp from "sharp"
import { z } from "zod"
import { absent, conflict, eventError, eventHeaders, eventBody, forbidden, getEvent, id, invalid,
  reply, unavailable, version, withEventUser } from "@/lib/event-api"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"

export const dynamic = "force-dynamic"
const bucket = "event-images"
const limit = 10 * 1024 * 1024
const tooLarge = () => reply({ error: "Choose an image up to 10 MiB." }, 413)
const invalidImage = () => reply({ error: "Use a valid JPEG, PNG, WebP or GIF image up to 24 megapixels." }, 415)
const attach = z.strictObject({
  event_id: id, version: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(version),
  type: z.enum(["cover", "gallery"]), caption: z.string().trim().max(150),
})
const remove = z.strictObject({ event_id: id, media_id: id, request: id, version })

// Check the container before decoding. In particular, a vector document
// renamed to a raster extension must never reach the renderer.
function fileFormat(file: File, bytes: Buffer) {
  const hex = bytes.toString("hex", 0, 8)
  if (file.type === "image/png" && /\.png$/i.test(file.name) && hex === "89504e470d0a1a0a") return "png"
  if (file.type === "image/jpeg" && /\.jpe?g$/i.test(file.name) && hex.startsWith("ffd8ff")) return "jpeg"
  if (file.type === "image/gif" && /\.gif$/i.test(file.name) && /^GIF8[79]a/.test(bytes.toString("ascii", 0, 6))) return "gif"
  if (file.type === "image/webp" && /\.webp$/i.test(file.name) && hex.startsWith("52494646") &&
      bytes.toString("ascii", 8, 12) === "WEBP") return "webp"
  return null
}

async function imageBytes(file: File) {
  const input = Buffer.from(await file.arrayBuffer())
  const format = fileFormat(file, input)
  if (!format) return null
  try {
    const image = sharp(input, { limitInputPixels: 24000000, failOn: "warning", pages: 1 })
    const info = await image.metadata()
    if (info.format !== format || info.width * info.height > 24000000) return null
    // Keep one still frame and apply orientation before dropping metadata.
    return await image.rotate().resize(2560, 2560, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 }).toBuffer()
  } catch {
    return null
  }
}

export async function GET(request: Request) {
  return withEventUser(request, async actor => {
    const params = new URL(request.url).searchParams
    const photo = id.safeParse(params.get("photo"))
    const activity = id.safeParse(params.get("event_id"))
    if (!activity.success || !photo.success) return invalid()
    const admin = createSupabaseAdminClient()
    const path = () => admin.rpc("event_media_path", {
      p_actor: actor.id, p_event: activity.data, p_photo: photo.data,
    })
    const current = await path()
    if (current.error) return unavailable()
    if (!current.data) return absent()
    const result = await admin.storage.from(bucket).download(current.data)
    if (result.error || !result.data) return absent()
    const bytes = await result.data.arrayBuffer()
    // Recheck revocation after the storage round trip.
    const latest = await path()
    if (latest.error || latest.data !== current.data) return absent()
    return new Response(bytes, { headers: {
      ...eventHeaders, "Content-Type": "image/webp", "Content-Disposition": 'inline; filename="event-photo.webp"',
      "Cross-Origin-Resource-Policy": "same-origin", "Content-Security-Policy": "default-src 'none'",
    } })
  })
}

export async function POST(request: Request) {
  return withEventUser(request, async actor => {
    const length = Number(request.headers.get("content-length"))
    if (!Number.isSafeInteger(length) || length < 1 || length > limit + 8192) return tooLarge()
    const form = await request.formData().catch(() => null)
    if (!form || !form.has("file") || [...form.keys()].some(key => form.getAll(key).length !== 1)) return invalid()
    const file = form.get("file")
    form.delete("file")
    const values = attach.safeParse({ caption: "", ...Object.fromEntries(form) })
    if (!values.success || !(file instanceof File) || !file.size) return invalid()
    const event = await getEvent(actor, values.data.event_id)
    if (event instanceof Response) return event
    if (!event.can_manage || event.state === "CANCELLED") return forbidden()
    if (values.data.version !== event.revision) return conflict()
    if (file.size > limit) return tooLarge()
    const bytes = await imageBytes(file)
    if (!bytes || bytes.length > limit) return invalidImage()
    const admin = createSupabaseAdminClient()
    const privacy = await admin.storage.getBucket(bucket)
    if (privacy.error || privacy.data?.public !== false) return unavailable()
    const path = ["verified", event.institution_id, event.id, crypto.randomUUID() + ".webp"].join("/")
    const files = admin.storage.from(bucket)
    const saved = await files.upload(path, bytes, { contentType: "image/webp", upsert: false })
    if (saved.error) return unavailable()
    const result = await admin.rpc("set_event_media", {
      p_actor: actor.id, p_event: event.id, p_version: event.revision, p_kind: values.data.type,
      p_path: path, p_caption: values.data.caption, p_photo: null,
    })
    if (result.error || !result.data) {
      // Only undo an unlinked upload after a definite database rejection.
      // On an ambiguous response preserve it for reconciliation.
      if (["40001", "42501", "23514", "P0002"].includes(result.error?.code ?? "")) await files.remove([path])
      return eventError(result.error?.code)
    }
    return reply(result.data, 201)
  })
}

export async function DELETE(request: Request) {
  return withEventUser(request, async actor => {
    const form = remove.safeParse(await eventBody(request))
    if (!form.success) return invalid()
    const event = await getEvent(actor, form.data.event_id)
    if (event instanceof Response) return event
    if (!event.can_manage) return forbidden()
    const admin = createSupabaseAdminClient()
    const { data, error } = await admin.rpc("set_event_media", {
      p_actor: actor.id, p_event: event.id, p_version: form.data.version,
      p_kind: null, p_path: null, p_caption: null, p_photo: form.data.media_id,
    })
    return error || !data ? eventError(error?.code) : reply(data)
  })
}
