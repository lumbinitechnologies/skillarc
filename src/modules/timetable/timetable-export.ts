import { isAcademicTimeZone, academicTimeContext } from "@/lib/academic-time-zone"
import { isCalendarDate, periodTimings, uniqueLocalInstant } from "@/modules/mobile/student/academic-time"
import type { Slot } from "./types/timetable.types"

type Period = { id: string, label: string, time: string }
const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z"

function cell(value: string) {
  const safe = /^[\s\uFEFF]*[=+@-]/.test(value) ? "'" + value : value
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function timetableCsv(slots: Slot[], periods: Period[]) {
  const header = ["Day", "Period", "Time", "Subject Code", "Subject Name", "Trainer", "Room", "Delivery Mode", "Meeting Link"]
  return [header, ...slots.map(s => {
    const period = periods.find(p => p.id === s.period)
    return [s.day, period?.label || s.period, period?.time || "", s.subject?.code || "", s.subject?.name || "",
      s.faculty_name || s.subject?.faculty_name || "Unassigned", s.room || "", s.delivery_mode || "", s.meeting_link || ""]
  })].map(row => row.map(cell).join(",")).join("\r\n") + "\r\n"
}

function escapeText(text: string) {
  return text.replace(/[\\,;]/g, "\\$&").replace(/\r\n?|\n/g, "\\n")
}

function fold(line: string) {
  const encoder = new TextEncoder()
  let result = "", width = 0
  for (const char of line) {
    const bytes = encoder.encode(char).length
    if (width + bytes > 75) {
      result += "\r\n "
      width = 1
    }
    result += char
    width += bytes
  }
  return result
}

export function timetableCalendar(
  slots: Slot[], periods: Period[], zone: string | null, now: Date,
  week?: { start_date: string, end_date: string } | null,
) {
  if (!slots.length || !isAcademicTimeZone(zone)) return null
  const date = week?.start_date ?? academicTimeContext(zone, now).today
  if (!date || !isCalendarDate(date)) return null
  const anchor = new Date(date + "T00:00:00Z")
  if (!week) anchor.setUTCDate(anchor.getUTCDate() - (anchor.getUTCDay() + 6) % 7)
  const timings = periodTimings(periods)
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//SkillArc//Timetable//EN", "CALSCALE:GREGORIAN"]
  for (const slot of slots) {
    const index = days.indexOf(slot.day)
    const timing = timings.get(Number(slot.period.replace(/^P/, "")))
    if (index < 0 || !timing || !slot.subject) return null
    const date = new Date(anchor.getTime() + (index - anchor.getUTCDay() + 7) % 7 * 86400000).toISOString().slice(0,10)
    if (week && date > week.end_date) return null
    const start = uniqueLocalInstant(date, timing.start, zone)
    const end = uniqueLocalInstant(date, timing.end, zone)
    if (start === null || end === null || end <= start) return null
    const description = [slot.faculty_name, slot.delivery_mode, slot.meeting_link].filter(Boolean).join("\n")
    const key = slot.id || [slot.subject.id, slot.period, slot.faculty_id].join("-")
    lines.push("BEGIN:VEVENT", "UID:" + escapeText(key) + "-" + date + "@skillarc.edu",
      "DTSTAMP:" + stamp(now.getTime()), "DTSTART:" + stamp(start), "DTEND:" + stamp(end),
      "SUMMARY:" + escapeText(slot.subject.code + " · " + slot.subject.name),
      "LOCATION:" + escapeText(slot.room || ""), "DESCRIPTION:" + escapeText(description), "END:VEVENT")
  }
  return [...lines, "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n"
}
