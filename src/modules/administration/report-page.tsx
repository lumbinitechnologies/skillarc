import { redirect } from "next/navigation"
import type { View } from "./reporting"
import { readReport, reportActor } from "./reports-server"
import ReportingWorkspace from "./reporting-workspace"
import ReportingSettings from "./reporting-settings"

export default async function ReportPage({ view }: { view: View }) {
  const actor = await reportActor()
  if (!actor) redirect("/dashboard")
  const initial = await readReport(actor, { view }).catch(() => null)
  if (!initial?.data || initial.error)
    return (
      <main className="mx-auto max-w-3xl space-y-3 p-8">
        <h1 className="text-2xl font-bold">Platform reports unavailable</h1>
        <p role="alert">Unable to load this page. Refresh to try again.</p>
      </main>
    )
  return view === "settings" ? (
    <ReportingSettings initial={initial.data.settings} />
  ) : (
    <ReportingWorkspace view={view} initial={initial.data} />
  )
}
