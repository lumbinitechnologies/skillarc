import type { AcademicEvent } from "./types/timetable.types"

export interface TeachingWeek {
  id: string
  section_id: string
  week_number: number
  title?: string | null
  start_date: string
  end_date: string
}
interface ClassSlot {
  day: string
  week_id?: string | null
  section_id: string
}

const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const weekday = (date: string) => new Date(date + "T00:00:00Z").getUTCDay()
const plus = (date: string, n: number) =>
  new Date(Date.parse(date + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10)

export function teachingSchedule<T extends ClassSlot>(
  slots: T[], published: TeachingWeek[], events: AcademicEvent[], today: string | null, manual: string | null,
) {
  // Distinct sections have distinct week IDs, even with identical dates.
  const sorted = [...published].sort((a,b) => a.start_date.localeCompare(b.start_date) ||
    a.end_date.localeCompare(b.end_date) || a.id.localeCompare(b.id))
  const weeks = sorted.filter((week, i) => !i || week.start_date !== sorted[i-1].start_date ||
    week.end_date !== sorted[i-1].end_date)
  const activeWeek = weeks.find(w => w.id === manual) ??
    weeks.find(w => today && w.start_date <= today && today <= w.end_date)
  const monday = today && plus(today, -((weekday(today) + 6) % 7))
  const start = activeWeek?.start_date ?? monday
  const end = activeWeek?.end_date ?? (monday && plus(monday, 6))
  const current = today && start && end && start <= today && today <= end
  const activeEvents = events.filter(e => start && end && e.start_date <= end && e.end_date >= start)
  const weekById = new Map(published.map(w => [w.id, w]))
  const datedSections = new Set(published.map(w => w.section_id))

  const visible = slots.filter(slot => {
    if (slot.week_id) {
      const week = weekById.get(slot.week_id)
      if (!week || week.section_id !== slot.section_id || !activeWeek ||
          week.start_date !== start || week.end_date !== end) return false
    } else if (datedSections.has(slot.section_id)) return false
    const index = days.indexOf(slot.day)
    if (index < 0) return false
    if (!start || !end) return true // Explicitly labelled undated template.
    const date = plus(start, (index - weekday(start) + 7) % 7)
    return date <= end && !activeEvents.some(event =>
      event.affects_classes === true && event.start_date <= date && event.end_date >= date)
  })
  return {
    weeks, activeWeek, visible, activeEvents,
    today: current ? days[weekday(today)] : "",
    notice: !today && !activeWeek
      ? "Campus date unavailable. Only undated classes are shown. Select a published week if available."
      : weeks.length && !activeWeek
        ? "No published week covers today. Select a week to see its classes."
        : null,
  }
}
