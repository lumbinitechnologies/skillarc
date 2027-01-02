"use client"

import { Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { displayDate, money, timestamp, type Plan } from "../ledger"

type Props = { plan: Plan; index: number; onClose: () => void }

export default function InvoicePrintModal({ plan, index, onClose }: Props) {
  const invoice = plan.installments[index]
  if (!plan.reconciled || !invoice || invoice.remaining == null) return null
  const settled = invoice.state === "PAID"
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent data-billing-document="" className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <style>{`@media print {
          body:has([data-billing-document]) > :not([data-billing-document]),
          [data-billing-document] button { display: none !important }
          [data-billing-document] {
            position: static !important; max-height: none !important; max-width: none !important;
            translate: none !important; transform: none !important; box-shadow: none !important;
          }
        }`}</style>
        <div className="pr-7">
          <DialogTitle>{settled ? "Payment receipt" : "Installment invoice"}</DialogTitle>
          <DialogDescription>{plan.campus} · Installment {index + 1}</DialogDescription>
        </div>
        <div className="min-w-0 space-y-1 break-words">
          <p className="font-semibold">{plan.studentName || "Student"}</p>
          {plan.registration && <p>{plan.registration}</p>}
          {plan.program && <p>{plan.program}</p>}
          <p className="pt-3 text-xs text-slate-600">Invoice</p>
          <p className="break-all font-mono text-xs">{invoice.id}</p>
        </div>
        <dl className="grid grid-cols-[1fr_auto] gap-3 border-y py-4 text-right tabular-nums [&>dt]:text-left">
          <dt>Due date</dt><dd>{displayDate(invoice.due)}</dd>
          <dt>Amount billed</dt><dd>{money(invoice.amount, plan.currency)}</dd>
          <dt>Received</dt><dd>{money(invoice.paid, plan.currency)}</dd>
          <dt>Still due on invoice</dt><dd>{money(invoice.remaining, plan.currency)}</dd>
          <dt>Plan balance</dt><dd>{money(plan.balance, plan.currency)}</dd>
        </dl>
        {invoice.paid != null && invoice.paid > 0 && <p>Last payment recorded {timestamp(invoice.lastPaid)}</p>}
        <Button onClick={() => window.print()}><Printer aria-hidden /> Print {settled ? "receipt" : "invoice"}</Button>
      </DialogContent>
    </Dialog>
  )
}
