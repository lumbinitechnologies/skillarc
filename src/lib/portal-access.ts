import { createHash, randomBytes } from "node:crypto"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { prepareInvitation } from "@/lib/invite-user"

export const PORTAL_ACCESS_STATUSES = ["NOT_INVITED", "INVITED", "ACTIVE", "DEACTIVATED"] as const
export type PortalAccessStatus = typeof PORTAL_ACCESS_STATUSES[number]
export type PortalAccess = {
  id: string
  student_id: string
  institution_id: string
  auth_user_id: string
  status: PortalAccessStatus
  lifecycle_version: string
  setup_required: boolean
  invited_at: string | null
  activated_at: string | null
  deactivated_at: string | null
  last_invited_at: string | null
  invited_by: string | null
  activated_by: string | null
  deactivated_by: string | null
  created_at: string
  updated_at: string
}

const adminRoles = new Set(["SUPER_ADMIN", "ORG_ADMIN", "INSTITUTION_ADMIN"])
export function canTransitionPortalAccess(from: PortalAccessStatus, to: PortalAccessStatus) {
  return (from === "NOT_INVITED" && to === "INVITED") || (from === "INVITED" && to === "INVITED") ||
    (from === "INVITED" && to === "ACTIVE") || (from === "INVITED" && to === "DEACTIVATED") ||
    (from === "ACTIVE" && to === "DEACTIVATED") || (from === "DEACTIVATED" && to === "INVITED")
}
function requireAdmin(actor: { id: string; role: string; institution_id: string | null }) {
  if (!adminRoles.has(actor.role) || !actor.institution_id) throw new Error("Portal access action is not authorized")
}

async function changePortal(studentId: string, institutionId: string, actorId: string, action: string, expectedVersion: string | null = null, setupHash: string | null = null) {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin.rpc("change_student_portal", {
    p_student: studentId, p_institution: institutionId, p_actor: actorId,
    p_action: action, p_expected_version: expectedVersion, p_setup_hash: setupHash,
  })
  if (error) throw new Error(`Portal access action failed: ${error.message}`)
  return data as PortalAccess | null
}

export async function getStudentPortalAccess(studentId: string, institutionId: string) {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin.from("student_portal_access").select("*").eq("student_id", studentId).eq("institution_id", institutionId).maybeSingle()
  if (error) throw new Error(`Portal status lookup failed: ${error.message}`)
  return data as PortalAccess | null
}

export async function inviteStudentPortalAccess(params: {
  studentId: string
  actor: { id: string; role: string; institution_id: string | null; organization_id: string | null }
  origin: string
}) {
  requireAdmin(params.actor)
  const institutionId = params.actor.institution_id!
  const admin = createSupabaseAdminClient()
  const { data: student, error: studentError } = await admin.from("students").select("id,institution_id").eq("id", params.studentId).eq("institution_id", institutionId).maybeSingle()
  if (studentError) throw new Error(`Student lookup failed: ${studentError.message}`)
  if (!student) throw new Error("Student not found in actor institution")
  const { data: user, error: userError } = await admin.from("users").select("id,email,role").eq("id", params.studentId).eq("institution_id", institutionId).eq("role", "STUDENT").maybeSingle()
  if (userError) throw new Error(`Student profile lookup failed: ${userError.message}`)
  if (!user?.email) throw new Error("Student auth profile is missing")
  const current = await getStudentPortalAccess(params.studentId, institutionId)
  if (current && !canTransitionPortalAccess(current.status, "INVITED")) throw new Error("Portal access is already active")
  const setupCode = randomBytes(32).toString("base64url")
  const setupHash = createHash("sha256").update(setupCode).digest("hex")
  const invitation = await prepareInvitation({ email: user.email, role: "STUDENT", institutionId, organizationId: params.actor.organization_id ?? "", origin: params.origin, resend: true, restoreStudentId: user.id, portalSetupCode: setupCode })
  const access = await changePortal(params.studentId, institutionId, params.actor.id, "invite", current?.lifecycle_version ?? null, setupHash)
  if (!access) throw new Error("Portal invitation could not be saved")
  // A failed delivery leaves an INVITED record which can be safely resent.
  await invitation.deliver()
  return access
}

// Only call after Auth has successfully exchanged or verified a setup link.
export async function markStudentPortalActive(authUserId: string, setupCode: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(setupCode)) throw new Error("Invalid portal setup link")
  const admin = createSupabaseAdminClient()
  const { data: profile, error } = await admin.from("users").select("institution_id,role").eq("id", authUserId).maybeSingle()
  if (error) throw new Error(`Portal profile lookup failed: ${error.message}`)
  if (!profile || profile.role !== "STUDENT" || !profile.institution_id) return null
  return changePortal(authUserId, profile.institution_id, authUserId, "activate", null, createHash("sha256").update(setupCode).digest("hex"))
}

export async function setStudentPortalDeactivated(studentId: string, actor: { id: string; role: string; institution_id: string | null }) {
  requireAdmin(actor)
  const access = await changePortal(studentId, actor.institution_id!, actor.id, "deactivate")
  if (!access) throw new Error("Portal deactivation failed")
  return access
}

export async function assertActiveStudentPortalAccess(studentId: string, institutionId: string | null) {
  if (!institutionId) return false
  const access = await changePortal(studentId, institutionId, studentId, "bootstrap")
  return access?.status === "ACTIVE"
}
