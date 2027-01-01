import { headers } from "next/headers"
import { z } from "zod"
import { createSupabaseAdminClient } from "./supabase-admin"
import { sendInviteEmail } from "./auth-email"

export function resolveAppOrigin(headersValue?: { get(name: string): string | null } | null): string {
  const local = (host: string) => /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host)
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    (process.env.VERCEL_URL?.trim() ? "https://" + process.env.VERCEL_URL.trim() : "") ||
    process.env.NEXTAUTH_URL?.trim() || process.env.URL?.trim()
  if (configured) {
    const target = new URL(configured)
    if (target.protocol === "https:" || (target.protocol === "http:" && local(target.host))) return target.origin
    throw new Error("A secure application URL is required.")
  }
  const host = headersValue?.get("host")
  if (host && local(host)) return "http://" + host
  if (process.env.NODE_ENV === "production") throw new Error("Configure the application URL before sending invitations.")
  return "http://localhost:3000"
}

export async function getRequestAppOrigin() {
  const headerStore = await headers()
  return resolveAppOrigin(headerStore)
}

export async function readResponseError(response: Response, fallback = "Request failed") {
  try {
    const contentType = response.headers.get("content-type") || ""

    if (contentType.includes("application/json")) {
      const data = await response.json()

      if (typeof data === "string") return data
      if (data && typeof data === "object" && "error" in data) {
        const errorValue = (data as { error?: unknown }).error
        if (typeof errorValue === "string") return errorValue
      }
    }

    const text = await response.text()
    if (text?.trim()) return text
  } catch (error) {
    console.warn("[invite-user] failed to parse error response", error)
  }

  return fallback
}

type Invitation = {
  email: string
  role: string
  institutionId: string
  organizationId: string
  origin?: string
  name?: string
  resend?: boolean
  restoreStudentId?: string
  portalSetupCode?: string
}

export class InvitationConflict extends Error {
  constructor() {
    super("This address cannot be invited for that campus and role. Review the existing account.")
  }
}

// Exact, case-insensitive match. An account is never transferred by email.
// Escape wildcard characters even when they are valid parts of an address.
export async function findInvitationProfile(params: Invitation) {
  const email = params.email.trim().toLowerCase()
  if (!z.email().safeParse(email).success || email.length > 254) throw new Error("Enter a valid email address.")
  const db = createSupabaseAdminClient()
  const { data, error } = await db.from("users")
    .select("id,role,organization_id,institution_id,is_active")
    .ilike("email", email.replace(/[\\%_]/g, "\\$&")).limit(2)
  if (error) throw new Error("Unable to verify the account.")
  const existing = data[0]
  if (data.length > 1 || (existing && (
    existing.institution_id !== params.institutionId ||
    existing.organization_id !== params.organizationId ||
    existing.role !== params.role ||
    (!existing.is_active && !(params.role === "STUDENT" && params.restoreStudentId === existing.id))
  ))) throw new InvitationConflict()
  return existing ?? null
}

// Keep the setup link entirely inside the delivery closure. Imports can finish
// saving validated relationships before sending any invitation.
export async function prepareInvitation(params: Invitation) {
  const { role, institutionId, organizationId } = params
  const db = createSupabaseAdminClient()
  const email = params.email.trim().toLowerCase()
  const { data: institution } = await db.from("institutions").select("id,name")
    .eq("id", institutionId).eq("organization_id", organizationId).maybeSingle()
  if (!institution) throw new InvitationConflict()
  const existing = await findInvitationProfile(params)
  if (existing && !params.resend) throw new InvitationConflict()
  if (params.restoreStudentId && existing?.id !== params.restoreStudentId) throw new InvitationConflict()

  const origin = params.origin ?? await getRequestAppOrigin()
  if (existing) {
    const lookup = await db.auth.admin.getUserById(existing.id)
    if (lookup.error) {
      // Admissions allocates the public profile and enrolment before the
      // explicit portal invitation. Create Auth with that same UUID only.
      if (lookup.error.status !== 404 || params.restoreStudentId !== existing.id || role !== "STUDENT") {
        throw new InvitationConflict()
      }
      const provisioned = await db.auth.admin.createUser({ id: existing.id, email, email_confirm: false })
      if (provisioned.error || provisioned.data.user?.id !== existing.id) throw new InvitationConflict()
    } else if (lookup.data.user?.email?.toLowerCase() !== email) {
      throw new InvitationConflict()
    }
  }
  const redirect = new URL("/auth/callback", origin)
  if (params.restoreStudentId && params.portalSetupCode) {
    redirect.searchParams.set("portal_setup", params.portalSetupCode)
  }
  const redirectTo = redirect.toString()
  const { data, error } = await db.auth.admin.generateLink({
    type: existing ? "recovery" : "invite", email, options: { redirectTo },
  })
  if (error || !data.user?.id || !data.properties?.action_link) throw new InvitationConflict()
  const userId = data.user.id
  if (existing && userId !== existing.id) throw new InvitationConflict()
  const actionLink = data.properties.action_link

  if (!existing) {
    const { error: profileError } = await db.from("users").insert({
      id: userId, email, role, institution_id: institutionId, organization_id: organizationId,
      name: params.name?.trim() || email.split("@")[0], is_active: true,
    })
    if (profileError) throw new InvitationConflict()
    if (role === "STUDENT") {
      const { error: studentError } = await db.from("students")
        .insert({ id: userId, institution_id: institutionId })
      if (studentError) throw new Error("Student profile could not be completed. Review the account before retrying.")
    }
  }
  return {
    userId,
    async deliver() {
      const result = await sendInviteEmail({ to: email, role, institutionName: institution.name, actionLink })
      if (!result.success) throw new Error("Account saved. Email delivery failed. Use Resend invite to try again.")
    },
  }
}

export async function inviteUser(params: Invitation) {
  const invitation = await prepareInvitation(params)
  await invitation.deliver()
  return { success: true, message: "Invitation sent successfully", userId: invitation.userId }
}
