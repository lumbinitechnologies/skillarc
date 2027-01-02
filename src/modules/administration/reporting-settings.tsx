"use client"

import { useInteractive } from "@/lib/use-interactive"

import { useRef, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { reportPreferences, reportingZones, type Preferences } from "./reporting"

const sections = {
  General: "",
  Security:
    "Account registration, verification and session lifetime affect access for everyone. This page cannot change the sign-in provider.",
  Limits:
    "Organization and institution limits require a confirmed plan and entitlements. Reports do not impose a quota.",
  Maintenance:
    "A service interruption requires a release plan and separate authorization. This page cannot take the site offline.",
}
const entry =
  "mt-2 block w-full min-h-11 rounded-xl border border-slate-300 px-3 py-2 text-base font-normal focus-visible:outline-2 focus-visible:outline-orange-700"
const endpoint = "/api/super-admin/reports"
export default function ReportingSettings({ initial }: { initial: Preferences }) {
  const [active, setActive] = useState<keyof typeof sections>("General")
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const interactive = useInteractive()
  const [denied, setDenied] = useState(false)
  const next = reportPreferences.safeParse(draft)
  const hasChanges = draft.name !== saved.name || draft.zone !== saved.zone || draft.support !== saved.support
  const last = useRef<{ content: string; request: string } | null>(null)
  const lock = useRef(false)
  function change(update: Partial<Preferences>) {
    setDraft((current) => ({ ...current, ...update }))
    setNotice("")
    setError("")
  }
  async function submit(event?: FormEvent) {
    event?.preventDefault()
    if (lock.current || (event && (!next.success || !hasChanges))) return
    lock.current = true
    setBusy(true)
    setError("")
    setNotice("")
    try {
      let response
      if (event && next.success) {
        const content = JSON.stringify(next.data)
        if (last.current?.content !== content) last.current = { content, request: crypto.randomUUID() }
        response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...next.data, request: last.current.request }),
        })
      } else {
        response = await fetch(endpoint + "?view=settings", { cache: "no-store" })
      }
      if (response.status === 403 || response.status === 401) {
        setDenied(true)
        return
      }
      const body = await response.json()
      if (!response.ok) {
        setError(body.error || "Unable to confirm these settings.")
        return
      }
      const updated = reportPreferences.parse(body.settings)
      setSaved(updated)
      setDraft(updated)
      setNotice(event ? "Settings saved." : "Settings reloaded.")
      last.current = null
    } catch {
      setError("Unable to confirm the settings. Retry or reload to check the stored values.")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  if (denied)
    return (
      <main className="p-8">
        <a className="underline" href="/dashboard">
          Access changed. Return to dashboard
        </a>
      </main>
    )
  return (
    <main className="mx-auto max-w-5xl space-y-6 px-4 pb-32 pt-8 text-slate-900 sm:px-8">
      <header className="space-y-2">
        <p className="text-xs font-bold uppercase tracking-widest text-orange-800">Platform administration</p>
        <h1 className="text-3xl font-bold tracking-tight">Settings</h1>
        <p className="max-w-xl text-sm text-slate-600">
          Manage the name, contact and calendar used in platform reports. Institution clocks and academic records
          stay unchanged.
        </p>
      </header>
      <div className="grid gap-6 md:grid-cols-[12rem_minmax(0,1fr)]">
        <div className="flex flex-wrap gap-2 self-start md:flex-col">
          {(Object.keys(sections) as (keyof typeof sections)[]).map((label) => (
            <Button
              variant={label === active ? "default" : "outline"}
              className="min-h-10 justify-start"
              key={label}
              aria-pressed={label === active}
              disabled={!interactive || busy}
              onClick={() => setActive(label)}
            >
              {label}
            </Button>
          ))}
        </div>
        <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
          <h2 className="text-xl font-semibold">{active === "General" ? "Report preferences" : active}</h2>
          {active !== "General" ? (
            <>
              <p className="text-sm leading-6 text-slate-700">{sections[active]}</p>
              <p className="rounded-xl bg-orange-50 p-4 text-sm font-semibold text-orange-900">
                Changes require management approval.
              </p>
            </>
          ) : (
            <form onSubmit={submit} aria-busy={busy} className="space-y-5">
              <fieldset disabled={!interactive || busy} className="space-y-4 text-sm font-semibold">
                <label className="block">
                  Report name
                  <input
                    className={entry}
                    value={draft.name}
                    maxLength={100}
                    required
                    onChange={(e) => change({ name: e.target.value })}
                  />
                </label>
                <div>
                  <label className="block">
                    Support email
                    <input
                      type="email"
                      className={entry}
                      value={draft.support}
                      maxLength={254}
                      onChange={(e) => change({ support: e.target.value })}
                      aria-describedby="support-help"
                    />
                  </label>
                  <p id="support-help" className="mt-1 text-sm font-normal text-slate-600">
                    Optional contact for administrators. Saving a change sends no email.
                  </p>
                </div>
                <div>
                  <label htmlFor="report-zone">Reporting time zone</label>
                  <select
                    id="report-zone"
                    className={entry}
                    value={draft.zone}
                    onChange={(e) => change({ zone: e.target.value as Preferences["zone"] })}
                  >
                    {reportingZones.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone}
                      </option>
                    ))}
                  </select>
                </div>
              </fieldset>
              {hasChanges && !next.success && (
                <p role="alert" className="text-sm text-red-800">
                  Enter a report name and check the support address.
                </p>
              )}
              {error && (
                <p role="alert" className="text-sm font-semibold text-red-800">
                  {error}
                </p>
              )}
              {notice && (
                <p role="status" className="text-sm font-semibold text-emerald-800">
                  {notice}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={!interactive || !next.success || !hasChanges || busy}>
                  {busy ? "Working…" : "Save settings"}
                </Button>
                <Button
                  type="button"
                  disabled={!interactive || busy || !hasChanges}
                  variant="outline"
                  onClick={() => change(saved)}
                >
                  Discard changes
                </Button>
                <Button
                  type="button"
                  disabled={!interactive || busy}
                  variant="ghost"
                  onClick={() => void submit()}
                >
                  Reload settings
                </Button>
              </div>
            </form>
          )}
        </section>
      </div>
    </main>
  )
}
