"use client"

import { useState } from "react"
import { Button, Card, Input } from "@/components/placements-ui"
import { getPrivateStorageHref, makePrivateStorageReference } from "@/lib/private-storage"
import type { Drive, PlacementApplication, PlacementDashboardData } from "@/lib/dashboard-read-model-types"
import { websiteValid, type BoardActions } from "./board-actions"

const rowStyle = "grid gap-3 rounded-2xl border border-slate-200 bg-white p-5 [overflow-wrap:anywhere]"
const actions = "flex flex-wrap items-center gap-2"
const link = "font-semibold text-[#214F85] underline underline-offset-4"
const pathTo = (path: string) => getPrivateStorageHref(makePrivateStorageReference("resumes", path), "resumes")!
const searchable = (query: string, ...fields: (string | null)[]) =>
  fields.join(" ").toLowerCase().includes(query.toLowerCase().trim())
const canManage = ({ role }: PlacementDashboardData) => ["SUPER_ADMIN", "ORG_ADMIN", "INSTITUTION_ADMIN"].includes(role)

function Resume({ model }: { model: BoardActions }) {
  const { data: { profile }, busy, run, edit } = model
  if (!profile) return null
  return <Card className="grid gap-3 [overflow-wrap:anywhere]">
    <h2 className="text-lg font-bold">Your private résumé</h2>
    <p>Only you and the Institution Admin handling your application can open the submitted file.
      Replacing your résumé only changes future applications.</p>
    {profile.id && profile.path && <div className={actions}>
      <a className={link} href={pathTo(profile.path)}>Download {profile.name}</a>
      <Button variant="secondary" disabled={busy} onClick={() => edit({
        kind: "confirm", title: "Remove current résumé", button: "Confirm removal",
        description: "Remove " + profile.name + " from your profile? Existing applications keep the version you submitted.",
        change: { action: "remove-resume", document: profile.id!, version: profile.revision },
      })}>Remove résumé</Button>
    </div>}
    <div>
      <label className="grid gap-2 font-semibold">Choose résumé
        <input type="file" disabled={busy} accept=".pdf,.doc,.docx" aria-describedby="file-hint"
          className="w-full min-w-0 max-w-md rounded-xl border p-2 text-sm file:mr-3 file:rounded-lg file:bg-orange-50 file:p-2 file:text-[#214F85]"
          onChange={event => {
            const file = event.target.files?.[0]
            if (!file) return
            const form = new FormData()
            form.set("file", file)
            form.set("revision", String(profile.revision))
            event.target.value = ""
            void run(form)
          }} />
      </label>
      <p className="mt-1 text-xs" id="file-hint">Selecting a PDF or Word file uploads it immediately. Maximum 15 MiB.</p>
    </div>
  </Card>
}

function Application({ model, item }: { model: BoardActions; item: PlacementApplication }) {
  const { edit, busy, run } = model
  const status = item.status
  const change = { application: item.id, version: item.revision }
  const pending = status === "APPLIED" || status === "SHORTLISTED"
  return <div className={actions}>
    <strong>{status ? status.slice(0, 1) + status.slice(1).toLowerCase() : "Status unavailable"}</strong>
    {item.candidate && <span>{item.candidate}</span>}
    {item.document && <a className={link} href={pathTo(item.document.path)} title={item.document.name}>Submitted résumé</a>}
    {item.handling === "applicant" && pending &&
      <Button variant="secondary" disabled={busy} onClick={() => edit({
        kind: "confirm", title: "Withdraw application", button: "Confirm withdrawal",
        description: "Withdraw from " + item.title + "? Your record stays in your history. You cannot apply again for this drive.",
        change: { ...change, action: "withdraw" },
      })}>Withdraw application</Button>}
    {item.handling === "available" &&
      <Button disabled={busy} onClick={() => void run({ ...change, action: "claim" })}>Take for review</Button>}
    {item.handling === "other" && <span>Another administrator is handling this application.</span>}
    {item.handling === "unavailable" && <span>Unavailable for review</span>}
    {item.handling === "mine" && <>
      {!item.document && <span>No submitted file available</span>}
      <Button disabled={busy} variant="secondary" onClick={() => void run({ ...change, action: "release" })}>Release review</Button>
    </>}
  </div>
}

export function Applications({ model }: { model: BoardActions }) {
  const { data } = model
  const [query, setQuery] = useState("")
  const records = data.applications.filter(item => searchable(query, item.title, item.company_name, item.candidate, item.status))
  return <section className="grid gap-4">
    <h2 className="text-lg font-bold">{data.profile ? "Your applications" : "Campus applications"}</h2>
    {!data.profile && <p>Take an application for review to see the applicant and their submitted file. Release it to return it to the queue.</p>}
    <label>Search applications<Input type="search" value={query} onChange={e => setQuery(e.target.value)} /></label>
    {!records.length && <p>{query ? "No matching applications." : "No applications yet."}</p>}
    {records.map(item => <article key={item.id} className={rowStyle}>
      <h3 className="font-bold">{item.title} · {item.company_name}</h3>
      <Application item={item} model={model} />
    </article>)}
  </section>
}

