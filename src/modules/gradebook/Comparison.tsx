"use client"

import { useState } from "react"
import { runPlagiarismScanAction } from "@/app/actions/assignments"
import type { AcademicSubmission } from "@/lib/academic-content-types"

export function Comparison({submission}: {submission: AcademicSubmission}) {
  const [busy, setBusy] = useState(false)
  const [outcome,setOutcome] = useState(submission.plagiarism_rate != null && submission.compared
    ? {rate:submission.plagiarism_rate, compared:submission.compared, simulated:false}
    : null)
  const [message,setMessage] = useState("")
  async function run() {
    setBusy(true)
    setMessage("")
    try {
      const result = await runPlagiarismScanAction(submission.id, submission.revision ?? 0)
      if (!result.success) {
        setOutcome(null)
        setMessage(result.error)
      } else {
        setOutcome(result)
      }
    } catch {
      setOutcome(null)
      setMessage("Comparison interrupted. Try again.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4" aria-label="Text comparison">
      <h4 className="font-semibold text-slate-900">Compare class submissions</h4>
      <p className="text-sm text-slate-600">
        Checks readable text from this task in the same section. Similarity does not establish misconduct or change a grade.
      </p>
      <div role="status" className="text-sm text-slate-800">
        {message}
        {outcome && <>
          <p>Highest text overlap: {outcome.rate}% across {outcome.compared} other {outcome.compared === 1 ? "submission" : "submissions"}.</p>
          <p>Review the original work. Only the first 16,000 characters of readable text are compared.</p>
          {outcome.simulated && <p>Local simulation. No work was sent to an AI service.</p>}
        </>}
      </div>
      <button type="button" onClick={run} disabled={busy}
        className="rounded-lg bg-indigo-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
        {busy ? "Comparing…" : outcome ? "Re-run Integrity Scan" : "Run Integrity Scan"}
      </button>
    </section>
  )
}
