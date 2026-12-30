import assert from "node:assert/strict"
import test from "node:test"
import { prepareForPlacements } from "./placements-predictor"

test("preparation examples cannot infer missing inputs or exceed the displayed range", () => {
  for (const invalid of [NaN, Infinity, -1, 101]) {
    assert.equal(prepareForPlacements(invalid, 0, 75, 1), null)
    assert.equal(prepareForPlacements(8, invalid, 75, 1), null)
    assert.equal(prepareForPlacements(8, 0, invalid, 1), null)
    assert.equal(prepareForPlacements(8, 0, 75, invalid), null)
  }
  assert.equal(prepareForPlacements(8, 0.5, 100, 2), null)
  assert.equal(prepareForPlacements(8, 0, 100, 1.5), null)
  assert.equal(prepareForPlacements(10, 0, 100, 6)?.points, 90)
  assert.equal(prepareForPlacements(0, 3, 0, 0)?.points, 0)
  assert.equal(prepareForPlacements(8, 1, 75, 4)?.points, 60)
  const goals = (rate: number) => prepareForPlacements(7, 0, rate, 2)?.suggestions.join(" ") ?? ""
  assert.match(goals(74.99), /75% attendance target/)
  for (const rate of [75, 79.99, 80, 80.01]) {
    assert.doesNotMatch(goals(rate), /attendance|mandatory|eligible|guarantee/i)
  }
})
