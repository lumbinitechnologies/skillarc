"use client"

import { CreditCard } from "lucide-react"
import { PageShell, PageHeader } from "@/components/ui/page-shell"
import { money, summary, type Plan } from "../ledger"
import PaymentSchedule from "./PaymentSchedule"

type Props = { plans: Plan[]; family?: boolean; children?: React.ReactNode; name?: string }

export default function Statement({ plans, family = false, children, name }: Props) {
  const totals = summary(plans)
  const values = [
    ["Total fees", money(totals.total)],
    ["Paid", money(totals.paid)],
    ["Outstanding", money(totals.balance)],
    ["Overdue items", totals.consistent ? totals.late.toString() : "—"],
  ]
  return (
    <PageShell>
      <PageHeader icon={<CreditCard aria-hidden />} eyebrow={family ? "Parent Portal" : "Student Portal"}
        title="Fees & Billing" actions={children}
        subtitle="Review payment schedules and transfers recorded by your institution." />
      {name && <h2 className="font-semibold text-slate-900">{name}</h2>}
      {plans.length === 0 ? <p className="rounded-3xl bg-white p-6">No payment plans yet.</p> : <>
        <dl className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {values.map(([label, amount]) => (
            <div key={label} className="rounded-2xl border bg-white p-4">
              <dt className="text-sm text-slate-600">{label}</dt>
              <dd className="mt-1 break-words text-xl font-bold tabular-nums">{amount}</dd>
            </div>
          ))}
        </dl>
        {totals.consistent ? (
          <div className="flex flex-wrap items-center gap-4 text-sm font-medium">
            <span>{totals.settled}/{totals.count} Paid</span>
            {totals.percent != null && <>
              <progress aria-label="Total fees paid" max={100} value={totals.percent} className="h-2 accent-emerald-700" />
              <span>{totals.percent}%</span>
            </>}
          </div>
        ) : <p role="status">Complete balances will be available once the billing office finishes its review.</p>}
        {plans.map(plan => <PaymentSchedule key={plan.id} plan={plan} />)}
        <p className="text-sm text-slate-600">For payment instructions or a correction, contact your billing office. Online payment is unavailable.</p>
      </>}
    </PageShell>
  )
}
