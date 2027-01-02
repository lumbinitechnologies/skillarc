import assert from "node:assert/strict"
import test from "node:test"
import { attendancePeriodNumber, attendancePeriodOptions, attendanceWeekday } from "./period-picker"

test("uses institution timings with scheduled and extra periods", () => {
  const configured = [
    { id: "P2", time: "10:15 - 11:15" },
    { id: "P1", time: "09:00 – 10:00" },
  ]
  assert.deepEqual(attendancePeriodOptions(configured, [3, 2, 2, 0], [2, 8, -1]), [
    { period: 1, time: "09:00–10:00", scheduled: false },
    { period: 2, time: "10:15–11:15", scheduled: true },
    { period: 3, time: null, scheduled: true },
    { period: 8, time: null, scheduled: false },
  ])
  assert.equal(attendancePeriodOptions([{ id: "P1", time: "invalid" }], [1])[0].time, null)
})

test("keeps untimed manual periods if no institution schedule is configured", () => {
  const options = attendancePeriodOptions(null, [])
  assert.equal(options.length, 8)
  assert.ok(options.every(option => !option.scheduled && option.time === null))
})

test("resolves a selected calendar day across week and year boundaries", () => {
  assert.equal(attendanceWeekday("2026-12-27"), "Sunday")
  assert.equal(attendanceWeekday("2026-12-28"), "Monday")
  assert.equal(attendanceWeekday("2027-01-01"), "Friday")
  assert.equal(attendanceWeekday("2026-02-30"), null)
  assert.equal(attendanceWeekday("2026-12-28T00:00:00Z"), null)
  assert.equal(attendanceWeekday(["2026-12-28"]), null)
})

test("rejects partial, non-positive or unsafe period values", () => {
  assert.equal(attendancePeriodNumber("9"), 9)
  for (const value of ["", "0", "-1", "1.5", "2x", "01", "9007199254740992"]) {
    assert.equal(attendancePeriodNumber(value), null)
  }
})
