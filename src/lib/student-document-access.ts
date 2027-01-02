import { ROLES } from "@/constants/roles"
import { canReadStudentDocuments, getStudentAccessScope } from "@/lib/student-access"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"

export const studentDocumentBucket = "student-documents"

export const studentDocumentFields = "id, student_id, institution_id, application_id, application_document_id, category, title, original_filename, mime_type, size_bytes, checksum_sha256, version, status, review_feedback, reviewed_by, reviewed_at, uploaded_by, created_at, updated_at, archived_at, superseded_at, superseded_by"

const managerRoles = new Set<string>([ROLES.SUPER_ADMIN, ROLES.ORG_ADMIN, ROLES.INSTITUTION_ADMIN])
const forbidden = { error: "Forbidden", status: 403 as const }

export async function authorizeStudentDocument(studentId: string, operation: "read" | "manage") {
  const actor = await getCurrentUserContext()
  if (!actor) return { error: "Unauthorized", status: 401 as const }
  if (!actor.is_active || actor.isImpersonating) return forbidden
  if (!managerRoles.has(actor.role) &&
      (operation !== "read" || actor.role !== ROLES.STUDENT || actor.id !== studentId)) return forbidden

  const admin = createSupabaseAdminClient()
  const { data: student, error } = await admin.from("students")
    .select("id, institution_id").eq("id", studentId).maybeSingle()
  if (error) throw error
  if (!student) return { error: "Student not found", status: 404 as const }

  if (actor.role === ROLES.ORG_ADMIN) {
    if (!actor.organization_id) return forbidden
    const { data: campus, error } = await admin.from("institutions").select("id")
      .eq("id", student.institution_id).eq("organization_id", actor.organization_id).maybeSingle()
    if (error) throw error
    if (!campus) return forbidden
  }

  const scope = getStudentAccessScope(actor, studentId, student.institution_id)
  if (!scope || (operation === "manage" ? scope !== "ADMIN" : !canReadStudentDocuments(scope))) return forbidden
  return { actor, student, admin }
}
