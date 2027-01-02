"use client"

import { useInteractive } from "@/lib/use-interactive"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog"
import type { Activity, Measure, Report } from "./reporting"
import { readable } from "./reporting"

function localTime(value: string, zone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    second: "2-digit",
    timeZoneName: "shortOffset",
  }).format(new Date(value))
}
const table =
  "w-full text-left text-sm [&_td]:px-4 [&_td]:py-3 [&_td]:align-top [&_th]:bg-slate-50 [&_th]:px-4 [&_th]:py-3 [&_th]:font-semibold [&_th]:text-slate-600 [&_tbody]:divide-y [&_tbody]:divide-slate-200"
const card = "rounded-2xl border border-slate-200 bg-white shadow-sm"
const measures = { users: "Accounts", organizations: "Organizations", campuses: "Institutions" }
function Metric({ name, value }: { name: string; value: number }) {
  return (
    <div role="group" aria-label={name} className={card + " p-4"}>
      <p className="text-sm font-medium text-slate-600">{name}</p>
      <p className="mt-1 text-3xl font-bold tabular-nums tracking-tight">{value}</p>
    </div>
  )
}
export function AuditList({ records, zone }: { records: Activity[]; zone: string }) {
  const interactive = useInteractive()
  if (!records.length)
    return <p className={card + " p-6 text-sm text-slate-600"}>No recorded activity matches these filters.</p>
  return (
    <div className={card + " overflow-x-auto"}>
      <table className={table}>
        <thead>
          <tr>
            {["Activity", "Actor", "Local time", "Status", "Details"].map((label) => (
              <th key={label} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {records.map((row) => (
            <tr key={row.id}>
              <td className="font-medium">{readable(row.action)}</td>
              <td>
                <p>{row.actorName || (row.actor ? "Name unavailable" : "No account recorded")}</p>
                <p className="text-xs text-slate-500">{row.role ? readable(row.role) : "Role not recorded"}</p>
              </td>
              <td className="tabular-nums">
                <time dateTime={row.at}>{localTime(row.at, zone)}</time>
              </td>
              <td>{readable(row.status)}</td>
              <td>
                <Dialog>
                  <DialogTrigger asChild>
                    <Button variant="outline" disabled={!interactive}>
                      View record
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-lg">
                    <DialogTitle>Activity record</DialogTitle>
                    <DialogDescription>
                      {readable(row.action)} · {localTime(row.at, zone)}
                    </DialogDescription>
                    <dl className="grid gap-3 text-sm">
                      {[
                        ["Record", row.id],
                        ["Actor", row.actor],
                        ["Name on current profile", row.actorName],
                        ["Role at the time", row.role && readable(row.role)],
                        ["Record type", readable(row.entity)],
                        ["Target", row.target],
                        ["Organization", row.organization],
                        ["Institution", row.campus],
                      ].map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-xs font-medium text-slate-500">{label}</dt>
                          <dd className="mt-1 [overflow-wrap:anywhere]">{value || "Not recorded"}</dd>
                        </div>
                      ))}
                    </dl>
                  </DialogContent>
                </Dialog>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function AnalyticsPanel({ data, zone }: { data: NonNullable<Report["analytics"]>; zone: string }) {
  const interactive = useInteractive()
  const [metric, setMetric] = useState<Measure>("users")
  const max = Math.max(1, ...data.days.map((d) => d[metric]))
  const unknown = data.undated.users + data.undated.campuses + data.undated.organizations
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="text-lg font-bold">Current directory</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Metric name="Current accounts" value={data.current.users} />
          <Metric name="Active administrators" value={data.current.activeAdmins} />
          <Metric name="Current institutions" value={data.current.campuses} />
          <Metric name="Current organizations" value={data.current.organizations} />
        </div>
        <p className="text-sm text-slate-600">
          Counts include inactive accounts. Active administrators have current access. The selected dates apply to
          additions and activity.
        </p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-bold">New records</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <Metric name="New accounts" value={data.added.users} />
          <Metric name="New organizations" value={data.added.organizations} />
          <Metric name="New institutions" value={data.added.campuses} />
        </div>
        {!!unknown && (
          <p className="text-sm leading-6 text-slate-600">
            Missing creation dates exclude {data.undated.users} accounts, {data.undated.organizations}{" "}
            organizations and {data.undated.campuses} institutions from the trend.
          </p>
        )}
        <div role="group" aria-label="Daily additions" className={card + " space-y-4 p-4 sm:p-6"}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-semibold">Daily additions</h3>
              <p className="text-sm text-slate-600">
                {data.added[metric]} in range · {data.days.length} {data.days.length === 1 ? "day" : "days"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {(Object.keys(measures) as Measure[]).map((key) => (
                <Button
                  key={key}
                  disabled={!interactive}
                  aria-pressed={metric === key}
                  variant={metric === key ? "default" : "outline"}
                  onClick={() => setMetric(key)}
                >
                  {measures[key]}
                </Button>
              ))}
            </div>
          </div>
          {data.added[metric] === 0 ? (
            <p className="py-6 text-center text-slate-600">No additions in this period.</p>
          ) : (
            <div aria-hidden="true">
              <div className="flex h-40 items-end gap-px border-b border-slate-300 bg-[linear-gradient(#e2e8f0_1px,transparent_1px)] bg-[length:100%_25%]">
                {data.days.map((d) => (
                  <div
                    key={d.day}
                    className="min-w-0 flex-1 rounded-t-sm bg-[#b45121]"
                    title={d.day + " · " + d[metric]}
                    style={{ height: d[metric] ? "max(2px, " + (100 * d[metric]) / max + "%)" : 0 }}
                  />
                ))}
              </div>
              <div className="mt-1 flex justify-between text-xs text-slate-600">
                <span>{data.days[0]?.day}</span>
                <span>{data.days.at(-1)?.day}</span>
              </div>
            </div>
          )}
          <details>
            <summary className="cursor-pointer font-semibold text-slate-700">Daily figures</summary>
            <div className="mt-2 max-h-72 overflow-auto">
              <table className={table}>
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col">{measures[metric]}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.days.map((d) => (
                    <tr key={d.day}>
                      <td>{d.day}</td>
                      <td>{d[metric]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-bold">Accounts by organization</h2>
        <div className={card + " overflow-x-auto"}>
          <table className={table}>
            <thead>
              <tr>
                <th scope="col">Organization</th>
                <th scope="col">Institutions</th>
                <th scope="col">Accounts</th>
                <th scope="col">Academic roles</th>
              </tr>
            </thead>
            <tbody>
              {data.organizations.map((group) => (
                <tr key={group.id}>
                  <td className="font-semibold">{group.name}</td>
                  <td>{group.campuses}</td>
                  <td>{group.users}</td>
                  <td>
                    {group.faculty} teaching · {group.students} students
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.organizations.length && <p className="p-4">No organizations in this directory.</p>}
        </div>
        <p className="text-xs leading-5 text-slate-600">
          Teaching includes faculty, department heads and program heads. Platform accounts without an organization
          appear only in overall totals.
        </p>
      </section>
      <section className="space-y-3">
        <h2 className="text-lg font-bold">Recent activity</h2>
        <AuditList records={data.recent} zone={zone} />
      </section>
    </div>
  )
}
