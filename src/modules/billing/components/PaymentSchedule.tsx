"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { displayDate, installmentState, money, timestamp, type Installment, type Plan } from "../ledger"
import InvoicePrintModal from "./InvoicePrintModal"

type Props = {
  plan: Plan
  record?: (invoice: Installment, index: number) => void
}

export default function PaymentSchedule({ plan, record }: Props) {
  const [printing, setPrinting] = useState<number | null>(null)
  return (
    <section className="min-w-0 rounded-3xl border border-slate-200 bg-white px-5 shadow-sm">
      <div className="border-b py-4">
        <h2 className="font-semibold">{plan.studentName || "Student"} · {money(plan.total, plan.currency)}</h2>
        <p className="break-all text-xs text-slate-600">Plan {plan.id}</p>
        {record && plan.currency !== "INR" && <p role="status" className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
          Recording transfers is on hold until the billing office confirms the currency and operating policy.
        </p>}
        {!plan.reconciled && (
          <p role="alert" className="mt-3 rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
            {record
              ? "Reconcile the invoice status and payment history before recording any further transfers."
              : "This plan is under review. Please check with the billing office before making a payment."}
          </p>
        )}
      </div>
      <ol className="divide-y">
        {plan.installments.map((invoice, index) => {
          const settled = invoice.state === "PAID"
          const doc = settled ? "Receipt" : "Invoice"
          const available = plan.reconciled && invoice.remaining != null
          return (
            <li className="space-y-3 py-5 text-sm" key={invoice.id}>
              <div className="flex flex-wrap justify-between gap-2">
                <h3 className="font-semibold">Installment {index + 1}</h3>
                <span className={invoice.overdue ? "font-medium text-red-700" : settled && available ? "text-emerald-800" : "text-slate-700"}>
                  {installmentState(invoice)}
                </span>
              </div>
              <p className="text-slate-600">Due {displayDate(invoice.due)}</p>
              <dl className="grid grid-cols-1 gap-2 tabular-nums sm:grid-cols-3">
                <div><dt className="text-xs text-slate-600">Billed</dt><dd>{money(invoice.amount, plan.currency)}</dd></div>
                {available && <>
                  <div><dt className="text-xs text-slate-600">Received</dt><dd>{money(invoice.paid, plan.currency)}</dd></div>
                  <div><dt className="text-xs text-slate-600">Still due</dt><dd>{money(invoice.remaining, plan.currency)}</dd></div>
                </>}
              </dl>
              {record && invoice.transactions.length > 0 && (
                <div className="rounded-2xl bg-slate-50 p-3">
                  <h4 className="mb-2 text-xs font-semibold text-slate-700">Transaction history</h4>
                  <ul className="divide-y">
                    {invoice.transactions.map(t => (
                      <li key={t.id} className="py-2">
                        <div className="flex flex-wrap justify-between gap-2">
                          <span className="break-all font-mono">{t.reference || t.id}</span>
                          <span>{money(t.amount, plan.currency)}</span>
                        </div>
                        <span className="text-xs text-slate-600">{t.method.replaceAll("_", " ")} · {timestamp(t.at)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {available && <div className="flex flex-wrap gap-2">
                {record && plan.currency === "INR" && Number(invoice.remaining) > 0 && (
                  <Button onClick={() => record(invoice, index)} aria-label={"Record payment for installment " + (index + 1)}>
                    Record payment
                  </Button>
                )}
                {(record || settled) && (
                  <Button variant="outline" aria-label={doc + " for installment " + (index + 1)} onClick={() => setPrinting(index)}>
                    {doc}
                  </Button>
                )}
              </div>}
            </li>
          )
        })}
      </ol>
      {printing != null && <InvoicePrintModal plan={plan} index={printing} onClose={() => setPrinting(null)} />}
    </section>
  )
}
