import { NextResponse } from "next/server"
import { compareSubmission } from "@/lib/course-comparison"

// This endpoint is bound to an authorized submission revision. It accepts
// neither free text nor file locations and never relays a request off-site.
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  const result = await compareSubmission(body?.submissionId, body?.revision)
  return NextResponse.json(result, {
    status: result.status,
    headers: {"Cache-Control":"private, no-store"},
  })
}
