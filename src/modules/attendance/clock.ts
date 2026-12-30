import "server-only"
import { academicTimeContext } from "@/lib/academic-time-zone"
import { getServerTime } from "@/lib/server-time"
import { createSupabaseServerClient } from "@/lib/supabase-server"

export async function attendanceClock(institutionId: string | null) {
  const db = await createSupabaseServerClient()
  const [now, campus] = await Promise.all([
    getServerTime(),
    institutionId ? db.from("institutions").select("academic_time_zone").eq("id", institutionId).maybeSingle() : null,
  ])
  if (campus?.error) throw new Error("Unable to check the campus date.")
  const zone = campus?.data?.academic_time_zone ?? null
  return { zone, today: academicTimeContext(zone, now).today ?? now.toISOString().slice(0, 10) }
}
