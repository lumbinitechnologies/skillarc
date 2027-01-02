import assert from "node:assert/strict"
import { test } from "node:test"
import { timetableCalendar, timetableCsv } from "./timetable-export"

const at = new Date("2026-10-04T00:00:00Z")
const sessions = [{ id:"one", day:"Sunday", period:"P3", faculty_id:null, room:'Demo "lab", north',
  subject:{ id:"example", code:"=Example", name:"🙂".repeat(22) + "\nNext class", semester:1, institution_id:"campus", program_id:null } }]
const atTime = (time: string) => [{ id:"P3", label:"Period 3", time }]

test("calendar rejects unconfigured, skipped, repeated and inverted times", () => {
  for (const [time, zone, now] of [
    ["11:00-12:00", null, at], ["11:00–09:00","UTC",at], ["02:15-03:45","Australia/Sydney", at],
    ["02:15-03:45","Australia/Sydney", new Date("2026-04-05T00:00:00Z")],
  ] as const) assert.equal(timetableCalendar(sessions, atTime(time), zone, now), null)
})

test("exports keep line breaks inside fields and fold calendar lines by bytes", () => {
  const csv = timetableCsv(sessions, atTime("12:00–13:15"))
  assert.ok(csv.includes('"\'=Example"') && csv.includes('"Demo ""lab"", north"'))
  const ics = timetableCalendar(sessions, atTime("12:00–13:15"), "Australia/Sydney", at)
  assert.ok(ics)
  assert.ok(ics.includes("DTSTART:20261004T010000Z"))
  assert.ok(ics.includes("DTEND:20261004T021500Z"))
  assert.ok(ics.split("\r\n").every(line => Buffer.byteLength(line) <= 75))
  assert.ok(ics.replaceAll("\r\n ", "").includes("🙂".repeat(22) + "\\nNext class"))
})
