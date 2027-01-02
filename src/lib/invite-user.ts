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

// Admissions and resends must resolve an existing public profile by UUID.
// A missing profile is never provisioned from this path.
export async function prepareInvitation(params: Invitation) {
  const { role, institutionId, organizationId } = params
  const db = createSupabaseAdminClient()
  const email = params.email.trim().toLowerCase()
  const { data: institution } = await db.from("institutions").select("id,name")
    .eq("id", institutionId).eq("organization_id", organizationId).maybeSingle()
  if (!institution) throw new InvitationConflict()
  const existing = await findInvitationProfile(params)
  if (!existing || !params.resend) throw new InvitationConflict()
  if (params.restoreStudentId && existing?.id !== params.restoreStudentId) throw new InvitationConflict()

  const origin = params.origin ?? await getRequestAppOrigin()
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
  const redirect = new URL("/auth/callback", origin)
  if (params.restoreStudentId && params.portalSetupCode) {
    redirect.searchParams.set("portal_setup", params.portalSetupCode)
  }
  const redirectTo = redirect.toString()
  const { data, error } = await db.auth.admin.generateLink({
    type: "recovery", email, options: { redirectTo },
  })
  if (error || !data.user?.id || !data.properties?.action_link) throw new InvitationConflict()
  const userId = data.user.id
  if (userId !== existing.id) throw new InvitationConflict()
  return delivery(userId, email, role, institution.name, data.properties.action_link)
}

function delivery(userId: string, email: string, role: string, institutionName: string, actionLink: string) {
  return {
    userId,
    async deliver() {
      const result = await sendInviteEmail({ to: email, role, institutionName, actionLink })
      if (!result.success) throw new Error("Account saved. Email delivery failed. Use Resend invite to try again.")
    },
  }
}

type Campus = { actorId: string; organizationId: string; institutionId: string; origin: string }
type Contact = { name: string; email: string; phone: string | null }
type NewMember = Contact & {
  role: string
  source: "import" | "create" | "invite" | "guardian"
  placement?: Record<string, unknown> | null
  faculty?: { department: string | null; employee: string; builder: boolean } | null
  guardian?: Contact & { existing_id: string | null; relationship: string } | null
  child?: string | null
  relationship?: string | null
  existing_id?: string | null
}

// A request can stop after either Auth call. Repeating it resolves only the
// untouched Auth subjects marked by the original, exact campus reservation.
export async function provisionCampusMember(ctx: Campus, details: NewMember) {
  const db = createSupabaseAdminClient()
  const args = {
    p_actor: ctx.actorId, p_organization: ctx.organizationId,
    p_institution: ctx.institutionId, p_details: details,
  }
  async function apply(complete?: { id: string; guardian_id: string | null }) {
    const { data, error } = await db.rpc("provision_campus_identity", {
      ...args, ...(complete && { p_complete: complete }),
    })
    if (error?.code === "23505" || error?.code === "42501" || error?.code === "23503") throw new InvitationConflict()
    if (error || !data) throw new Error("Unable to complete this invitation. Retry with the same details.")
    return data
  }
  const reserved = await apply()
  if (details.existing_id) {
    if (reserved.id !== details.existing_id) throw new InvitationConflict()
    return { id: details.existing_id, linked: Boolean(reserved.linked), deliveries: [] }
  }

  async function prepare(email: string, role: string, binding: string, prior: string | null) {
    if (!binding) throw new InvitationConflict()
    const redirectTo = new URL("/auth/callback", ctx.origin).toString()
    const { data, error } = await db.auth.admin.generateLink(prior
      ? { type: "recovery", email, options: { redirectTo } }
      : { type: "invite", email, options: { redirectTo, data: { campus_reservation: binding } } })
    if (error || !data?.user?.id || !data.properties?.action_link) {
      throw new Error("The invitation could not be confirmed. Retry with the same details.")
    }
    if (data.user.email?.toLowerCase() !== email || (prior && data.user.id !== prior)) throw new InvitationConflict()
    return delivery(data.user.id, email, role, reserved.campus, data.properties.action_link)
  }
  const target = await prepare(details.email, details.role, reserved.binding, reserved.id)
  const deliveries = [target]
  let guardianId = details.guardian?.existing_id ?? null
  if (details.guardian && !guardianId) {
    const guardian = await prepare(details.guardian.email, "PARENT", reserved.guardian_binding, reserved.guardian_id)
    guardianId = guardian.userId
    deliveries.push(guardian)
  }
  // Do not expose any delivery closure until all application writes commit.
  const result = await apply({ id: target.userId, guardian_id: guardianId })
  if (result.id !== target.userId) throw new InvitationConflict()
  return { id: target.userId, linked: Boolean(result.linked), deliveries }
}

export async function inviteUser(params: Invitation & Campus) {
  const email = params.email.trim().toLowerCase()
  const existing = await findInvitationProfile(params)
  const invitation = existing
    ? await prepareInvitation({ ...params, email })
    : (await provisionCampusMember(params, {
      source: "invite", role: params.role, email, name: email.split("@")[0], phone: null,
    })).deliveries[0]
  await invitation.deliver()
  return { success: true, message: "Invitation sent successfully", userId: invitation.userId }
}
