import { isCalendarDate, periodTimings } from "@/modules/mobile/student/academic-time"

export type AttendancePeriodOption = {
  period: number
  time: string | null
  scheduled: boolean
}

export type AttendancePeriodRead = {
  options: AttendancePeriodOption[]
  notice: string | null
} | { error: string }

export function attendanceWeekday(date: unknown) {
  if (typeof date !== "string" || !isCalendarDate(date)) return null
  return new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`))
}

export function attendancePeriodNumber(value: string) {
  if (!/^[1-9]\d*$/.test(value)) return null
  const period = Number(value)
  return Number.isSafeInteger(period) ? period : null
}

export function attendancePeriodOptions(settings: unknown, scheduledPeriods: number[], savedPeriods: number[] = []) {
  const timings = periodTimings(settings)
  const scheduled = new Set(scheduledPeriods.filter(period => Number.isSafeInteger(period) && period > 0))
  const configured = [...timings.keys()].filter(Number.isSafeInteger)
  const manual = configured.length ? configured : [1, 2, 3, 4, 5, 6, 7, 8]
  const historical = savedPeriods.filter(period => Number.isSafeInteger(period) && period > 0)
  return [...new Set([...manual, ...scheduled, ...historical])]
    .sort((a, b) => a - b)
    .map(period => ({
      period,
      time: timings.get(period)?.label ?? null,
      scheduled: scheduled.has(period),
    }))
}
