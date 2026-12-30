"use client"

import { PracticeGuidance } from "./practice-guidance"
import { useState } from "react"
import { Button, Card, Input } from "@/components/placements-ui"
import { prepareForPlacements } from "@/lib/placements-predictor"

export function PracticePlan() {
  const [plan, setPlan] = useState<ReturnType<typeof prepareForPlacements>>(null)
  return <Card className="max-w-3xl space-y-4">
    <h2 className="text-xl font-bold">Build a preparation plan</h2>
    <p>Try hypothetical values. This illustration stays in this tab, does not predict a job offer, and has no effect on your applications.</p>
    <form className="grid gap-4 sm:grid-cols-2" onChange={() => setPlan(null)} onReset={() => setPlan(null)}
      onSubmit={event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        const value = (name: string) => fields.get(name) ? Number(fields.get(name)) : NaN
        setPlan(prepareForPlacements(value("grade"), value("pending"), value("attendance"), value("skills")))
      }}>
      <label>Example grade out of 10<Input type="number" name="grade" min={0} max={10} step="0.01" required /></label>
      <label>Pending modules<Input type="number" name="pending" min={0} max={100} required /></label>
      <label>Example attendance (%)<Input type="number" name="attendance" min={0} max={100} step="0.01" required /></label>
      <label>Skills you can demonstrate<Input type="number" name="skills" min={0} max={100} required /></label>
      <Button type="submit">Build plan</Button>
      <Button type="reset" variant="secondary">Reset</Button>
    </form>
    <div role="status" className="space-y-3">
      {plan && <>
        <h3 className="text-base font-bold">Practice score of {plan.points} out of 90</h3>
        <p>Illustrative weights include academics ({plan.academics}/40), attendance ({plan.participation}/20)
          and skills ({plan.experience}/30), less {plan.deduction} for pending modules. The minimum is zero.</p>
        <ul className="list-disc space-y-2 pl-5">{plan.suggestions.map(note => <li key={note}>{note}</li>)}</ul>
      </>}
    </div>
    {plan && <PracticeGuidance plan summary={{ points: plan.points, academics: plan.academics, participation: plan.participation,
      experience: plan.experience, deduction: plan.deduction, maximum: 90 }} />}
  </Card>
}
