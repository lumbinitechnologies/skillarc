// A voluntary rehearsal tool. Keep this separate from applications, eligibility,
// transcript data and institutional outcomes. These are illustrative weights.
export function prepareForPlacements(grade: number, pending: number, attendance: number, skills: number) {
  if (!Number.isFinite(grade) || grade < 0 || grade > 10 ||
      !Number.isFinite(attendance) || attendance < 0 || attendance > 100 ||
      !Number.isSafeInteger(pending) || pending < 0 || pending > 100 ||
      !Number.isSafeInteger(skills) || skills < 0 || skills > 100) return null

  const academics = grade >= 9 ? 40 : grade >= 8 ? 35 : grade >= 7 ? 25 : grade >= 6 ? 15 : 5
  const participation = attendance >= 90 ? 20 : attendance >= 80 ? 17 : attendance >= 75 ? 12 : attendance >= 65 ? 5 : 0
  const experience = skills >= 6 ? 30 : skills >= 4 ? 25 : skills >= 3 ? 18 : skills >= 2 ? 10 : 2
  const deduction = Math.min(35, pending * 12)
  const points = Math.max(0, academics + participation + experience - deduction)
  const suggestions = []
  if (pending) suggestions.push("Plan time to revisit outstanding modules with your advisor.")
  if (attendance < 75) suggestions.push("Check your timetable for opportunities to meet the 75% attendance target.")
  if (grade < 7.5) suggestions.push("Pick a recent assignment and review the feedback before practising a technical explanation.")
  if (skills < 4) suggestions.push("Choose one relevant project and practise explaining the skills you used.")
  suggestions.push("Practise a short example of a problem, the action you took and the result.")
  return { points, academics, participation, experience, deduction, suggestions }
}
