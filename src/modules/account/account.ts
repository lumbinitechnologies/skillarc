import { z } from "zod"

export const pictureLimit = 5 * 1024 * 1024
export const languages = {
  "en-US": "English (United States)",
  "en-GB": "English (United Kingdom)",
  "hi-IN": "Hindi (India)",
  "es-ES": "Spanish",
  "fr-FR": "French",
} as const
export const zones = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Asia/Kolkata",
  "Asia/Dubai",
  "Australia/Sydney",
  "Europe/London",
  "Europe/Paris",
  "UTC",
] as const
export const revision = z.number().int().min(0).max(2147483646)
export const changeInfo = { revision, request: z.string().uuid() }
export const pictureChoice = z.strictObject({
  ...changeInfo,
  acknowledge_public: z.literal(true),
  preset: z.string().regex(/^p(?:[1-9]|1[0-2])$/),
})
export const pictureRemoval = z.strictObject(changeInfo)
export const pictureQuery = z.strictObject({ image: z.uuidv4() })
const controls = /[\p{Cc}\p{Zl}\p{Zp}]/u
const shortText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !controls.test(v), "Use one line of text.")
const name = shortText(120).refine((v) => v.length > 0, "Enter a name.")
const url = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    if (!/^https:\/\/[^@/\s?#]+(?:[/?#][^\s]*)?$/i.test(value) || controls.test(value) || value.includes("\\"))
      return false
    try {
      const link = new URL(value)
      return link.protocol === "https:" && Boolean(link.hostname) && !link.username && !link.password
    } catch {
      return false
    }
  }, "Use an HTTPS address without sign-in details.")
export const profileFields = z.strictObject({
  name,
  phone: z
    .string()
    .trim()
    .max(32)
    .nullable()
    .transform((v) => v || null)
    .refine(
      (value) => value === null || (/^\+?[0-9() .-]+$/.test(value) && value.replace(/\D/g, "").length >= 3),
      "Use a phone number with at least three digits.",
    ),
  bio: z
    .string()
    .max(500)
    .refine((value) => !value.includes("\0"), "Remove unsupported characters."),
  pronouns: shortText(50),
  links: z
    .array(z.strictObject({ label: shortText(80).refine((v) => !!v, "Enter a label for this link."), url }))
    .max(10),
  ...changeInfo,
})
export const preferenceFields = z.strictObject({
  display_name: name,
  sortable_name: shortText(120),
  language: z.enum(["en-US", "en-GB", "hi-IN", "es-ES", "fr-FR"]),
  timezone: z.enum(zones),
  ...changeInfo,
})
export type PersonalProfile = Omit<z.infer<typeof profileFields>, "request"> & {
  id: string
  role: string
  email: string
  picture_revision: number
  profile_image_url: string | null
  previous_picture: boolean
}
export type Preferences = Omit<z.infer<typeof preferenceFields>, "request"> & {
  email: string
  full_name: string
  logins: { provider: string; identifier: string }[]
}
// Picture updates commit independently of a biography edit. A slow
// confirmation can contain an earlier picture, even one since removed.
export function savedProfile(current: PersonalProfile, confirmed: PersonalProfile) {
  if (current.id !== confirmed.id || current.picture_revision <= confirmed.picture_revision) return confirmed
  const { profile_image_url, picture_revision, previous_picture } = current
  return { ...confirmed, profile_image_url, picture_revision, previous_picture }
}
export function profileValues(p: PersonalProfile) {
  const { revision, name, phone, pronouns, bio, links } = p
  return { revision, name, phone, pronouns, bio, links }
}
export function preferenceValues(p: Preferences) {
  const { revision, display_name, sortable_name, language, timezone } = p
  return { revision, display_name, sortable_name, language, timezone }
}
