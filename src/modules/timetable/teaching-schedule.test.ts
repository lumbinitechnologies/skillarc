import assert from "node:assert/strict"
import { test } from "node:test"
import { academicTimeContext } from "@/lib/academic-time-zone"
import { teachingSchedule } from "./teaching-schedule"

const week = { id: "a", start_date: "2026-10-05", end_date: "2026-10-11", week_number: 1, section_id: "A" }
const weeks = [week, { ...week, id: "b", section_id: "B" }]
const rows = [
  { section_id: "A", day: "Monday", week_id: "a" },
  { section_id: "B", day: "Tuesday", week_id: "b" },
  { section_id: "A", day: "Monday", week_id: null },
  { section_id: "C", day: "Sunday", week_id: null },
  { section_id: "B", day: "Thursday", week_id: "a" },
]
const closure = { id: "closed", title: "Closed", event_type: "TERM_BREAK" as const, institution_id: "x",
  start_date: "2026-10-04", end_date: "2026-10-05", affects_classes: true }

test("Sydney midnight after the DST change groups matching section weeks and honors inclusive closures", () => {
  const start = new Date("2026-10-04T13:00:00Z")
  const { today } = academicTimeContext("Australia/Sydney", start)
  assert.equal(today, "2026-10-05")
  const schedule = teachingSchedule(rows, weeks, [closure], today, null)
  assert.equal(schedule.weeks.length, 1)
  assert.equal(schedule.today, "Monday")
  assert.deepEqual(schedule.visible, [rows[1], rows[3]])
  assert.deepEqual(teachingSchedule(rows, weeks, [], today, null).visible, [rows[0], rows[1], rows[3]])
  const previous = academicTimeContext("Australia/Sydney", new Date(start.getTime() - 1)).today
  assert.deepEqual(teachingSchedule(rows, weeks, [closure], previous, null).visible, [])
  assert.equal(teachingSchedule(rows, weeks, [], previous, week.id).today, "")
})

test("disabled weeks use only the static timetable with applicable closures", () => {
  const open = { ...closure, affects_classes: false }
  assert.deepEqual(teachingSchedule(rows, [], [open], week.start_date, null).visible, [rows[2], rows[3]])
  assert.deepEqual(teachingSchedule(rows, [], [closure], week.start_date, null).visible, [rows[3]])
  assert.deepEqual(teachingSchedule(rows, weeks, [], null, null).visible, [rows[3]])
  assert.ok(teachingSchedule(rows, weeks, [], null, null).notice)
  assert.equal(teachingSchedule(rows, weeks, [], null, week.id).visible.length, 3)
  const short = { ...week, start_date: "2026-10-06", end_date: "2026-10-07" }
  assert.deepEqual(teachingSchedule(rows, [short], [], short.start_date, null).visible, [])
})
