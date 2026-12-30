"use client"

import { useState } from "react"
import { useCurrentTime } from "@/hooks/use-current-time"
import { academicTimeContext } from "@/lib/academic-time-zone"
import { teachingSchedule, type TeachingWeek } from "./teaching-schedule"
import type { AcademicEvent } from "./types/timetable.types"

export function useTeachingSchedule<T extends { day: string, week_id?: string | null, section_id: string }>(
  slots: T[], published: TeachingWeek[], events: AcademicEvent[], timeZone: string | null,
) {
  const now = useCurrentTime()
  const [manual, setSelectedWeekId] = useState<string | null>(null)
  const date = now ? academicTimeContext(timeZone, new Date(now)).today : null
  const schedule = teachingSchedule(slots, published, events, date, manual)
  return {
    ...schedule,
    notice: now ? schedule.notice : null,
    selectedWeekId: schedule.activeWeek?.id ?? null,
    setSelectedWeekId,
  }
}
