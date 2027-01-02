import { NextRequest, NextResponse } from "next/server"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"

export const dynamic = "force-dynamic"
const headers = { "Cache-Control": "private, no-store" }

type NotificationCategory = {
  key: string
  label: string
  description: string
  facultyOnly?: boolean
}

const NOTIFICATION_CATEGORIES: NotificationCategory[] = [
  {
    key: "due_date",
    label: "Due Date",
    description: "Assignment due date change",
  },
  {
    key: "grading_policy",
    label: "Grading Policies",
    description: "Course grading policy change",
  },
  {
    key: "course_content",
    label: "Course Content",
    description: "Change to course content: pages, quizzes, assignments",
  },
  {
    key: "files",
    label: "Files",
    description: "New file added to your course",
  },
  {
    key: "announcements",
    label: "Announcements",
    description: "New announcement in your course",
  },
  {
    key: "grading",
    label: "Grading",
    description: "Assignment or submission grade entered or changed",
  },
  {
    key: "invitations",
    label: "Invitations",
    description: "Web conference, group, or collaboration invitations",
  },
  {
    key: "submissions",
    label: "All Submissions",
    description: "Assignment submission or resubmission (faculty only)",
    facultyOnly: true,
  },
  {
    key: "late_grading",
    label: "Late Grading",
    description: "Late assignment submission (faculty only)",
    facultyOnly: true,
  },
] as const

export async function GET() {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers })
  }

  const admin = createSupabaseAdminClient()

  const { data: profile, error: profileError } = await admin.from("users")
    .select("role,is_active").eq("id", user.id).maybeSingle()
  if (profileError) {
    return NextResponse.json({ error: "Could not load notification preferences" }, { status: 503, headers })
  }
  if (!profile?.is_active) {
    return NextResponse.json({ error: "Account unavailable" }, { status: 403, headers })
  }

  const { data: overrides, error } = await admin
    .from("notification_preferences")
    .select("category, email_enabled, push_enabled")
    .eq("user_id", user.id)
  if (error || !overrides) {
    return NextResponse.json({ error: "Could not load notification preferences" }, { status: 503, headers })
  }

  const overrideMap = new Map((overrides ?? []).map((o) => [o.category, o]))

  const isFaculty = ["FACULTY", "HOD", "PROGRAM_HEAD", "INSTITUTION_ADMIN", "SUPER_ADMIN", "ORG_ADMIN"].includes(
    profile.role
  )

  const categories = NOTIFICATION_CATEGORIES.filter((c) => !c.facultyOnly || isFaculty).map((c) => {
    const override = overrideMap.get(c.key)
    return {
      key: c.key,
      label: c.label,
      description: c.description,
      email_enabled: override?.email_enabled ?? true,
      push_enabled: override?.push_enabled ?? true,
    }
  })

  return NextResponse.json({ categories }, { headers })
}

export async function PUT(request: NextRequest) {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers })
  }

  const body = await request.json().catch(() => null)
  const changes = body?.changes
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 18 ||
      changes.some((c: unknown) => {
        if (!c || typeof c !== "object") return true
        const item = c as Record<string, unknown>
        return !NOTIFICATION_CATEGORIES.some((category) => category.key === item.category) ||
          !["email", "push"].includes(String(item.channel)) ||
          typeof item.enabled !== "boolean" || typeof item.expected !== "boolean"
      }) || new Set(changes.map((c) => `${c.category}:${c.channel}`)).size !== changes.length) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400, headers })
  }

  const admin = createSupabaseAdminClient()
  const { error } = await admin.rpc("save_notification_preferences", {
    p_user_id: user.id,
    p_changes: changes,
  })
  if (error) {
    if (error.code === "42501") return NextResponse.json({ error: "Preferences unavailable for this account" },
      { status: 403, headers })
    return NextResponse.json({ error: error.code === "40001" ? "Preferences changed. Reload and try again." : "Could not save notification preferences" },
      { status: error.code === "40001" ? 409 : 503, headers })
  }
  return NextResponse.json({ success: true }, { headers })
}
