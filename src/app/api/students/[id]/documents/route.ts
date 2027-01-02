import { createHash } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { authorizeStudentDocument, studentDocumentBucket, studentDocumentFields } from "@/lib/student-document-access"
import { STUDENT_DOCUMENT_CATEGORIES } from "@/modules/students/types/document.types"

const maxBytes = 20 * 1024 * 1024
const allowedMimeTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/heic", "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"])
const rejectedWrite = new Set(["22023", "23502", "23503", "23505", "23514", "42501"])

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const auth = await authorizeStudentDocument(id, "read")
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const { data, error } = await auth.admin.from("student_documents").select(studentDocumentFields)
      .eq("student_id", id).eq("institution_id", auth.student.institution_id).order("created_at", { ascending: false })
    if (error) throw error
    return NextResponse.json({ documents: data ?? [] }, { headers: { "Cache-Control": "private, no-store" } })
  } catch (error) {
    console.error("Student documents fetch error:", error)
    return NextResponse.json({ error: "Internal server error" }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const auth = await authorizeStudentDocument(id, "manage")
    if ("error" in auth) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const form = await request.formData()
    const file = form.get("file")
    const category = String(form.get("category") ?? "")
    const title = String(form.get("title") ?? "").trim()
    const applicationId = String(form.get("application_id") ?? "").trim() || null
    const applicationDocumentId = String(form.get("application_document_id") ?? "").trim() || null
    if (!(file instanceof File) || !file.size) return NextResponse.json({ error: "A file is required" }, { status: 400 })
    if (file.size > maxBytes) return NextResponse.json({ error: "File exceeds the 20 MB limit" }, { status: 413 })
    if (!allowedMimeTypes.has(file.type)) return NextResponse.json({ error: "Only PDF, image, and Word document files are accepted" }, { status: 415 })
    if (!STUDENT_DOCUMENT_CATEGORIES.includes(category as (typeof STUDENT_DOCUMENT_CATEGORIES)[number])) return NextResponse.json({ error: "Invalid document category" }, { status: 400 })
    if (!title || title.length > 160) return NextResponse.json({ error: "A title between 1 and 160 characters is required" }, { status: 400 })
    if (applicationId) {
      const { data: application } = await auth.admin.from("admissions_applications").select("id").eq("id", applicationId).eq("institution_id", auth.student.institution_id).eq("student_id", id).maybeSingle()
      if (!application) return NextResponse.json({ error: "Invalid application relation" }, { status: 400 })
    }
    if (applicationDocumentId) {
      const { data: source } = await auth.admin.from("admission_documents").select("id,application_id,student_id").eq("id", applicationDocumentId).maybeSingle()
      if (!source || source.student_id !== id || (applicationId && source.application_id !== applicationId)) return NextResponse.json({ error: "Invalid application document relation" }, { status: 400 })
      if (!applicationId) {
        const { data: sourceApplication } = await auth.admin.from("admissions_applications").select("id").eq("id", source.application_id).eq("institution_id", auth.student.institution_id).eq("student_id", id).maybeSingle()
        if (!sourceApplication) return NextResponse.json({ error: "Invalid application relation" }, { status: 400 })
      }
    }

    const documentId = crypto.randomUUID()
    const originalFilename = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-180) || "document"
    const path = `${auth.student.institution_id}/${id}/${category.toLowerCase()}/${documentId}-${originalFilename}`
    const bytes = Buffer.from(await file.arrayBuffer())
    const checksum = createHash("sha256").update(bytes).digest("hex")
    const storage = auth.admin.storage.from(studentDocumentBucket)
    const upload = await storage.upload(path, bytes, { contentType: file.type, upsert: false })
    if (upload.error) throw upload.error

    const write = () => auth.admin.rpc("record_student_document_upload", {
      p_id: documentId,
      p_student: id,
      p_institution: auth.student.institution_id,
      p_actor: auth.actor.id,
      p_application: applicationId,
      p_application_document: applicationDocumentId,
      p_category: category,
      p_title: title,
      p_path: path,
      p_filename: file.name,
      p_mime: file.type,
      p_size: file.size,
      p_checksum: checksum,
    }).select(studentDocumentFields).single()
    const first = await write()
    if (!first.error && first.data) return NextResponse.json({ document: first.data }, { status: 201 })

    const confirmedRejection = rejectedWrite.has(first.error?.code ?? "")
    if (!confirmedRejection) {
      // A lost response can follow a committed write. Retry the same document ID and object.
      const retry = await write()
      if (!retry.error && retry.data) return NextResponse.json({ document: retry.data }, { status: 201 })
    }
    const confirmed = await auth.admin.from("student_documents").select(studentDocumentFields)
      .eq("id", documentId).eq("student_id", id).eq("institution_id", auth.student.institution_id)
      .eq("storage_bucket", studentDocumentBucket).eq("storage_path", path).eq("checksum_sha256", checksum).maybeSingle()
    if (!confirmed.error && confirmed.data) return NextResponse.json({ document: confirmed.data }, { status: 201 })
    if (!confirmed.error && confirmedRejection) {
      const removed = await storage.remove([path])
      if (removed.error) console.error("Unable to discard rejected student document:", removed.error)
      if (first.error?.code === "42501") return NextResponse.json({ error: "Forbidden" }, { status: 403 })
      throw first.error
    }

    console.error("Student document write could not be confirmed:", { documentId, code: first.error?.code })
    return NextResponse.json({ error: "Unable to confirm the upload. Refresh the documents before trying again." }, { status: 503 })
  } catch (error) {
    console.error("Student document upload error:", error)
    return NextResponse.json({ error: "Document upload failed" }, { status: 400 })
  }
}
