"use client"

import { useState } from "react"
import { requestTypedAssistantTask } from "@/lib/assistant/client"
import { Button } from "@/components/placements-ui"

// Only a reviewed numeric summary crosses this boundary. No student profiles,
// contact details, class names, applications or file references.
export function PracticeGuidance({ summary, plan = false }: {
  summary: Record<string, number>
  plan?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState("")
  const [error, setError] = useState(false)

  async function ask() {
    setBusy(true)
    setError(false)
    setAnswer("")
    try {
      const result = await requestTypedAssistantTask(plan ? "placement_prediction_explanation" : "placement_analytics",
        (plan ? "Hypothetical practice points only. No employment prediction. " : "Aggregate counts in this view only. ") +
          JSON.stringify(summary))
      if (!result.text.trim()) throw new Error()
      setAnswer((result.simulated ? "Local simulation" : "AI guidance") + "\n" + result.text)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return <div className="space-y-2 rounded-xl bg-slate-50 p-4">
    <p>{plan ? "Request guidance using only the points in this example." : "Request a summary using only the totals above."}</p>
    <Button type="button" variant="secondary" loading={busy} onClick={ask}>
      {plan ? "Explain this example" : "Explain these counts"}
    </Button>
    {answer && <p role="status" className="whitespace-pre-line">{answer}</p>}
    {error && <p role="alert" className="text-rose-800">Guidance unavailable. Try again.</p>}
  </div>
}
