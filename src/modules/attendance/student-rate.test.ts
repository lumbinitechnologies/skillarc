import test from "node:test"
import assert from "node:assert/strict"
import { studentAttendanceRate } from "./student-rate"

test("one additional class brings 38/51 to the 75% threshold", () => {
  assert.equal(studentAttendanceRate(0, 0), 0)
  assert.equal(studentAttendanceRate(38, 51), 74.5)
  assert.equal(studentAttendanceRate(39, 52), 75)
  assert.equal(studentAttendanceRate(1, 1), 100)
})

test("percentage display never changes the 75% eligibility decision", () => {
  for (let total = 1; total <= 366; total++) {
    for (let attended = 0; attended <= total; attended++) {
      assert.equal(studentAttendanceRate(attended, total) >= 75, 4 * attended >= 3 * total)
    }
  }
})

test("staff advisory is strictly below four fifths and the student target is three quarters", () => {
  for (const [attended, total] of [[7499,10000],[7500,10000],[7501,10000],[7999,10000],[8000,10000],[8001,10000]]) {
    assert.equal(studentAttendanceRate(attended, total) < 80, attended < 8000)
    assert.equal(studentAttendanceRate(attended, total) < 75, attended < 7500)
  }
})
