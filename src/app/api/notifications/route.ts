import { NextResponse } from "next/server"
import { notificationDestination } from "@/lib/notification-destination"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { createSupabaseServerClient } from "@/lib/supabase-server"
export const dynamic = "force-dynamic"

export async function GET() {
  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const admin = createSupabaseAdminClient()
  const [items, count] = await Promise.all([
    admin.from("notifications").select("id,title,message,is_read,link,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(30),
    admin.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", user.id).eq("is_read", false),
  ])
  if (items.error || count.error || count.count === null) return NextResponse.json({ error: "Unable to load notifications. Please retry." }, { status: 503 })
  const notifications = (items.data ?? []).map(item => ({ ...item, link: notificationDestination(item.link) }))
  return NextResponse.json({ notifications, unreadCount: count.count })
}

export async function PATCH(request: Request) {
  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  const body = await request.json().catch(() => null)
  if (!body || (body.all !== true && (typeof body.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.id))) || (body.all === true && body.id !== undefined))
    return NextResponse.json({ error: "Choose one notification or mark all." }, { status: 400 })
  let query = createSupabaseAdminClient().from("notifications").update({ is_read: true }).eq("user_id", user.id)
  if (body.all !== true) query = query.eq("id", body.id)
  const { data, error } = await query.select("id")
  if (error) return NextResponse.json({ error: "Unable to mark notifications read. Please retry." }, { status: 503 })
  if (body.all !== true && !data?.length) return NextResponse.json({ error: "Notification is no longer available. Refresh and retry." }, { status: 404 })
  return NextResponse.json({ success: true })
}
