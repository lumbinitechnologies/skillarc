// This service receives the task name and a question number only. It cannot
// inspect a transcript, student record, file or prompt. Scores are fixed
// test vectors to detect parsing, failure and incorrect client defaults.
export function practiceSimulation(data, send) {
  if (Object.keys(data).sort().join() !== "index,task" || !Number.isInteger(data.index) ||
      data.index < 1 || data.index > 8) return send(400, {})
  const common = {
    strengths: ["Examples"], weaknesses: ["Missing detail"],
    improvements: ["Explain the trade-off"], verdict: "Practice feedback",
  }
  const fixtures = {
    interview_question: {
      question: "Simulated exercise " + data.index + " — how would you compare two approaches?",
      followUps: [], evaluationFocus: ["Explain the trade-off"],
    },
    interview_answer_evaluation: { ...common, score: 6.5 },
    interview_report: {
      summary: "Simulated interview summary", overallScore: 6.5, strengths: common.strengths,
      areasToImprove: common.improvements, preparationPlan: ["Rehearse an example"],
    },
    placement_analytics: { answer: "Simulated summary of counts", verifiedFacts: [], caveats: ["Practice only"] },
    placement_prediction_explanation: { summary: "Simulated practice guidance", factors: ["Time"], caveats: ["Practice only"] },
    communication_feedback: { ...common, verdict: "Simulated communication tips" },
  }
  if (!Object.hasOwn(fixtures, data.task)) return send(400, {})
  return send(200, fixtures[data.task])
}
