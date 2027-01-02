"use client"
import { useInteractive } from "@/lib/use-interactive"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { LogOut, Eye } from "lucide-react"
import { getPreviewWorkflows } from "@/lib/assistant/workflows"
import { dashboardNavigation } from "@/lib/dashboard-navigation"
import { previewEndpoint, previewLabels, type Preview } from "./preview"
import { replacePreview } from "./preview-transition"

export default function RolePreview({ preview, features }: { preview: Preview | null; features: string[] }) {
  const interactive = useInteractive()
  const [expired, setExpired] = useState(!preview)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    if (!preview || expired) return
    let live = true
    const expires = Date.parse(preview.expires_at)
    const end = () => {
      if (live) setExpired(true)
    }
    const deadline = setTimeout(end, Math.max(0, expires - Date.now()))
    async function check() {
      if (document.hidden) return
      try {
        const response = await fetch("/api/auth/profile", { cache: "no-store" })
        if (!response.ok) {
          end()
          return
        }
        const current = await response.json()
        if (
          !current.is_impersonating ||
          current.role !== preview?.role ||
          current.organization_id !== preview?.organization_id ||
          current.institution_id !== (preview?.institution_id ?? null) ||
          (preview?.user_id && current.id !== preview.user_id)
        )
          end()
      } catch {
        end()
      }
    }
    const recheck = setInterval(() => void check(), 30000)
    document.addEventListener("visibilitychange", check)
    window.addEventListener("pageshow", check)
    return () => {
      live = false
      clearTimeout(deadline)
      clearInterval(recheck)
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("pageshow", check)
    }
  }, [expired, preview])
  async function exit() {
    if (leaving) return
    setLeaving(true)
    setError("")
    try {
      const result = await fetch(previewEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clear: true }),
      })
      if (result.status === 401) {
        replacePreview(false)
        return
      }
      if (!result.ok) throw new Error()
      replacePreview(false)
    } catch {
      setLeaving(false)
      setError("Could not confirm exit. Check your connection and try again.")
    }
  }
  const menu =
    preview && !expired
      ? dashboardNavigation(preview.org_type ?? "college", {
          role: preview.role,
          features,
          is_timetable_builder: preview.is_timetable_builder,
        })
      : []
  const workflows = preview && !expired ? getPreviewWorkflows(preview.role, menu.map((item) => item.path)) : []
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:px-8 sm:py-12">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-5">
          <p className="flex items-center gap-2 text-sm font-semibold text-orange-900">
            <Eye className="size-5" aria-hidden />
            Read-only role preview
          </p>
          <Button
            disabled={!interactive || leaving}
            className="min-h-11 bg-slate-950 text-white"
            onClick={() => void exit()}
          >
            <LogOut aria-hidden />
            {leaving ? "Exiting…" : "Exit preview"}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-800">
            {error}
          </p>
        )}
        {!preview || expired ? (
          <section className="space-y-3">
            <h1 className="text-2xl font-semibold">Preview unavailable</h1>
            <p role="status">
              The selection expired or access could not be verified. Exit preview and select the current account
              again.
            </p>
          </section>
        ) : (
          <>
            <header>
              <h1 className="break-words text-3xl font-bold tracking-tight">
                {previewLabels[preview.role]} preview
              </h1>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
                You are still signed in as Super Admin. This view shows the menu for the selected role. Sign in
                directly as that role to verify access to its pages.
              </p>
            </header>
            <dl className="grid grid-cols-1 gap-4 rounded-2xl border border-slate-200 bg-white p-5 md:grid-cols-2">
              {[
                ["Organization", preview.organization],
                ["Institution", preview.institution],
                ["Account", preview.user_id ? preview.name || "Unnamed account" : null],
              ].map(
                ([label, value]) =>
                  value && (
                    <div key={label} className="min-w-0">
                      <dt className="text-xs font-semibold text-slate-600">{label}</dt>
                      <dd className="mt-1 font-semibold [overflow-wrap:anywhere]">{value}</dd>
                    </div>
                  ),
              )}
              <div>
                <dt className="text-xs font-semibold text-slate-600">Expires in this browser’s time zone</dt>
                <dd className="mt-1 font-medium">
                  <time suppressHydrationWarning dateTime={preview.expires_at}>
                    {new Date(preview.expires_at).toLocaleTimeString("en-GB", { timeZoneName: "short" })}
                  </time>
                </dd>
              </div>
            </dl>
            <section aria-label="Dashboard menu" className="space-y-4">
              <h2 className="text-xl font-semibold">Dashboard menu</h2>
              <ul className="grid gap-x-6 sm:grid-cols-2">
                {menu.map(({ name, path, icon: Icon }) => (
                  <li key={path} className="flex items-center gap-3 border-b border-slate-200 py-3">
                    <Icon aria-hidden className="size-5 shrink-0 text-slate-500" />
                    {name}
                  </li>
                ))}
              </ul>
            </section>
            {workflows.length > 0 && (
              <section aria-label="Curated help" className="space-y-4">
                <h2 className="text-xl font-semibold">Curated help</h2>
                {workflows.map((workflow) => (
                  <details key={workflow.id} className="rounded-xl border border-slate-200 bg-white p-4">
                    <summary className="cursor-pointer font-semibold">{workflow.title}</summary>
                    {workflow.prerequisites.map((item) => <p key={item} className="mt-2 text-sm">{item}</p>)}
                    <ol className="mt-3 list-inside list-decimal space-y-2 text-sm">
                      {workflow.steps.map((step) => <li key={step.title}><strong>{step.title}:</strong> {step.description}</li>)}
                    </ol>
                  </details>
                ))}
              </section>
            )}
            {preview.role === "ORG_ADMIN" && (
              <section className="space-y-3">
                <h2 className="text-xl font-semibold">Institutions</h2>
                {!preview.campuses.length && <p>No institutions available.</p>}
                <ul className="list-inside list-disc space-y-2">
                  {preview.campuses.map((name, index) => (
                    <li key={index} className="[overflow-wrap:anywhere]">
                      {name || "Unnamed institution"}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </main>
  )
}
