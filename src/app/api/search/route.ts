import { NextRequest, NextResponse } from "next/server"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"

const headers = { "Cache-Control": "private, no-store" }

export async function GET(req: NextRequest) {
  const respond = (results: unknown[], status = 200) => NextResponse.json({ results }, { status, headers })
  const context = await getCurrentUserContext()
  if (!context) return respond([], 401)
  if (!context.is_active || context.isImpersonating) return respond([], 403)

  const params = req.nextUrl.searchParams
  const values = params.getAll("q")
  const q = values[0]?.trim() ?? ""
  if ([...params.keys()].some(key => key !== "q") || values.length > 1 || q.length > 100 || /[\x00-\x1f\x7f]/.test(values[0] ?? "")) {
    return respond([], 400)
  }
  if (q.length < 2) return respond([])
  const supabase = await createSupabaseServerClient()
  const { data, error } = await supabase.rpc("search_website", { p_query: q })
  if (error || !Array.isArray(data)) return respond([], 500)
  return respond(data)
}
