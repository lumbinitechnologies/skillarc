"use client"

import { useInteractive } from "@/lib/use-interactive"

import { useRef, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { eventTypes, readable, recordedStates, reportQuery, reportRoles, type Report } from "./reporting"
import { AnalyticsPanel, AuditList } from "./report-widgets"

const field =
  "block min-h-10 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2.5 py-1 text-sm font-normal text-slate-900 focus-visible:outline-2 focus-visible:outline-orange-700"
const blank = { organization: "", campus: "", search: "", role: "", entity: "", status: "" }
type Fields = typeof blank & { from: string; to: string }
function build(fields: Fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => !!v))
}

export default function ReportingWorkspace({ view, initial }: { view: "analytics" | "audit"; initial: Report }) {
  const [report, setReport] = useState(initial)
  const [editing, setEditing] = useState<Fields>({ ...blank, ...initial.period })
  const [selected, setSelected] = useState(editing)
  const [page, setPage] = useState(1)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const interactive = useInteractive()
  const [denied, setDenied] = useState(false)
  const lock = useRef(false)
  const { settings, organizations, campuses, analytics, audit } = report
  const changed = Object.keys(editing).some((k) => editing[k as keyof Fields] !== selected[k as keyof Fields])
  const title = view === "analytics" ? "Analytics" : "Audit logs"
  const matches = campuses.filter((c) => c.organization === editing.organization)
  function change(values: Partial<Fields>) {
    setEditing((current) => ({ ...current, ...values }))
    setError("")
  }
  async function load(values: Fields, number = 1, days?: number) {
    if (lock.current) return
    const filters = build(values)
    if (days) {
      delete filters.from
      delete filters.to
      filters.days = String(days)
    }
    if (view === "audit") filters.page = String(number)
    const args = reportQuery.safeParse({ view, ...filters })
    if (!args.success) {
      setError("Choose a valid date range of up to 366 days and check the filters.")
      return
    }
    lock.current = true
    setBusy(true)
    setError("")
    try {
      const response = await fetch("/api/super-admin/reports?" + new URLSearchParams({ view, ...filters }), {
        cache: "no-store",
      })
      if (response.status === 401 || response.status === 403) {
        setDenied(true)
        return
      }
      if (!response.ok) throw new Error()
      const next: Report = await response.json()
      if (!next[view]) throw new Error()
      const applied = { ...values, ...next.period }
      setReport(next)
      setSelected(applied)
      setEditing(applied)
      setPage(number)
    } catch {
      setError("Unable to refresh this report. Check the filters and try again. Earlier results are still shown.")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  function apply(event: FormEvent) {
    event.preventDefault()
    void load(editing)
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
    <main className="mx-auto w-full min-w-0 max-w-7xl space-y-6 px-4 pb-32 pt-8 text-slate-900 sm:px-8">
      <header className="space-y-2">
        <p className="text-xs font-bold uppercase tracking-widest text-orange-800">{settings.name}</p>
        <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
        <p className="max-w-3xl text-sm leading-6 text-slate-600">
          {view === "analytics"
            ? "Compare current membership and new records across the platform or within a single organization."
            : "Only recorded actions appear here. A recorded entry does not establish success or failure. Older records can lack scope or role information."}
        </p>
      </header>
      <form
        onSubmit={apply}
        className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
      >
        <fieldset
          disabled={!interactive || busy}
          className="grid min-w-0 gap-3 text-sm font-semibold [&_div]:min-w-0 [&_label]:mb-1.5 [&_label]:block sm:grid-cols-2 xl:grid-cols-4"
        >
          <div>
            <label htmlFor="report-owner">Organization</label>
            <select
              className={field}
              id="report-owner"
              value={editing.organization}
              onChange={(e) => change({ organization: e.target.value, campus: "" })}
            >
              <option value="">All organizations</option>
              {organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="report-site">Institution</label>
            <select
              className={field}
              id="report-site"
              value={editing.campus}
              disabled={!editing.organization}
              onChange={(e) => change({ campus: e.target.value })}
            >
              <option value="">All institutions</option>
              {matches.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name || "Unnamed institution"}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="report-start">From date</label>
            <input
              className={field}
              type="date"
              id="report-start"
              required
              value={editing.from}
              onChange={(e) => change({ from: e.target.value })}
            />
          </div>
          <div>
            <label htmlFor="report-end">Through date</label>
            <input
              className={field}
              type="date"
              id="report-end"
              required
              value={editing.to}
              onChange={(e) => change({ to: e.target.value })}
            />
          </div>
          {view === "audit" && (
            <>
              <div>
                <label htmlFor="record-search">Search activity</label>
                <input
                  className={field}
                  id="record-search"
                  type="search"
                  value={editing.search}
                  maxLength={100}
                  placeholder="Action, name or ID"
                  onChange={(e) => change({ search: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="actor-role">Actor role</label>
                <select
                  className={field}
                  id="actor-role"
                  value={editing.role}
                  onChange={(e) => change({ role: e.target.value })}
                >
                  <option value="">All roles</option>
                  {reportRoles.map((r) => (
                    <option key={r} value={r}>
                      {readable(r)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="record-kind">Record type</label>
                <select
                  className={field}
                  id="record-kind"
                  value={editing.entity}
                  onChange={(e) => change({ entity: e.target.value })}
                >
                  <option value="">All types</option>
                  {eventTypes.map((t) => (
                    <option key={t} value={t}>
                      {readable(t)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="record-state">Status</label>
                <select
                  className={field}
                  id="record-state"
                  value={editing.status}
                  onChange={(e) => change({ status: e.target.value })}
                >
                  <option value="">All statuses</option>
                  {recordedStates.map((s) => (
                    <option key={s} value={s}>
                      {readable(s)}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!interactive || busy} type="submit">
            Apply filters
          </Button>
          <Button
            disabled={!interactive || busy}
            type="button"
            variant="outline"
            onClick={() => void load({ ...blank, ...report.period }, 1, 30)}
          >
            Reset filters
          </Button>
          {[7, 30, 90].map((days) => (
            <Button
              key={days}
              disabled={!interactive || busy}
              type="button"
              variant="ghost"
              onClick={() => void load(editing, 1, days)}
            >
              Last {days} days
            </Button>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-sm font-semibold text-red-800">
            {error}
          </p>
        )}
      </form>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600" role="status">
        <strong>{organizations.find((o) => o.id === selected.organization)?.name || "All organizations"}</strong>
        {selected.campus && <span>· {campuses.find((c) => c.id === selected.campus)?.name}</span>}
        <span>
          {report.period.from} to {report.period.to}
        </span>
        <span>{settings.zone}</span>
        {busy ? <span>Updating report…</span> : changed && <span>Changes to filters have not been applied.</span>}
      </div>
      <div aria-busy={busy} className="space-y-4">
        {analytics && <AnalyticsPanel data={analytics} zone={settings.zone} />}
        {audit && (
          <>
            <p className="text-sm font-semibold">
              {audit.total} {audit.total === 1 ? "record" : "records"}
            </p>
            <AuditList records={audit.rows} zone={settings.zone} />
            {audit.total > 20 && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  disabled={!interactive || busy || changed || page === 1}
                  variant="outline"
                  onClick={() => void load(selected, page - 1)}
                >
                  Previous page
                </Button>
                <span>
                  Page {page} of {Math.ceil(audit.total / 20)}
                </span>
                <Button
                  disabled={!interactive || busy || changed || page * 20 >= audit.total}
                  variant="outline"
                  onClick={() => void load(selected, page + 1)}
                >
                  Next page
                </Button>
              </div>
            )}
          </>
        )}
      </div>
      {settings.support && (
        <footer className="flex flex-wrap gap-2 border-t border-slate-200 pt-4 text-sm text-slate-600">
          <span>Report support</span>
          <span className="[overflow-wrap:anywhere]">{settings.support}</span>
        </footer>
      )}
    </main>
  )
}
