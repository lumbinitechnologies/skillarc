"use client"

import { useEffect, useState } from "react"
import { ApplicationTracker } from "@/components/admissions/application-tracker"

export default function StudentAdmissionsPage() {
  const [references, setReferences] = useState<string[] | null>(null)
  const [reference, setReference] = useState("")
  const [error, setError] = useState("")
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch("/api/admissions/my", { signal: controller.signal, cache: "no-store" })
        if (!response.ok) throw new Error()
        const { applications } = await response.json()
        const values = applications.map((row: { reference_number: string }) => row.reference_number)
        if (!controller.signal.aborted) {
          setReferences(values)
          setReference(values[0] ?? "")
        }
      } catch {
        if (!controller.signal.aborted) setError("Unable to load your application references.")
      }
    }
    void load()
    return () => controller.abort()
  }, [attempt])

  return (
    <main className="mx-auto max-w-3xl space-y-5 px-4 py-6">
      <h1 className="text-2xl font-bold">My admissions</h1>
      {error ? (
        <p role="alert">{error} <button className="underline" onClick={() => { setError(""); setAttempt(n => n + 1) }}>Retry</button></p>
      ) : !references ? <p role="status">Loading application references…</p> : (
        <>
          {!references.length && <p>No application reference is linked to your student account. Use your full reference below or contact admissions.</p>}
          {references.length > 1 && (
            <label className="block">Choose your application
              <select className="block w-full rounded border p-2" value={reference} onChange={e => setReference(e.target.value)}>
                {references.map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          )}
          <ApplicationTracker key={reference} initialReference={reference} />
        </>
      )}
    </main>
  )
}
