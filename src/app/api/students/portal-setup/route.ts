import { NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { markStudentPortalActive } from "@/lib/portal-access"

// A verified session and the current, single-use invitation proof are both required.
export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const body = await request.json().catch(() => null) as { code?: unknown } | null
  if (typeof body?.code !== "string") return NextResponse.json({ error: "Invalid setup link" }, { status: 400 })
  try {
    const access = await markStudentPortalActive(user.id, body.code)
    if (access?.status !== "ACTIVE") return NextResponse.json({ error: "Invalid setup link" }, { status: 400 })
    return NextResponse.json({ success: true })
  } catch {
    return NextResponse.json({ error: "Invalid or expired setup link" }, { status: 400 })
  }
}
