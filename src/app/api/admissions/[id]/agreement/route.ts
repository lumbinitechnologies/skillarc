import { randomUUID } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { hasHeader } from "@/lib/file-header"
import { actorHasFeature } from "@/lib/institution-feature"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext } from "@/lib/user-context"
import { applicationBucket, readApplicationFile } from "@/modules/admissions/application-files"

type Context = { params: Promise<{ id: string }> }
const metadata = z.union([
  z.strictObject({ rendered_html: z.string().trim().min(1).max(400000) }),
  z.strictObject({ storage_bucket: z.literal(applicationBucket), storage_path: z.string().min(1).max(600) }),
])
const inlineLimit = 4 * 1024 * 1024

export async function POST(request: NextRequest, { params }: Context) {
  const actor = await getCurrentUserContext()
  if (!actor || !actor.institution_id || !(await actorHasFeature(actor, "admissions_workflow")) ||
    !["SUPER_ADMIN", "ORG_ADMIN", "INSTITUTION_ADMIN"].includes(actor.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }
  const { id } = await params
  if (!z.guid().safeParse(id).success) return NextResponse.json({ error: "Application unavailable" }, { status: 404 })
  const admin = createSupabaseAdminClient()
  const { data: application, error: readError } = await admin.from("admissions_applications")
    .select("id,institution_id,student_id").eq("id", id).eq("institution_id", actor.institution_id).maybeSingle()
  if (readError) return NextResponse.json({ error: "Could not load the application" }, { status: 503 })
  if (!application) return NextResponse.json({ error: "Application unavailable" }, { status: 404 })

  let html: string | null = null
  let pdf: Buffer | null = null
  if (request.headers.get("content-type")?.startsWith("multipart/form-data;")) {
    if (Number(request.headers.get("content-length")) > inlineLimit + 8192) {
      return NextResponse.json({ error: "Choose a PDF up to 4 MiB or an existing application document." }, { status: 413 })
    }
    const form = await request.formData().catch(() => null)
    const file = form?.get("file")
    if (!(file instanceof File) || file.type !== "application/pdf" || !file.size ||
      file.size > inlineLimit || Array.from(form?.keys() ?? []).length !== 1) {
      return NextResponse.json({ error: "Choose one valid agreement PDF up to 4 MiB." }, { status: 400 })
    }
    pdf = Buffer.from(await file.arrayBuffer())
  } else {
    const input = metadata.safeParse(await request.json().catch(() => null))
    if (!input.success) return NextResponse.json({ error: "Choose agreement HTML or a private application PDF." }, { status: 400 })
    if ("rendered_html" in input.data) {
      html = input.data.rendered_html
    } else {
      const path = input.data.storage_path
      const { data: file } = await admin.from("admission_documents").select("id")
        .eq("application_id", id).eq("file_url", path).limit(1).maybeSingle()
      if (file) pdf = (await readApplicationFile(application.institution_id, id, path))?.bytes ?? null
      if (!pdf && application.student_id) {
        const { data: document } = await admin.from("student_documents").select("id")
          .eq("application_id", id).eq("institution_id", application.institution_id)
          .eq("student_id", application.student_id).eq("storage_bucket", applicationBucket)
          .eq("storage_path", path).eq("mime_type", "application/pdf").limit(1).maybeSingle()
        if (document) {
          const { data } = await admin.storage.from(applicationBucket).download(path)
          if (data && data.size <= 20 * 1024 * 1024) pdf = Buffer.from(await data.arrayBuffer())
        }
      }
    }
  }

  let path: string | null = null
  const bucket = admin.storage.from(applicationBucket)
  if (html === null) {
    if (!pdf || !hasHeader("application/pdf", pdf)) {
      return NextResponse.json({ error: "Choose a valid private PDF for this application." }, { status: 400 })
    }
    const { data: privateBucket } = await admin.storage.getBucket(applicationBucket)
    if (!privateBucket || privateBucket.public) {
      return NextResponse.json({ error: "Private agreement storage is unavailable." }, { status: 503 })
    }
    path = `agreements/${application.id}/${randomUUID()}.pdf`
    const { error } = await bucket.upload(path, pdf, { contentType: "application/pdf", upsert: false })
    if (error) return NextResponse.json({ error: "Could not store the agreement." }, { status: 503 })
  }
  const { data, error } = await admin.rpc("admissions_save_agreement", {
    p_application_id: id, p_actor_id: actor.id, p_html: html, p_path: path,
  })
  if (error || !data) {
    // A rejected transaction cannot reference the new object. On an uncertain
    // response keep it private for reconciliation since the record may exist.
    const rejected = error?.code === "42501" || error?.code === "23514"
    if (path && rejected) await bucket.remove([path])
    return NextResponse.json({ error: rejected ? "This agreement cannot be attached." : "Could not confirm the agreement." },
      { status: rejected ? 409 : 503 })
  }
  return NextResponse.json({ agreement: data }, { status: 201, headers: { "Cache-Control": "private, no-store" } })
}
