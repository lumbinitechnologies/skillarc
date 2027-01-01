"use client"

import { useState, type ReactNode } from "react"
import Link from "next/link"
import { replacePreview } from "./preview-transition"
import { Building2, GraduationCap, Users, ShieldCheck, RefreshCw, Plus, ArrowUpRight, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { type Administrator, type Directory, type DirectoryView, featureLabels } from "./directory"
import { DirectoryEditor, type Editor } from "./directory-editor"
import { InvitationRecovery } from "./invitation-recovery"

const heading = {
  overview: "Platform overview",
  organizations: "Organizations",
  institutions: "Institutions",
  administrators: "Organization administrators",
  campuses: "Manage institutions",
}
const labels = {
  active: "Signed in",
  assigned: "Assigned",
  revoked: "Revoked",
  sent: "Invitation sent",
  failed: "Delivery failed",
  sending: "Sending invitation",
}
const field =
  "min-h-10 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-orange-700 sm:w-auto sm:max-w-xs"
const surface = "rounded-2xl border border-slate-200 bg-white shadow-sm"
const entered = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(new Date(/(Z|[+-]\d\d:\d\d)$/.test(value) ? value : value + "Z"))
    : "Not recorded"

function Registry({ columns, children }: { columns: string[]; children: ReactNode }) {
  return (
    <div className={surface + " overflow-x-auto"}>
      <table className="w-full text-left text-sm [&_td]:max-w-xs [&_td]:px-4 [&_td]:py-4 [&_td]:align-top [&_td]:[overflow-wrap:anywhere]">
        <thead className="bg-slate-50 text-xs font-bold uppercase tracking-wide text-slate-600">
          <tr>
            {columns.map((col) => (
              <th key={col} scope="col" className="px-4 py-3">
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200">{children}</tbody>
      </table>
    </div>
  )
}

type Preview = {
  role: "ORG_ADMIN" | "INSTITUTION_ADMIN"
  organization_id: string
  institution_id?: string
  user_id?: string
}

export default function DirectoryBoard({ initial, view }: { initial: Directory; view: DirectoryView }) {
  const [data, setData] = useState(initial)
  const [tab, setTab] = useState<"organizations" | "administrators">("organizations")
  const active = view === "overview" ? tab : view
  const [query, setQuery] = useState("")
  const [owner, setOwner] = useState("")
  const [kind, setKind] = useState("")
  const [status, setStatus] = useState("")
  const [edit, setEdit] = useState<Editor | null>(null)
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [denied, setDenied] = useState(false)
  const [trigger, setTrigger] = useState<HTMLElement | null>(null)
  const { organizations, campuses, administrators, totals } = data
  const local = data.role === "ORG_ADMIN"
  const group = organizations[0]
  const byId = new Map(organizations.map((org) => [org.id, org]))
  const queryText = query.trim().toLowerCase()
  const match = (...values: (string | null | undefined)[]) =>
    values.some((value) => value?.toLowerCase().includes(queryText)) || !queryText
  const listedGroups = organizations.filter((org) => match(org.name) && (!kind || org.org_type === kind))
  const listedSites = campuses.filter(
    (site) =>
      match(site.name, site.domain) &&
      (!owner || site.organization_id === owner) &&
      (!kind || byId.get(site.organization_id)?.org_type === kind),
  )
  const listedOfficers = administrators.filter(
    (user) =>
      match(user.name, user.email) &&
      (!owner || user.organization_id === owner) &&
      (!status || (status === "active" ? user.is_active : !user.is_active)),
  )
  const count =
    active === "organizations"
      ? listedGroups.length
      : active === "administrators"
        ? listedOfficers.length
        : listedSites.length
  const clear = () => {
    setOwner("")
    setQuery("")
    setKind("")
    setStatus("")
  }
  function open(editor: Editor) {
    setTrigger(document.activeElement instanceof HTMLElement ? document.activeElement : null)
    setError("")
    setNotice("")
    setEdit(editor)
  }
  async function refresh(message = "") {
    setBusy(true)
    setNotice(message)
    setError("")
    try {
      const response = await fetch("/api/administration", { cache: "no-store" })
      if (response.status === 401 || response.status === 403) {
        setDenied(true)
        return
      }
      if (!response.ok) throw new Error()
      const next: Directory = await response.json()
      if (next.role !== initial.role || (local && next.organizations[0]?.id !== group?.id)) {
        setDenied(true)
        return
      }
      setData(next)
      if (message) clear()
    } catch {
      setError(
        "The directory could not be refreshed. The list below may be out of date. Refresh before making another change.",
      )
    } finally {
      setBusy(false)
    }
  }
  async function preview(selection: Preview) {
    setBusy(true)
    try {
      const r = await fetch("/api/super-admin/impersonate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(selection),
      })
      if (!r.ok) throw new Error()
      replacePreview(true)
    } catch {
      setError("Unable to open this preview. Refresh to check current access.")
      setBusy(false)
    }
  }
  async function copyPortal(url: string) {
    try {
      await navigator.clipboard.writeText(new URL(url, window.location.origin).href)
      setNotice("Application link copied.")
    } catch {
      setNotice("Copy the application link directly from the link beside this button.")
    }
  }
  function officerState(user: Administrator) {
    return (
      <span
        className={
          "inline-flex rounded-full px-2.5 py-1 text-xs font-semibold " +
          (!user.is_active
            ? "bg-slate-100 text-slate-700"
            : user.delivery === "failed"
              ? "bg-orange-50 text-orange-900"
              : "bg-emerald-50 text-emerald-900")
        }
      >
        {user.is_active ? labels[user.delivery] : "Revoked"}
      </span>
    )
  }
  function officerActions(user: Administrator) {
    return user.is_active && user.organization_id ? (
      <div className="flex flex-wrap gap-2">
        {(user.delivery === "failed" || user.delivery === "sent") && (
          <Button variant="outline" onClick={() => open({ action: "resend", current: user })}>
            Resend invitation
          </Button>
        )}
        {!local && (
          <Button
            variant="outline"
            onClick={() =>
              void preview({ role: "ORG_ADMIN", organization_id: user.organization_id!, user_id: user.id })
            }
          >
            Preview access
          </Button>
        )}
        <Button variant="destructive" onClick={() => open({ action: "revoke", current: user })}>
          Revoke access
        </Button>
      </div>
    ) : null
  }
  if (denied)
    return (
      <main className="mx-auto max-w-3xl p-8">
        <h1 className="text-xl font-bold">Directory access has changed</h1>
        <a href="/dashboard" className="underline">
          Return to dashboard
        </a>
      </main>
    )
  const counts = local
    ? ([
        ["Institutions", campuses.length, Building2],
        ["Teaching staff", totals.faculty, GraduationCap],
        ["Students", totals.students, Users],
        ["Active administrators", administrators.filter((u) => u.is_active).length, ShieldCheck],
      ] as const)
    : ([
        ["Organizations", organizations.length, Building2],
        ["Institutions", campuses.length, GraduationCap],
        ["User accounts", totals.users, Users],
        ["Active organization admins", administrators.filter((u) => u.is_active).length, ShieldCheck],
      ] as const)
  const searchHint =
    active === "administrators"
      ? "Search name or email"
      : active === "organizations"
        ? "Search organizations"
        : "Search name or code"
  return (
    <main className="mx-auto w-full min-w-0 max-w-7xl space-y-6 px-4 pb-32 pt-7 text-slate-800 sm:px-7">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-2 text-xs font-bold uppercase tracking-widest text-orange-800">
            {local ? group?.name : "Platform administration"}
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-slate-950">{heading[view]}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy} onClick={() => void refresh()}>
            <RefreshCw />
            Refresh directory
          </Button>
          {!error && (
            <Button
              className="h-auto min-h-9 whitespace-normal bg-slate-900 font-semibold text-white hover:bg-slate-800"
              disabled={busy || (active !== "organizations" && !organizations.length)}
              onClick={() =>
                open(
                  active === "organizations"
                    ? { action: "organization" }
                    : active === "administrators"
                      ? { action: "invite" }
                      : { action: "campus" },
                )
              }
            >
              <Plus />
              {active === "organizations"
                ? "Create organization"
                : active === "administrators"
                  ? "Invite organization administrator"
                  : "Create institution"}
            </Button>
          )}
        </div>
      </header>
      {(view === "administrators" || view === "campuses" || (view === "overview" && active === "administrators")) && <InvitationRecovery refresh={refresh} />}
      {notice && (
        <p role="status" className="rounded-xl bg-white px-4 py-3 font-medium">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl border border-orange-200 bg-orange-50 p-4 text-orange-950">
          {error}
        </p>
      )}
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {counts.map(([title, total, Icon]) => (
          <div key={title} className={surface + " p-4"}>
            <dt className="flex items-center justify-between gap-2 text-sm font-semibold text-slate-600">
              {title}
              <Icon size={18} className="shrink-0 text-orange-700" />
            </dt>
            <dd className="mt-3 text-3xl font-bold tracking-tight text-slate-950">{total}</dd>
          </div>
        ))}
      </dl>
      {view === "overview" && (
        <div className="flex flex-wrap gap-2">
          {(["organizations", "administrators"] as const).map((tabName) => (
            <Button
              key={tabName}
              variant={tab === tabName ? "default" : "outline"}
              aria-pressed={tab === tabName}
              onClick={() => {
                setTab(tabName)
                clear()
              }}
            >
              {heading[tabName]}
            </Button>
          ))}
          <Button asChild variant="outline">
            <Link href="/dashboard/super-admin/institutions">
              View institutions
              <ArrowUpRight />
            </Link>
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <label className="relative min-w-0 grow">
          <span className="sr-only">{searchHint}</span>
          <Search size={16} className="absolute left-3 top-3 text-slate-500" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchHint}
            className={field + " pl-10 sm:w-full sm:max-w-none"}
          />
        </label>
        {(active === "institutions" || active === "administrators") && (
          <select
            className={field}
            aria-label="Filter by organization"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
          >
            <option value="">All organizations</option>
            {organizations.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
        )}
        {(active === "institutions" || active === "organizations") && (
          <select
            className={field}
            aria-label="Filter by type"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
          >
            <option value="">All types</option>
            <option value="college">College</option>
            <option value="school">School</option>
          </select>
        )}
        {active === "administrators" && (
          <select
            className={field}
            aria-label="Filter by access"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">Any access</option>
            <option value="active">Active</option>
            <option value="revoked">Revoked</option>
          </select>
        )}
        {(query || owner || kind || status) && (
          <Button variant="outline" onClick={clear}>
            Clear filters
          </Button>
        )}
        <span className="text-sm text-slate-600">
          {count} {count === 1 ? "record" : "records"}
        </span>
      </div>
      <fieldset disabled={busy || !!error} className="min-w-0" aria-busy={busy}>
        {!count ? (
          <div className={surface + " p-7 text-center"}>
            <h2 className="font-bold">
              {query || owner || kind || status ? "No matching records" : "No records yet"}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              {query || owner || kind || status
                ? "Change the search or clear the filters."
                : !organizations.length && !local
                  ? "Create an organization to get started."
                  : "Use the action above to add the first record."}
            </p>
          </div>
        ) : null}
        {count > 0 && active === "campuses" && (
          <section className="grid gap-4">
            {listedSites.map((campus) => {
              const people = administrators.filter((user) => user.institution_id === campus.id)
              return (
                <article
                  key={campus.id}
                  aria-label={campus.name ?? campus.id}
                  className={surface + " overflow-hidden"}
                >
                  <header className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 px-5 py-4">
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <h2 className="text-lg font-bold tracking-tight text-slate-900">
                        {campus.name || "Unnamed institution"}
                      </h2>
                      <p className="text-sm text-slate-600">
                        {campus.domain || "No domain"} ·{" "}
                        {campus.academic_time_zone || "Academic time zone not set"}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" onClick={() => open({ action: "campus", current: campus })}>
                        Edit institution
                      </Button>
                      <Button onClick={() => open({ action: "invite", site: campus })}>
                        Invite administrator
                      </Button>
                    </div>
                  </header>
                  <div className="px-5 py-4">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Institution administrators
                    </h3>
                    {!people.length ? (
                      <p className="mt-3 text-sm text-slate-600">No administrators assigned.</p>
                    ) : (
                      <ul className="divide-y divide-slate-100">
                        {people.map((person) => (
                          <li key={person.id} className="flex flex-wrap items-center gap-3 py-3">
                            <div className="min-w-0 grow text-sm [overflow-wrap:anywhere]">
                              <p className="font-semibold">{person.name}</p>
                              <p className="text-slate-600">{person.email}</p>
                            </div>
                            {officerState(person)}
                            {officerActions(person)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </article>
              )
            })}
          </section>
        )}
        {count > 0 && active === "organizations" && (
          <Registry columns={["Organization", "Institutions", "Administrators", "Modules", "Actions"]}>
            {listedGroups.map((org) => (
              <tr key={org.id}>
                <td>
                  <p className="font-bold text-slate-900">{org.name}</p>
                  <div className="mt-1 text-xs capitalize text-slate-600">
                    {org.org_type} · {entered(org.created_at)}
                  </div>
                </td>
                <td>{campuses.filter((c) => c.organization_id === org.id).length}</td>
                <td>{administrators.filter((u) => u.organization_id === org.id && u.is_active).length} active</td>
                <td>
                  {org.features?.length ? (
                    <details>
                      <summary className="cursor-pointer font-semibold">{org.features.length} enabled</summary>
                      <ul className="mt-2 space-y-1 text-xs">
                        {org.features.map((key, i) => (
                          <li key={key + i}>
                            {Object.hasOwn(featureLabels, key)
                              ? featureLabels[key as keyof typeof featureLabels]
                              : "Custom module"}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : (
                    "None"
                  )}
                </td>
                <td>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={() => open({ action: "organization", current: org })}>
                      Edit organization
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => void preview({ role: "ORG_ADMIN", organization_id: org.id })}
                    >
                      Preview organization
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </Registry>
        )}
        {count > 0 && active === "institutions" && (
          <Registry columns={["Institution", "Organization", "Users", "Details", "Actions"]}>
            {listedSites.map((campus) => {
              const org = byId.get(campus.organization_id)
              const path = "/apply/" + campus.id
              return (
                <tr key={campus.id}>
                  <td>
                    <p className="font-bold">{campus.name || "Unnamed institution"}</p>
                    <p className="mt-1 text-xs text-slate-600">{campus.domain || "No domain"}</p>
                  </td>
                  <td>
                    {org?.name}
                    <p className="mt-1 text-xs capitalize text-slate-600">{org?.org_type}</p>
                  </td>
                  <td>{campus.user_count}</td>
                  <td>
                    <details>
                      <summary className="cursor-pointer font-semibold">Institution details</summary>
                      <div className="mt-3 space-y-2 text-xs">
                        <p>Created · {entered(campus.created_at)}</p>
                        <p>{campus.academic_time_zone || "Academic time zone not set"}</p>
                        {org?.features?.includes("admissions_workflow") ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              className="font-semibold text-orange-800 underline"
                              prefetch={false}
                              href={path}
                            >
                              Application portal
                            </Link>
                            <Button variant="outline" onClick={() => void copyPortal(path)}>
                              Copy link
                            </Button>
                          </div>
                        ) : (
                          <p>Admissions are disabled.</p>
                        )}
                      </div>
                    </details>
                  </td>
                  <td>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" onClick={() => open({ action: "campus", current: campus })}>
                        Edit institution
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() =>
                          void preview({
                            role: "INSTITUTION_ADMIN",
                            institution_id: campus.id,
                            organization_id: campus.organization_id,
                          })
                        }
                      >
                        Preview institution
                      </Button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </Registry>
        )}
        {count > 0 && active === "administrators" && (
          <Registry columns={["Administrator", "Organization", "Access", "Actions"]}>
            {listedOfficers.map((person) => (
              <tr key={person.id}>
                <td>
                  <p className="font-bold">{person.name}</p>
                  <p className="mt-1 text-slate-600">{person.email}</p>
                </td>
                <td>{byId.get(person.organization_id ?? "")?.name || "Unassigned"}</td>
                <td>
                  {officerState(person)}
                  <p className="mt-2 text-xs text-slate-500">{entered(person.created_at)}</p>
                </td>
                <td>{officerActions(person)}</td>
              </tr>
            ))}
          </Registry>
        )}
      </fieldset>
      {edit && (
        <DirectoryEditor
          edit={edit}
          data={data}
          trigger={trigger}
          close={() => setEdit(null)}
          refresh={refresh}
        />
      )}
    </main>
  )
}
