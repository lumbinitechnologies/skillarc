import { z } from "zod"

export const reportingZones = [
  "Asia/Kolkata",
  "Australia/Sydney",
  "UTC",
  "Europe/London",
  "America/New_York",
] as const
export const reportRoles = [
  "SUPER_ADMIN",
  "ORG_ADMIN",
  "INSTITUTION_ADMIN",
  "HOD",
  "PROGRAM_HEAD",
  "FACULTY",
  "STUDENT",
  "PARENT",
] as const
export const eventTypes = [
  "ADMINISTRATOR",
  "ORGANIZATION",
  "INSTITUTION",
  "REPORT_SETTINGS",
  "ADMISSION_APPLICATION",
  "STUDENT",
  "USER",
  "IMPERSONATION",
] as const
export const recordedStates = ["recorded", "success", "failed", "warning"] as const
export const reportPreferences = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((v) => !/\p{Cc}/u.test(v)),
  support: z.union([z.literal(""), z.email().max(254)]),
  zone: z.enum(reportingZones),
  revision: z.number().int().positive().max(2147483647),
})
export const reportSubmission = reportPreferences.extend({ request: z.string().uuid() })
const period = {
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  days: z.enum(["7", "30", "90"]).optional(),
  organization: z.string().uuid().optional(),
  campus: z.string().uuid().optional(),
}
export const reportQuery = z
  .discriminatedUnion("view", [
    z.strictObject({ view: z.literal("settings") }),
    z.strictObject({ view: z.literal("analytics"), ...period }),
    z.strictObject({
      view: z.literal("audit"),
      ...period,
      search: z.string().trim().max(100).optional(),
      role: z.enum(reportRoles).optional(),
      entity: z.enum(eventTypes).optional(),
      status: z.enum(recordedStates).optional(),
      page: z
        .string()
        .regex(/^[1-9]\d{0,5}$/)
        .optional(),
    }),
  ])
  .refine(
    (p) =>
      p.view === "settings" ||
      ((!p.campus || !!p.organization) &&
        ((!p.from && !p.to) ||
          (!!p.from &&
            !!p.to &&
            !p.days &&
            p.to >= p.from &&
            Date.parse(p.to) - Date.parse(p.from) < 366 * 86400000))),
  )
export type Preferences = z.infer<typeof reportPreferences>
export type ReportQuery = z.infer<typeof reportQuery>
export type View = ReportQuery["view"]
export type Measure = "users" | "organizations" | "campuses"
export type Totals = Record<Measure, number>
export type Activity = {
  id: string
  at: string
  action: string
  entity: string
  target: string | null
  organization: string | null
  campus: string | null
  actor: string | null
  actorName: string | null
  role: string | null
  status: string
}
export type Report = {
  settings: Preferences
  period: { from: string; to: string }
  organizations: { id: string; name: string }[]
  campuses: { id: string; name: string | null; organization: string }[]
  analytics?: {
    current: Totals & { activeAdmins: number; faculty: number; students: number }
    added: Totals
    undated: Totals
    days: (Totals & { day: string })[]
    organizations: {
      id: string
      name: string
      campuses: number
      users: number
      faculty: number
      students: number
    }[]
    recent: Activity[]
  }
  audit?: { total: number; rows: Activity[] }
}
export const readable = (code: string) =>
  code.slice(0, 1).toUpperCase() + code.slice(1).toLowerCase().replaceAll("_", " ")
