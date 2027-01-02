// Current pictures have a random public address with no account identifier.
// Recognize only the previous uploader's raster path on our configured host.
// Never fetch unrelated remote pictures or republish a legacy object.
const id = "[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}"
const portrait = new RegExp("^/api/account/avatar\\?image=" + id + "$")
const previous = new RegExp(
  "^/storage/v1/object/public/avatars/" + id + "/[0-9]{10,17}\\.(jpg|jpeg|gif|png|webp)$",
  "i",
)
export function isPortrait(value: string | null | undefined): value is string {
  if (!value) return false
  if (portrait.test(value)) return true
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!base) return false
  try {
    const image = new URL(value)
    return (
      image.origin === new URL(base).origin &&
      image.href === image.origin + image.pathname &&
      previous.test(image.pathname)
    )
  } catch {
    return false
  }
}
