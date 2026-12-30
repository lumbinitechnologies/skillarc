"use client"

import { useState } from "react"
import dynamic from "next/dynamic"
import { useDashboardSession } from "@/components/dashboard-session-provider"
import { Button } from "@/components/placements-ui"
import type { PlacementDashboardData } from "@/lib/dashboard-read-model-types"
import { BoardDialog, useBoard } from "./board-actions"
import { Applications, Companies, Drives } from "./career-board"
import { Reports, Roster } from "./career-reports"
import { PracticePlan } from "./practice-plan"

const Interview = dynamic(() => import("./placements-interview-terminal").then(module => module.PlacementsInterviewTerminal),
  { ssr: false, loading: () => <p role="status">Loading interview practice…</p> })
const Coach = dynamic(() => import("./communication-coach"), { ssr: false })

type Tab = "overview" | "drives" | "applications" | "students" | "companies" | "interview" | "practice" | "coach"

export default function PlacementsPortalClient({ defaultTab, initialData }: {
  role?: string
  defaultTab?: Tab
  initialData?: PlacementDashboardData | null
}) {
  const session = useDashboardSession()
  const model = useBoard(initialData)
  const { data, editor, busy, run, error, notice } = model
  const [view, setView] = useState<Tab | undefined>(defaultTab)
  if (!data || data.role !== session?.role) {
    return <section className="space-y-3 p-5">
      <h1 className="text-xl font-bold">Placements</h1>
      <p role="alert">{error || "Placements are unavailable at this institution."}</p>
      <Button variant="secondary" loading={busy} onClick={() => void run()}>Refresh placements</Button>
    </section>
  }
  const student = data.role === "STUDENT"
  const tabs: [Tab, string][] = []
  if (!student) {
    tabs.push(["overview", "Overview"], ["students", "Students Database"])
    if (data.role !== "FACULTY") tabs.push(["companies", "Companies"])
  }
  tabs.push(["drives", student ? "Placement Drives" : "Drives"])
  if (student || data.role === "INSTITUTION_ADMIN") tabs.push(["applications", "Applications"])
  tabs.push(["practice", "Preparation plan"], ["interview", "AI Mock Interview"])
  if (data.role === "SUPER_ADMIN") tabs.push(["coach", "Communication Coach"])
  const active = tabs.some(([key]) => key === view) ? view : tabs[0][0]
  const actions = { ...model, data }
  return (
    <section className="min-w-0 space-y-5 p-3 text-sm text-slate-800 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold" tabIndex={-1} id="placement-heading">Placements</h1>
          <p className="text-slate-600">{student ? "Explore openings, track applications and practise for interviews." :
            "View campus opportunities and recorded selections."}</p>
        </div>
        <Button variant="secondary" disabled={busy} onClick={() => void run()}>Refresh placements</Button>
      </header>
      <div className="flex flex-wrap gap-1 rounded-2xl border bg-white p-1" role="group" aria-label="Placement views">
        {tabs.map(([key, label]) => <button key={key} aria-pressed={key === active}
          className="min-h-11 rounded-xl px-4 py-2 text-sm font-semibold transition-colors duration-200 hover:bg-orange-50 aria-pressed:bg-[#E57D37] aria-pressed:text-slate-950"
          onClick={() => setView(key)} disabled={busy}>{label}</button>)}
      </div>
      <div role="status" className="empty:hidden">{busy ? "Updating placements…" : notice}</div>
      {error && !editor && <p className="rounded-xl bg-rose-50 p-3 text-rose-800" role="alert">{error}</p>}
      {active === "overview" && <Reports data={data} />}
      {active === "students" && <Roster data={data} />}
      {active === "companies" && <Companies model={actions} />}
      {active === "drives" && <Drives model={actions} />}
      {active === "applications" && <Applications model={actions} />}
      {active === "practice" && <PracticePlan />}
      {active === "interview" && <Interview key={session.id} />}
      {active === "coach" && <Coach />}
      {editor && <BoardDialog model={actions} />}
    </section>
  )
}
