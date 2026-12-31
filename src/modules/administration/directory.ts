import { z } from "zod"
import { ALL_ORG_FEATURES } from "@/lib/organization-features"
import { HIDDEN_FEATURES_BY_TYPE, type OrgType } from "@/lib/org-terminology"

export const featureLabels: Record<(typeof ALL_ORG_FEATURES)[number], string> = {
  direct_onboarding: "Direct Student Onboarding",
  admissions_workflow: "Formal Admissions Lifecycle",
  multi_week_timetable: "Multi-Week Timetable Planning",
  plagiarism: "Submission Comparison",
  billing: "Billing & Statements",
  placements: "Placements Portal",
  video_call: "Virtual Class & Meetings",
  ai_evaluation: "AI Evaluation & Feedback",
  report_cards: "Report Cards & Analytics",
  intake_cohorts: "Intake Cohorts & Registration",
  interventions: "Academic Interventions",
}

const uuid = z.string().uuid()
const name = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((value) => !/\p{Cc}/u.test(value))
const email = z.email().max(254)
const version = z.number().int().positive().max(2147483647)
const edit = { id: uuid.optional(), version: version.optional() }
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .max(253)
  .refine(
    (value) =>
      !value || /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value),
  )
const invite = { action: z.literal("invite"), request: uuid, name, email }

export const directoryChange = z.union([
  z
    .strictObject({
      action: z.literal("organization"),
      request: uuid,
      ...edit,
      name,
      org_type: z.enum(["school", "college"]),
      features: z.array(z.enum(ALL_ORG_FEATURES)),
    })
    .refine(
      (value) =>
        !!value.id === !!value.version &&
        new Set(value.features).size === value.features.length &&
        value.features.every((f) => !HIDDEN_FEATURES_BY_TYPE[value.org_type].includes(f)),
    ),
  z
    .strictObject({
      action: z.literal("campus"),
      request: uuid,
      ...edit,
      name,
      organization: uuid,
      domain: domain.optional(),
    })
    .refine((value) => !!value.id === !!value.version),
  z.strictObject({ ...invite, role: z.literal("ORG_ADMIN"), organization: uuid }),
  z.strictObject({ ...invite, role: z.literal("INSTITUTION_ADMIN"), campus: uuid }),
  z.strictObject({
    action: z.literal("revoke"),
    request: uuid,
    id: uuid,
    version,
    reason: z.string().trim().min(1).max(500),
  }),
  z.strictObject({ action: z.literal("resend"), request: uuid, id: uuid, version }),
])
export type DirectoryChange = z.infer<typeof directoryChange>
export type Organization = {
  id: string
  revision: number
  name: string
  org_type: OrgType
  created_at: string | null
  features: string[] | null
}
export type Campus = {
  id: string
  revision: number
  organization_id: string
  name: string | null
  domain: string | null
  academic_time_zone: string | null
  user_count: number
  created_at: string | null
}
export type Administrator = {
  id: string
  revision: number
  name: string | null
  email: string | null
  role: "ORG_ADMIN" | "INSTITUTION_ADMIN"
  organization_id: string | null
  institution_id: string | null
  is_active: boolean | null
  created_at: string | null
  delivery: "assigned" | "active" | "revoked" | "failed" | "sent" | "sending"
}
export type Directory = {
  role: "ORG_ADMIN" | "SUPER_ADMIN"
  organizations: Organization[]
  administrators: Administrator[]
  campuses: Campus[]
  totals: { faculty: number; students: number; active: number; users: number }
}
export type DirectoryView = "overview" | "organizations" | "institutions" | "administrators" | "campuses"
