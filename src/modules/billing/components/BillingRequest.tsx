"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import { supabase } from "@/lib/supabase"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { displayDate, installmentOptions, money, paise, schedule, type Candidate, type Installment, type Plan } from "../ledger"

export type Entry =
  | { kind: "plan"; today: string; campus: string }
  | { kind: "receipt"; plan: Plan; invoice: Installment; index: number }

type Props = { entry: Entry; close: () => void; refresh: (id?: string) => void }
const field = "mt-1 block h-11 w-full rounded-xl border border-slate-300 bg-white px-3 font-normal"
type Problem = { message: string; retry?: boolean; reload?: boolean }

// Never preselect a student for a new obligation. Load the minimum choice
// data only when staff open the form. Page through campus results in order.
async function candidates(campus: string, signal: AbortSignal) {
  const options: Candidate[] = []
  const size = 250
  for (let start = 0; ; start += size) {
    const { data, error } = await supabase.from("students")
      .select("id, registration_number, users!students_id_fkey!inner(name)")
      .eq("institution_id", campus).eq("users.institution_id", campus)
      .eq("users.role", "STUDENT").eq("users.is_active", true)
      .is("withdrawn_on", null).order("id").range(start, start + size - 1).abortSignal(signal)
    if (error || !data) throw new Error("Students unavailable")
    for (const item of data) {
      const account = Array.isArray(item.users) ? item.users[0] : item.users
      options.push({ id: item.id, name: account?.name || "Student", registration: item.registration_number })
    }
    if (data.length < size) break
  }
  return options.sort((a, b) => a.name.localeCompare(b.name))
}

function problemFor(code?: string): Problem {
  if (code === "40001") return { message: "The balance changed. Refresh it before recording a payment.", reload: true }
  if (code === "42501") return { message: "This record or billing permission is no longer available.", reload: true }
  if (code === "23505") return { message: "A matching plan, reference or request exists. Check the history before continuing.", reload: true }
  if (code === "23514") return { message: "Check the amounts and plan details with the billing office.", reload: true }
  return { message: "We could not confirm the result. Retry this same request or refresh the balance to check it.", retry: true }
}

