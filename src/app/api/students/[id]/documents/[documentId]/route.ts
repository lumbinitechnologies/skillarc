import { NextRequest, NextResponse } from "next/server"
import { normalizePrivateStoragePath } from "@/lib/private-storage"
import { authorizeStudentDocument, studentDocumentBucket, studentDocumentFields } from "@/lib/student-document-access"
import { STUDENT_DOCUMENT_STATUSES } from "@/modules/students/types/document.types"

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string; documentId: string }> }) {
  try {
    const { id, documentId } = await params
    const auth = await authorizeStudentDocument(id, "read")
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const { admin, student } = auth
    const { data: document, error } = await admin.from("student_documents").select("storage_path")
      .eq("id", documentId).eq("student_id", id).eq("institution_id", student.institution_id)
      .eq("storage_bucket", studentDocumentBucket).maybeSingle()
    if (error) throw error
    const path = document && normalizePrivateStoragePath(document.storage_path)
    if (!path || !path.startsWith(`${student.institution_id}/${id}/`)) {
      return NextResponse.json({ error: "Document not found" }, { status: 404 })
    }
    const expiresIn = 60 * 10
    const { data: signed, error: signedError } = await admin.storage.from(studentDocumentBucket).createSignedUrl(path, expiresIn)
    if (signedError) throw signedError
    return NextResponse.json({ url: signed.signedUrl, expires_in: expiresIn }, { headers: { "Cache-Control": "private, no-store" } })
  } catch (error) {
    console.error("Student document download error:", error)
    return NextResponse.json({ error: "Unable to create download link" }, { status: 400 })
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string; documentId: string }> }) {
  try {
    const { id, documentId } = await params
    const auth = await authorizeStudentDocument(id, "manage")
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const { actor, admin, student } = auth
    const body = await request.json()
    if (!STUDENT_DOCUMENT_STATUSES.includes(body?.status)) return NextResponse.json({ error: "Invalid review status" }, { status: 400 })
    const update = { status: body.status, review_feedback: body.review_feedback ? String(body.review_feedback).slice(0, 2000) : null, reviewed_by: actor.id, reviewed_at: new Date().toISOString(), archived_at: body.status === "ARCHIVED" ? new Date().toISOString() : null, updated_at: new Date().toISOString() }
    const isDecision = body.status === "APPROVED" || body.status === "REJECTED"
    // Keep both predicates in the update so a competing replacement or decision is rechecked after the row lock.
    const current = admin.from("student_documents").update(update).eq("id", documentId)
      .eq("student_id", id).eq("institution_id", student.institution_id)
      .is("superseded_by", null).is("superseded_at", null)
    const { data, error } = await (isDecision ? current.eq("status", "PENDING") : current)
      .select(studentDocumentFields).maybeSingle()
    if (error) throw error
    if (!data) {
      const { data: existing, error: lookupError } = await admin.from("student_documents").select("superseded_by, superseded_at")
        .eq("id", documentId).eq("student_id", id).eq("institution_id", student.institution_id).maybeSingle()
      if (lookupError) throw lookupError
      if (!existing) return NextResponse.json({ error: "Document not found" }, { status: 404 })
      return NextResponse.json({
        error: existing.superseded_by || existing.superseded_at
          ? "This document has been replaced. Refresh to review the current version."
          : "Only pending documents can be approved or rejected. Refresh to see the current status.",
      }, { status: 409 })
    }
    await admin.from("audit_logs").insert({ user_id: actor.id, action: "STUDENT_DOCUMENT_REVIEWED", entity_type: "STUDENT", entity_id: id, metadata: { document_id: documentId, status: body.status, review_feedback: update.review_feedback } })
    return NextResponse.json({ document: data })
  } catch (error) {
    console.error("Student document review error:", error)
    return NextResponse.json({ error: "Document review failed" }, { status: 400 })
  }
}
