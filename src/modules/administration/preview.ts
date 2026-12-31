import { z } from "zod"

export const previewCookie = "sa_role_preview"
export const previewPage = "/dashboard/preview"
export const previewEndpoint = "/api/super-admin/impersonate"
export const previewRoles = [
  "ORG_ADMIN",
  "INSTITUTION_ADMIN",
  "HOD",
  "PROGRAM_HEAD",
  "FACULTY",
  "STUDENT",
  "PARENT",
] as const
export const previewLabels = {
  ORG_ADMIN: "Organization Admin",
  INSTITUTION_ADMIN: "Institution Admin",
  HOD: "Head of Department",
  PROGRAM_HEAD: "Program Head",
  FACULTY: "Faculty",
  STUDENT: "Student",
  PARENT: "Parent",
}
export type PreviewRole = (typeof previewRoles)[number]
export function needsAccount(role: string) {
  return role !== "ORG_ADMIN" && role !== "INSTITUTION_ADMIN"
}
const scope = {
  role: z.enum(previewRoles),
  organization_id: z.string().uuid(),
  institution_id: z.string().uuid().nullish(),
}
function scoped(value: { role: string; institution_id?: string | null }) {
  return (value.role === "ORG_ADMIN") === !value.institution_id
}
export const lookupFilter = z
  .strictObject({ ...scope, search: z.string().trim().max(100).optional() })
  .refine(scoped)
export const selectedPreview = z
  .strictObject({ ...scope, user_id: z.string().uuid().nullish() })
  .refine(scoped)
  .refine((v) => !needsAccount(v.role) || !!v.user_id)
export type Preview = z.infer<typeof selectedPreview> & {
  department_id: string | null
  organization: string
  institution: string | null
  org_type: "school" | "college" | null
  is_timetable_builder: boolean
  name: string | null
  campuses: string[]
  expires_at: string
}

// Keep every action outside the role preview. Server-rendered pages can read
// elevated data even when the effective profile looks like a regular user.
export function previewAccess(path: string, method: string, nextAction: boolean) {
  if (nextAction) return "deny"
  if (
    method === "POST" &&
    (path === previewEndpoint || path === "/api/assistant/chat" || path === "/api/assistant/thread")
  )
    return "allowed"
  if (method !== "GET" && method !== "HEAD") return "deny"
  if ([previewPage, "/api/auth/profile", "/api/assistant/thread", "/api/assistant/threads"].includes(path))
    return "allowed"
  if (/^\/api\/assistant\/threads\/[a-f0-9-]{36}$/i.test(path)) return "allowed"
  return path.startsWith("/api/") ? "deny" : "redirect"
}
