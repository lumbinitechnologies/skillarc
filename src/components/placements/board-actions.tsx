"use client"

import { useRef, useState } from "react"
import { Button, Input, Select } from "@/components/placements-ui"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import type { Drive, PlacementDashboardData, Recruiter } from "@/lib/dashboard-read-model-types"

type Change = { action: string; [key: string]: string | number | undefined }
type Confirmation = { kind: "confirm"; title: string; description: string; button: string; change: Change }
type Editor = { kind: "company"; record?: Recruiter } | { kind: "drive"; record?: Drive } | Confirmation
const endpoint = "/api/dashboard/placements"
const unavailable = "Placements are unavailable at this institution."

export function useBoard(seed?: PlacementDashboardData | null) {
  const [data, setData] = useState(seed)
  const [editor, setEditor] = useState<Editor>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const lock = useRef(false)
  const retry = useRef<{ params: string; id: string } | null>(null)
  const origin = useRef<HTMLElement | null>(null)

  function edit(next?: Editor) {
    if (lock.current) return
    if (next && document.activeElement instanceof HTMLElement) origin.current = document.activeElement
    setEditor(next)
    setError("")
    setNotice("")
  }

  async function run(change?: Change | FormData) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError("")
    setNotice("")
    let saved = false
    try {
      if (change) {
        let response: Response
        if (change instanceof FormData) {
          response = await fetch("/api/storage/resumes", { method: "POST", body: change })
        } else {
          const params = JSON.stringify(change)
          if (retry.current?.params !== params) retry.current = { params, id: crypto.randomUUID() }
          response = await fetch(endpoint, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...change, request: retry.current.id }),
          })
        }
        if (!response.ok) {
          const result = await response.json().catch(() => null)
          if (response.status === 401) {
            setEditor(undefined)
            setData(null)
          }
          setError(result?.error || "Could not confirm the change. Refresh and try again.")
          return
        }
        saved = true
        retry.current = null
      }
      const result = await fetch(endpoint, { cache: "no-store" })
      if (result.status === 401 || result.status === 403) {
        setData(null)
        setEditor(undefined)
        setError(result.status === 401 ? "Sign in to continue." : unavailable)
        return
      }
      if (!result.ok) throw new Error()
      const board: PlacementDashboardData = await result.json()
      setData(board)
      setEditor(undefined)
      setNotice(saved ? "Changes saved." : "Placements refreshed.")
      retry.current = null
    } catch {
      if (saved || !change) {
        setEditor(undefined)
        setData(undefined)
      }
      setError(saved ? "Saved. Refresh to see the latest records." :
        change ? "Could not confirm your change. Retry or refresh to check." : "Could not load placements. Try again.")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function restore() {
    const target = origin.current
    if (target?.isConnected && !target.matches(":disabled")) target.focus()
    else document.getElementById("placement-heading")?.focus()
  }

  return { data, editor, edit, run, busy, error, notice, restore }
}

export type BoardActions = ReturnType<typeof useBoard> & { data: PlacementDashboardData }

const webAddress = /^https?:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}([/?#][^\s]*)?$/i
export const websiteValid = (value: string) => webAddress.test(value.trim())

export function BoardDialog({ model }: { model: BoardActions }) {
  const { data, editor, edit, error, run, busy, restore } = model
  const company = editor?.kind === "company" ? editor.record : undefined
  const drive = editor?.kind === "drive" ? editor.record : undefined
  const [title, setTitle] = useState(company?.name ?? drive?.title ?? "")
  const [website, setWebsite] = useState(company?.website ?? "")
  const [description, setDescription] = useState(company?.description ?? drive?.description ?? "")
  const [campus, setCampus] = useState(company?.institution_id ?? (data.campuses.length === 1 ? data.campuses[0].id : ""))
  const [partner, setPartner] = useState(drive?.company_id ?? "")
  const [deadline, setDeadline] = useState(drive?.deadline ?? "")
  if (!editor) return null
  const registering = editor.kind === "company"
  const check = editor.kind === "confirm"
  const invalid = Boolean(website.trim() && !websiteValid(website))
  const valid = check || Boolean(title.trim() && (registering ? campus && !invalid : partner))
  const change: Change = check ? editor.change : registering
    ? { action: "company", name: title, website, description, campus, id: company?.id, version: company?.revision }
    : { action: "drive", title, company: partner, description, deadline, id: drive?.id, version: drive?.revision }
  const confirm = check ? editor.button : registering ? "Save company" : drive ? "Save drive" : "Submit Registration"
  return (
    <Dialog open onOpenChange={open => { if (!open) edit() }}>
      <DialogContent showCloseButton={!busy} className="max-h-[90dvh] overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={event => { event.preventDefault(); restore() }}>
        <DialogTitle>{check ? editor.title : registering ? "Company details" : "Drive details"}</DialogTitle>
        <DialogDescription className="break-words">
          {check ? editor.description : registering ? "Enter the company information for one campus." :
            "The drive belongs to the recruiter’s campus. Set a future closing date to accept applications."}
        </DialogDescription>
        <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (valid) void run(change) }}>
          {!check && <>
            {registering ? (
              <label>Campus
                <Select required value={campus} disabled={!!company} onChange={event => setCampus(event.target.value)}>
                  <option value="">Choose a campus</option>
                  {data.campuses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
              </label>
            ) : (
              <label>Company recruiter
                <Select required value={partner} disabled={!!drive} onChange={event => setPartner(event.target.value)}>
                  <option value="">Choose a company</option>
                  {data.campuses.map(site =>
                    <optgroup key={site.id} label={site.name}>
                      {data.companies.filter(item => !item.archived && item.institution_id === site.id).map(item =>
                        <option key={item.id} value={item.id}>{item.name}</option>)}
                    </optgroup>)}
                </Select>
              </label>
            )}
            <label>{registering ? "Company name" : "Job designation"}
              <Input required maxLength={180} value={title} onChange={event => setTitle(event.target.value)} />
            </label>
            {registering ? <div>
              <label>Website
                <Input type="url" value={website} maxLength={400} aria-invalid={invalid}
                  aria-describedby={invalid ? "website-error" : undefined} onChange={event => setWebsite(event.target.value)} />
              </label>
              {invalid && <p className="text-rose-700" id="website-error">Enter a full address starting with https:// or http://.</p>}
            </div> : <div>
              <label>Closing date
                <Input type="date" value={deadline} aria-describedby="deadline-hint" onChange={event => setDeadline(event.target.value)} />
              </label>
              <p className="mt-1 text-xs" id="deadline-hint">Applications close at the start of this day in campus time. Leave blank to list without accepting applications.</p>
            </div>}
            <label>Description
              <textarea rows={3} maxLength={4000} value={description} onChange={event => setDescription(event.target.value)}
                className="w-full rounded-xl border border-slate-300 p-3" />
            </label>
          </>}
          {error && <p role="alert" className="text-rose-700">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => edit()}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!valid}>{confirm}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
