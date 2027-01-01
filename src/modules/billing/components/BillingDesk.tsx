"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { CreditCard, Plus } from "lucide-react"
import { PageHeader, PageShell } from "@/components/ui/page-shell"
import { Button } from "@/components/ui/button"
import { money, type Plan } from "../ledger"
import PaymentSchedule from "./PaymentSchedule"
import BillingRequest, { type Entry } from "./BillingRequest"

type Props = { plans: Plan[]; campus: string; today: string | null }

export default function BillingDesk({ plans, campus, today }: Props) {
  const [filter, setFilter] = useState("")
  const [selected, setSelected] = useState("")
  const [entry, setEntry] = useState<Entry | null>(null)
  const [pending, startTransition] = useTransition()
  const router = useRouter()
  const shown = plans.filter(p =>
    [p.studentName, p.registration, p.program, p.id].join(" ").toLowerCase().includes(filter.trim().toLowerCase()))
  const current = shown.find(p => p.id === selected)

  function refresh(planId?: string) {
    setEntry(null)
    if (planId) {
      setFilter("")
      setSelected(planId)
    }
    startTransition(() => router.refresh())
  }

  return (
    <PageShell>
      <PageHeader icon={<CreditCard aria-hidden />} eyebrow="Institution" title="Billing Installment Desk"
        subtitle="Review student balances and record verified transfers."
        actions={<Button disabled={!today || pending} onClick={() => today && setEntry({ kind: "plan", campus, today })}>
          <Plus aria-hidden /> Create Payment Plan
        </Button>} />
      {!today && <p role="alert">Set the institution time zone before creating new plans.</p>}
      <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0 space-y-4">
          <label className="block text-sm font-semibold">
            Find a student
            <input type="search" value={filter} placeholder="Name, registration, program or plan"
              className="mt-2 block h-11 w-full rounded-xl border bg-white px-3 font-normal"
              onChange={e => setFilter(e.target.value)} />
          </label>
          {pending && <p role="status">Refreshing payment history…</p>}
          {shown.length === 0 ? <p role="status">{filter ? "No matching plans." : "No payment plans yet."}</p> :
            <div role="region" aria-label="Payment plans" tabIndex={0}
              className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
              <table className="w-full text-left text-sm tabular-nums">
                <caption className="sr-only">Select a plan to review its installments</caption>
                <thead className="bg-slate-50 text-slate-600">
                  <tr>{["Student", "Total", "Paid", "Balance"].map(h =>
                    <th scope="col" key={h} className="px-4 py-3">{h}</th>)}</tr>
                </thead>
                <tbody className="divide-y">
                  {shown.map(p => (
                    <tr key={p.id} className={current?.id === p.id ? "bg-sky-50" : ""}>
                      <th scope="row" className="min-w-44 p-4">
                        <button type="button" className="text-left text-[var(--primary)] underline underline-offset-4"
                          aria-pressed={current?.id === p.id} onClick={() => setSelected(p.id)}>
                          {p.studentName || p.registration || p.studentId}
                          <span className="sr-only"> · Plan {p.id}</span>
                        </button>
                        <span className="mt-1 block text-xs font-normal text-slate-600">{[p.registration, p.program].filter(Boolean).join(" · ")}</span>
                        <span className="text-xs font-normal text-slate-600">Plan {p.id.slice(0, 8)}</span>
                      </th>
                      <td className="px-4">{money(p.total, p.currency)}</td>
                      {p.reconciled ? <>
                        <td className="px-4 text-emerald-800">{money(p.paid, p.currency)}</td>
                        <td className="px-4 font-medium">{money(p.balance, p.currency)}</td>
                      </> : <td className="p-4 font-semibold text-amber-800" colSpan={2}>Review needed</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>}
        </div>
        {current && !pending ?
          <PaymentSchedule key={current.id} plan={current}
            record={(invoice, index) => setEntry({ kind: "receipt", plan: current, invoice, index })} /> :
          !pending && shown.length > 0 && <p className="rounded-2xl border border-dashed p-6 text-sm text-slate-700">
            Select a student to see the plan and transaction history.
          </p>}
      </div>
      {entry && <BillingRequest entry={entry} close={() => setEntry(null)} refresh={refresh} />}
    </PageShell>
  )
}
