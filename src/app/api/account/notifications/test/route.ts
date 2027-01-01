import { NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { dispatchNotification, NotificationCategory } from "@/lib/notification-service"

export const dynamic = "force-dynamic"

export async function POST() {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  try {
    // A self-test is always addressed to the signed-in account and uses fixed content.
    const category: NotificationCategory = "announcements"
    const title = "SkillArc Notification Test"
    const message = "This is a test of your notification settings."
    const link = "/dashboard"

    const result = await dispatchNotification({
      userId: user.id,
      category,
      title,
      message,
      link,
    })

    if (result.emailError === "Notification preferences unavailable") {
      return NextResponse.json({ error: "Could not load notification preferences. Please retry." }, { status: 503 })
    }

    return NextResponse.json({
      success: true,
      userEmail: user.email,
      pushEnabled: result.pushEnabled,
      pushSaved: result.pushSaved,
      emailEnabled: result.emailEnabled,
      emailSent: result.emailSent,
      emailError: result.emailError ? "Email delivery is unavailable." : undefined,
      message: `Test notification dispatched for ${user.email}`,
    })
  } catch (err: unknown) {
    console.error("Test notification failed:", err)
    return NextResponse.json({ error: "Failed to dispatch test notification" }, { status: 500 })
  }
}
