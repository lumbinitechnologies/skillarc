import assert from "node:assert/strict"
import test from "node:test"
import { typedTaskResult } from "./tasks"
import { localQuestion, TARGET_ROLES, INTERVIEW_TRACKS } from "../../components/placements/interview-practice"

test("interview response handling rejects incomplete and invalid scores without a fallback", () => {
  const details = { strengths: [], weaknesses: [], improvements: [], verdict: "Practice only" }
  const read = (score: unknown) => typedTaskResult("interview_answer_evaluation", { score, ...details })
  for (const value of [undefined, null, NaN, Infinity, -1, 11, "8"]) assert.throws(() => read(value))
  for (const value of [0, 6.5, 10]) assert.deepEqual(read(value).data, { score: value, ...details })
  assert.throws(() => typedTaskResult("interview_question", { question: " ", followUps: [], evaluationFocus: [] }))
  assert.throws(() => typedTaskResult("interview_report", { summary: "No score available" }))
})

test("self-review provides distinct questions and hints at all supported lengths", () => {
  for (const role of TARGET_ROLES) {
    for (const track of INTERVIEW_TRACKS) {
      const questions = Array.from({ length: 8 }, (_, i) => localQuestion(role.id, track.id, i + 1))
      assert.equal(new Set(questions.map(item => item.question)).size, 8)
      assert.ok(questions.every(item => item.evaluationFocus.length > 0))
    }
  }
})