function DriveActions({ model, listing }: { model: BoardActions; listing: Drive }) {
  const { data, busy, edit, run } = model
  const { id, revision, archived, deadline, closed, today } = listing
  const ref = { id, version: revision }
  if (canManage(data)) return <div className={actions}>
    <Button variant="secondary" disabled={busy || archived} onClick={() => edit({ kind: "drive", record: listing })}>Edit drive</Button>
    {closed ?
      <Button disabled={busy || archived || !deadline || !today || deadline <= today}
        onClick={() => void run({ ...ref, action: "reopen" })}>Reopen drive</Button> :
      <Button disabled={busy} variant="secondary" onClick={() => edit({
        kind: "confirm", title: "Close drive", button: "Confirm closure",
        description: "Stop new applications for " + listing.title + "? Existing applications stay on file.",
        change: { ...ref, action: "close" },
      })}>Close drive</Button>}
  </div>
  const current = data.profile
  if (!current) return null
  const records = data.applications.filter(item => item.post === id)
  if (records.length) return <>{records.map(item => <Application key={item.id} item={item} model={model} />)}</>
  if (!listing.open) return null
  return <div className={actions}>
    <Button disabled={busy || !current.id} onClick={() => edit({
      kind: "confirm", title: "Submit application", button: "Submit application",
      description: "Apply for " + listing.title + " at " + listing.company_name + " with " + current.name +
        "? The campus administrator handling this application will be able to view this version.",
      change: { action: "apply", post: id, version: revision, document: current.id! },
    })}>Apply</Button>
    {!current.id && <span>Upload your résumé to apply.</span>}
  </div>
}

export function Drives({ model }: { model: BoardActions }) {
  const { data, edit, busy } = model
  const [query, setQuery] = useState("")
  const visible = data.drives.filter(item => searchable(query, item.company_name, item.title, item.campus))
  const partners = new Map<string, Drive[]>()
  for (const item of visible) {
    const list = partners.get(item.company_id)
    if (list) list.push(item)
    else partners.set(item.company_id, [item])
  }
  const eligible = data.companies.some(company => !company.archived)
  return <section className="grid gap-4">
    <Resume model={model} />
    <div className="flex flex-wrap items-end gap-3">
      <label className="min-w-0 flex-1">Search drives<Input type="search" value={query} onChange={e => setQuery(e.target.value)} /></label>
      {canManage(data) && <>
        <Button disabled={busy || !eligible} onClick={() => edit({ kind: "drive" })}>Register Drive</Button>
        {!eligible && <p>Register or restore a company first.</p>}
      </>}
    </div>
    {!visible.length && <p>{query ? "No matching drives." : "No drives listed yet."}</p>}
    {Array.from(partners, ([key, drives]) => <section key={key} className="space-y-2">
      <h2 className="text-lg font-bold">{drives[0].company_name}</h2>
      {drives.map(item => <article key={item.id} className={rowStyle}>
        <div>
          <p className="text-xs text-slate-600">{item.company_name} · {item.campus}</p>
          <h3 className="text-base font-bold">{item.title}</h3>
        </div>
        {item.description && <p className="whitespace-pre-line">{item.description}</p>}
        <p>
          <span className={item.open ? "font-bold text-emerald-800" : "font-bold text-slate-600"}>
            {item.open ? "Accepting applications" : item.closed ? "Closed" : item.archived ? "Company archived" :
              !item.deadline || !item.today ? "Dates pending" : "Deadline passed"}
          </span>
          {item.deadline && <span> · Apply before <time dateTime={item.deadline}>{item.deadline}</time> in campus time</span>}
        </p>
        <DriveActions model={model} listing={item} />
      </article>)}
    </section>)}
  </section>
}

export function Companies({ model }: { model: BoardActions }) {
  const { data, edit, busy, run } = model
  const [query, setQuery] = useState("")
  const visible = data.companies.filter(item => searchable(query, item.name, item.description))
  return <section className="grid gap-4">
    <div className="flex flex-wrap items-end gap-3">
      <label className="min-w-0 flex-1">Search companies<Input type="search" value={query} onChange={e => setQuery(e.target.value)} /></label>
      {canManage(data) && <Button disabled={busy} onClick={() => edit({ kind: "company" })}>Register company</Button>}
    </div>
    {!visible.length && <p>{query ? "No matching companies." : "No companies registered."}</p>}
    {visible.map(company => {
      const change = { id: company.id, campus: company.institution_id, version: company.revision }
      return <article key={company.id} className={rowStyle}>
        <h2 className="text-lg font-bold">{company.name}{company.archived && " · Archived"}</h2>
        <p>{data.campuses.find(item => item.id === company.institution_id)?.name}</p>
        {company.description && <p className="whitespace-pre-line">{company.description}</p>}
        {company.website && websiteValid(company.website) &&
          <a href={company.website} className={link} rel="noopener noreferrer" target="_blank">{company.website}</a>}
        {canManage(data) && <div className={actions}>
          <Button disabled={busy} variant="secondary" onClick={() => edit({ kind: "company", record: company })}>Edit company</Button>
          {company.archived ?
            <Button disabled={busy} onClick={() => void run({ ...change, action: "restore" })}>Restore company</Button> :
            <Button disabled={busy} variant="secondary" onClick={() => edit({
              kind: "confirm", title: "Archive company", button: "Confirm archive",
              description: "Hide " + company.name + " from new applicants? Existing records will be retained.",
              change: { ...change, action: "archive" },
            })}>Archive company</Button>}
        </div>}
      </article>
    })}
  </section>
}
