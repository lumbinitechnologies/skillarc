import { NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
export const dynamic = "force-dynamic"

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  let local = false
  try { local = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_APP_URL].every((url) => ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url || "").hostname)) } catch { /* fail closed */ }
  if (process.env.SKILLARC_NOTIFICATION_SIMULATION !== "1" || !local)
    return NextResponse.json({ error: "Notification simulation is unavailable." }, { status: 503 })
  const text = await request.text()
  if (text.trim() && text.trim() !== "{}") return NextResponse.json({ error: "Custom test content is not supported." }, { status: 400 })
  const admin = createSupabaseAdminClient()
  const { data: pref, error: prefError } = await admin.from("notification_preferences").select("email_enabled,push_enabled").eq("user_id", user.id).eq("category", "announcements").maybeSingle()
  if (prefError) return NextResponse.json({ error: "Could not load notification preferences. Please retry." }, { status: 503 })
  const { data: reserved, error: reserveError } = await admin.rpc("reserve_notification_test", { p_user: user.id })
  if (reserveError) return NextResponse.json({ error: "Simulation unavailable. Please retry." }, { status: 503 })
  if (!reserved) return NextResponse.json({ error: "Please wait one minute before retrying the simulation." }, { status: 429 })
  const pushEnabled = pref?.push_enabled ?? true
  const emailEnabled = pref?.email_enabled ?? true
  let pushSaved = false
  if (pushEnabled) {
    const { error } = await admin.from("notifications").insert({ user_id: user.id, title: "SkillArc Notification Test", message: "This is a simulated test of your notification settings.", link: "/dashboard", is_read: false })
    if (error) return NextResponse.json({ error: "Could not save the simulated notification. Please retry after one minute." }, { status: 503 })
    pushSaved = true
  }
  return NextResponse.json({ success: true, simulated: true, pushEnabled, pushSaved, emailEnabled })
}
