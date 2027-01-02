import { getCurrentDashboardSession } from "@/lib/dashboard-session"

export async function GET() {
  const headers = { "Cache-Control": "private, no-store" }
  try {
    const profile = await getCurrentDashboardSession()
    if (!profile?.is_active) {
      return Response.json({ features: [] }, { status: profile ? 403 : 401, headers })
    }
    return Response.json({ features: profile.features }, { headers })
  } catch {
    return Response.json({ features: [] }, { status: 503, headers })
  }
}
