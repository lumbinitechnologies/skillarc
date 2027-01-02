"use client"

import { useRef, useState, type FormEvent } from "react"
import { ArrowLeftRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog"

interface Placement {
  name: string
  revision: number
  enrolment_id: string | null
  section_id: string | null
  section: string | null
  zone: string | null
  today: string | null
  issue: string | null
  destinations: {id: string, name: string, semester: number}[]
  history: { revision: number, actor_id: string, created_at: string, effective_on: string, action: string,
    from: string, to: string, reason: string | null }[]
}

export function ManagePlacement({ id, name, onChanged }: { id: string, name: string, onChanged: () => void }) {
  const [open, setOpen] = useState(false)
  const [record, setRecord] = useState<Placement | null>(null)
  const [error, setError] = useState("")
  const [saved, setSaved] = useState("")
  const [busy, setBusy] = useState(false)
  const [withdrawing, setWithdrawing] = useState(false)
  const [reason, setReason] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [destination, setDestination] = useState("")
  const request = useRef({ body:"", key:"" })
  const generation = useRef(0)
  const endpoint = "/api/students/" + id + "/placement"

  async function load() {
    const ticket = ++generation.current
    setRecord(null)
    setError("")
    setWithdrawing(false)
    setConfirmed(false)
    setReason("")
    setDestination("")
    try {
      const response = await fetch(endpoint,{ cache:"no-store" })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      if (ticket === generation.current) setRecord(result)
    } catch {
      if (ticket === generation.current) setError("Could not load the placement. Try again.")
    }
  }

  function changeOpen(value: boolean) {
    if (busy) return
    setOpen(value)
    if (value) {
      setSaved("")
      void load()
    } else {
      generation.current++
      setRecord(null)
      setReason("")
    }
  }

  async function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!record || busy || record.issue) return
    const body = {
      revision:record.revision, section_id:record.section_id, enrolment_id:record.enrolment_id,
      ...(withdrawing ? { action:"WITHDRAW", reason:reason.trim(), confirmed }
        : { action:"TRANSFER", target_section_id:destination }),
    }
    const serialized = JSON.stringify(body)
    if (request.current.body !== serialized) request.current = { body:serialized, key:crypto.randomUUID() }
    setBusy(true)
    setError("")
    setSaved("")
    try {
      const response = await fetch(endpoint,{ method:"POST", headers:{ "Content-Type":"application/json" },
        body:JSON.stringify({ ...body, request_id:request.current.key }) })
      const result = await response.json()
      if (!response.ok) {
        setError(result.error || "Check the placement and try again.")
        return
      }
      setSaved((withdrawing ? "Withdrawal recorded" : "Transfer recorded") + " for " + result.effective_on)
      await load()
      onChanged()
    } catch {
      setError("Could not confirm the result. Reload the placement to check the history.")
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild>
      <Button size="sm" variant="outline" aria-label={"Manage enrolment for " + name}
        onClick={event => event.stopPropagation()}>
        <ArrowLeftRight aria-hidden /> Enrolment
      </Button>
    </DialogTrigger>
    <DialogContent className="max-h-[90dvh] overflow-y-auto" onClick={event => event.stopPropagation()}>
      <DialogTitle>Manage enrolment</DialogTitle>
      <DialogDescription>{record?.name ?? name}</DialogDescription>
      {saved && <p role="status" className="text-sm text-emerald-800">{saved}</p>}
      {error && <div role="alert" className="space-y-2 text-sm text-red-800">
        <p>{error}</p><Button variant="outline" onClick={() => void load()} disabled={busy}>Reload placement</Button>
      </div>}
      {!record && !error && <p role="status">Loading placement…</p>}
      {record && <>
        <div className="rounded-lg bg-slate-50 p-3 text-sm">
          <p>Current section · {record.section || "None"}</p>
          {record.today && <p>Effective today · {record.today} ({record.zone})</p>}
        </div>
        {record.issue ? <p className="text-sm font-medium">{record.issue}</p> :
          <form onSubmit={apply} className="space-y-4">
            <fieldset className="flex flex-wrap gap-4" disabled={busy}>
              <legend className="sr-only">Enrolment change</legend>
              <label><input type="radio" name="action" checked={!withdrawing}
                onChange={() => { setWithdrawing(false); setConfirmed(false) }} /> Transfer</label>
              <label><input type="radio" name="action" checked={withdrawing}
                onChange={() => setWithdrawing(true)} /> Withdraw</label>
            </fieldset>
            <p className="text-sm">Access to the current section ends immediately. Earlier attendance, results,
              submissions and invoices are kept. No payment or refund is triggered.</p>
            {withdrawing ? <>
              <label className="block text-sm font-medium">Withdrawal reason
                <textarea required maxLength={1000} value={reason} disabled={busy}
                  onChange={event => { setReason(event.target.value); setConfirmed(false) }}
                  className="mt-1 block min-h-20 w-full rounded-lg border p-2" />
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" required checked={confirmed} disabled={busy}
                  onChange={event => setConfirmed(event.target.checked)} />
                I confirm withdrawal of {record.name} today.
              </label>
            </> : record.destinations.length ? (
              <label className="block text-sm font-medium">New section
                <select required value={destination} disabled={busy} onChange={event => setDestination(event.target.value)}
                  className="mt-1 block w-full rounded-lg border bg-white p-2">
                  <option value="">Choose a section in this program</option>
                  {record.destinations.map(section =>
                    <option key={section.id} value={section.id}>{section.name} · Semester {section.semester}</option>)}
                </select>
              </label>
            ) : <p>No other section is available in this program.</p>}
            <Button type="submit" variant={withdrawing ? "destructive" : "default"}
              disabled={busy || (withdrawing ? !reason.trim() || !confirmed : !destination)}>
              {busy ? "Saving…" : withdrawing ? "Confirm withdrawal" : "Transfer student"}
            </Button>
          </form>}
        <h3 className="border-t pt-4 font-semibold">Enrolment history</h3>
        {!record.history.length && <p className="text-sm">No changes recorded.</p>}
        <ol className="space-y-3 text-sm">
          {record.history.map(item => <li key={item.revision} className="break-words rounded-lg border p-3">
            <p className="font-medium">{item.from} → {item.to}</p>
            <p>Effective {item.effective_on}</p>
            {item.reason && <p>{item.reason}</p>}
            <p className="break-all text-xs text-slate-600">Recorded by {item.actor_id} · <time dateTime={item.created_at}>{item.created_at}</time></p>
          </li>)}
        </ol>
      </>}
    </DialogContent>
  </Dialog>
}
