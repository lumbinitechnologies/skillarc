import { actorHasFeature } from "@/lib/institution-feature"
import { NextRequest, NextResponse } from "next/server"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { readApplicationFile } from "@/modules/admissions/application-files"

type Context = { params: Promise<{ id: string, documentId: string }> }

// Resolve every request against the current reviewer and application. No
// public storage URL, bearer token or third-party preview service is needed.
export async function GET(request: NextRequest, { params }: Context) {
  const actor = await getCurrentUserContext()
  if (!actor || !(await actorHasFeature(actor, "admissions_workflow")) || !actor.institution_id ||
      !["INSTITUTION_ADMIN", "ORG_ADMIN", "SUPER_ADMIN"].includes(actor.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }
  const absent = () => NextResponse.json({ error: "Document unavailable" }, { status: 404 })
  const { id, documentId } = await params
  const { data: document } = await createSupabaseAdminClient().from("admission_documents")
    .select("file_url, admissions_applications!inner(institution_id)")
    .eq("application_id", id).eq("id", documentId)
    .eq("admissions_applications.institution_id", actor.institution_id).maybeSingle()
  if (!document?.file_url) return absent()
  const file = await readApplicationFile(actor.institution_id, id, document.file_url)
  if (!file) return absent()
  const inline = !request.nextUrl.searchParams.has("download") &&
    (file.type.startsWith("image/") || file.type === "application/pdf")
  return new NextResponse(new Uint8Array(file.bytes), { headers: {
    "Cache-Control": "private, no-store",
    "Content-Type": file.type,
    "Content-Disposition": inline ? "inline" : "attachment",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
  } })
}
