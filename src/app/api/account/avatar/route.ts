import sharp from "sharp"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { fileFormat } from "@/lib/raster-format"
import { pictureChoice, pictureLimit, pictureQuery, pictureRemoval } from "@/modules/account/account"
import {
  invalid,
  personalHeaders,
  readJson,
  refuse,
  updateAccount,
  withOwner,
} from "@/modules/account/server"

export const dynamic = "force-dynamic"
const oversized = () => refuse(413, "Choose a picture up to 5 MiB.")
const unsupported = () => refuse(415, "Choose a valid JPEG, PNG, WebP or GIF up to 24 megapixels.")
async function currentBytes(file: File) {
  try {
    const input = Buffer.from(await file.arrayBuffer())
    const format = fileFormat(file, input)
    if (!format) return null
    const image = sharp(input, { limitInputPixels: 24000000, failOn: "warning", pages: 1 })
    const info = await image.metadata()
    if (info.format !== format || info.width * info.height > 24000000) return null
    return await image
      .rotate()
      .resize(512, 512, { fit: "cover", withoutEnlargement: false })
      .webp({ quality: 85 })
      .toBuffer()
  } catch {
    return null
  }
}

// Only a complete, random address identifies a picture. This is the
// existing public avatar audience. Never resolve an owner or list images.
export async function GET(request: Request) {
  const absent = () => refuse(404, "No picture available.")
  const params = new URL(request.url).searchParams
  const input = pictureQuery.safeParse(Object.fromEntries(params))
  if (params.size !== 1 || !input.success) return absent()
  try {
    const { data, error } = await createSupabaseAdminClient().rpc("read_account_picture", {
      p_image: input.data.image,
    })
    if (error) return refuse(503, "Could not load this picture.")
    if (!data) return absent()
    return new Response(new Uint8Array(Buffer.from(data, "base64")), {
      headers: {
        ...personalHeaders,
        "Content-Type": "image/webp",
        "Cross-Origin-Resource-Policy": "same-origin",
        "X-Robots-Tag": "noindex, noimageindex, noarchive",
        "Content-Disposition": 'inline; filename="portrait.webp"',
      },
    })
  } catch {
    return refuse(503, "Could not load this picture.")
  }
}

export function POST(request: Request) {
  return withOwner(request, async ({ user }) => {
    let revision: number, operation: string, bytes: Buffer | null
    if (request.headers.get("content-type")?.toLowerCase().startsWith("multipart/form-data;")) {
      const size = Number(request.headers.get("content-length"))
      if (!Number.isSafeInteger(size) || size < 1 || size > pictureLimit + 8192) return oversized()
      const form = await request.formData().catch(() => null)
      if (!form || Array.from(form.keys()).length !== 4 || form.get("acknowledge_public") !== "true")
        return invalid()
      const file = form.get("file")
      const value = form.get("revision")
      if (
        !(file instanceof File) ||
        file.size === 0 ||
        typeof value !== "string" ||
        !/^(0|[1-9]\d{0,9})$/.test(value)
      )
        return invalid()
      const change = pictureRemoval.safeParse({ request: form.get("request"), revision: Number(value) })
      if (!change.success) return invalid()
      if (file.size > pictureLimit) return oversized()
      operation = change.data.request
      revision = change.data.revision
      bytes = await currentBytes(file)
    } else {
      const input = await readJson(request)
      if (input instanceof Response) return input
      const selected = pictureChoice.safeParse(input)
      if (!selected.success) return invalid()
      operation = selected.data.request
      revision = selected.data.revision
      // Next's optimizer disables SVG loading in the shared Sharp process.
      // The fixed preset ID selects an application-owned WebP rendition.
      bytes = await readFile(join(process.cwd(), "public", "account-presets", selected.data.preset + ".webp"))
    }
    if (!bytes || bytes.length > 524288) return unsupported()
    return updateAccount(user, "picture", {
      request: operation,
      revision,
      acknowledge_public: true,
      content: bytes.toString("base64"),
    })
  })
}
export function DELETE(request: Request) {
  return withOwner(request, async ({ user }) => {
    const input = await readJson(request)
    if (input instanceof Response) return input
    const removal = pictureRemoval.safeParse(input)
    if (!removal.success) return invalid()
    return updateAccount(user, "picture", { ...removal.data, remove: true })
  })
}
