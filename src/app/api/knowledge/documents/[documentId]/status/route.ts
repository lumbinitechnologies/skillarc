import { NextResponse } from "next/server"

import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getKnowledgeDocumentStatus } from "@/lib/knowledge/service"
import { getCurrentUserContext } from "@/lib/user-context"
import { previewFailure, privateHeaders, rejectPreview } from "@/modules/administration/preview-access"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ documentId: string }> },
) {
  const actor = await getCurrentUserContext()
  if (!actor) return previewFailure()
  if (actor.isImpersonating) return rejectPreview()
  if (!actor.organization_id || !actor.institution_id) return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  const { documentId } = await params
  const result = await getKnowledgeDocumentStatus(
    createSupabaseAdminClient(),
    documentId,
    actor.organization_id,
    actor.institution_id,
    actor.id,
    ["INSTITUTION_ADMIN", "ORG_ADMIN", "SUPER_ADMIN"].includes(actor.role),
  )
  if (!result) return NextResponse.json({ error: "Not found" }, { status: 404, headers: privateHeaders })
  return NextResponse.json(result, { headers: privateHeaders })
}