export default function BillingRequest({ entry, close, refresh }: Props) {
  const [students, setStudents] = useState<Candidate[] | null>(null)
  const [student, setStudent] = useState("")
  const [amount, setAmount] = useState("")
  const [count, setCount] = useState(1)
  const [due, setDue] = useState("")
  const [reference, setReference] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const request = useRef<string | null>(null)
  const sending = useRef(false)
  const minor = paise(amount)
  const preview = entry.kind === "plan" ? schedule(amount, count, due, entry.today) : []
  const validReference = /^[A-Za-z0-9][A-Za-z0-9/_-]{2,63}$/.test(reference.trim())
  const valid = entry.kind === "plan"
    ? student && preview.length > 0 && confirmed
    : entry.plan.currency === "INR" && validReference && minor && minor <= Math.round((entry.invoice.remaining ?? 0) * 100)

  useEffect(() => {
    if (entry.kind !== "plan") return
    const controller = new AbortController()
    candidates(entry.campus, controller.signal)
      .then(data => { if (!controller.signal.aborted) setStudents(data) })
      .catch(() => {
        if (!controller.signal.aborted) setProblem({ message: "Unable to load the student list. Close and try again." })
      })
    return () => controller.abort()
  }, [entry])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!valid || !minor || sending.current || (problem && !problem.retry)) return
    sending.current = true
    setBusy(true)
    try {
      request.current ??= crypto.randomUUID()
      const { data, error } = entry.kind === "plan"
        ? await supabase.rpc("create_installment_plan", {
            p_student: student, p_request: request.current, p_total: minor / 100, p_count: count, p_due: due,
          })
        : await supabase.rpc("record_invoice_payment", {
            p_invoice: entry.invoice.id, p_request: request.current, p_amount: minor / 100,
            p_expected: entry.invoice.remaining, p_reference: reference.trim(),
          })
      if (error || !data) {
        setProblem(problemFor(error?.code))
        return
      }
      refresh(entry.kind === "plan" ? data : undefined)
    } catch {
      setProblem(problemFor())
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  function dismiss() {
    if (sending.current) return
    if (problem?.retry || problem?.reload) refresh()
    else close()
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) dismiss() }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" showCloseButton={!busy}>
        <DialogTitle>{entry.kind === "plan" ? "Create payment plan" : "Record bank transfer"}</DialogTitle>
        <DialogDescription>
          {entry.kind === "plan"
            ? "Confirm the student and all due dates. This adds a financial obligation."
            : "Record a verified bank transfer only. No money moves through this form."}
        </DialogDescription>
        <form className="min-w-0 space-y-4" onSubmit={submit}>
          <fieldset className="min-w-0 space-y-4 font-medium" disabled={busy || !!problem}>
            {entry.kind === "plan" ? <>
              <label className="block" htmlFor="student">Student</label>
              <select className={field} id="student" required value={student}
                onChange={e => { setStudent(e.target.value); setConfirmed(false) }}>
                <option value="">{!students ? "Loading students…" : students.length ? "Choose student" : "No eligible students"}</option>
                {students?.map(s => <option key={s.id} value={s.id}>{s.name} · {s.registration || s.id}</option>)}
              </select>
              <label className="block">
                Total amount (INR)
                <input className={field} required value={amount} inputMode="decimal" aria-describedby="minimum"
                  onChange={e => { setAmount(e.target.value); setConfirmed(false) }} />
              </label>
              <p className="text-xs font-normal text-slate-600" id="minimum">At least ₹100 with up to two decimal places.</p>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  Installments
                  <select className={field} value={count} onChange={e => { setCount(Number(e.target.value)); setConfirmed(false) }}>
                    {installmentOptions.map(n => <option key={n} value={n}>{n}</option>)}
                  </select>
                </label>
                <label className="block">
                  First due date
                  <input className={field} type="date" required min={entry.today} max="9997-12-31" value={due}
                    onChange={e => { setDue(e.target.value); setConfirmed(false) }} />
                </label>
              </div>
              {preview.length > 0 && (
                <ol className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm tabular-nums" aria-label="Payment schedule">
                  {preview.map(item => (
                    <li key={item.due} className="flex justify-between gap-2">
                      <time dateTime={item.due}>{displayDate(item.due)}</time><span>{money(item.amount, "INR")}</span>
                    </li>
                  ))}
                </ol>
              )}
              <label className="flex items-start gap-3">
                <input type="checkbox" className="mt-1 size-4" required checked={confirmed}
                  disabled={!student || preview.length === 0} onChange={e => setConfirmed(e.target.checked)} />
                I have confirmed the student, total and installment dates.
              </label>
            </> : <>
              <p className="break-words rounded-xl bg-slate-50 p-3">
                {entry.plan.studentName} · {entry.plan.registration || entry.plan.studentId}<br />
                Installment {entry.index + 1} · {money(entry.invoice.remaining, entry.plan.currency)} outstanding
              </p>
              <label className="block">
                Amount received (INR)
                <input className={field} value={amount} onChange={e => setAmount(e.target.value)}
                  inputMode="decimal" required aria-describedby="balance-hint" />
              </label>
              <p id="balance-hint" className="text-xs text-slate-600">
                Enter a positive amount up to the balance, with at most two decimal places.
              </p>
              <label className="block">
                Transaction reference
                <input className={field} value={reference} onChange={e => setReference(e.target.value)}
                  required maxLength={64} aria-describedby="reference-hint" autoComplete="off" />
              </label>
              <p id="reference-hint" className="text-xs text-slate-600">
                Use the unique transfer reference. Enter 3–64 letters or digits with optional hyphens, underscores or slashes.
              </p>
            </>}
          </fieldset>
          {problem && <p role="alert" className="text-sm text-red-800">{problem.message}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={dismiss} disabled={busy}>
              {problem?.reload || problem?.retry ? "Refresh balance" : "Cancel"}
            </Button>
            <Button type="submit" disabled={!valid || busy || (!!problem && !problem.retry)}>
              {busy ? "Saving…" : problem?.retry ? "Retry confirmation" : entry.kind === "plan" ? "Confirm plan" : "Record payment"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
