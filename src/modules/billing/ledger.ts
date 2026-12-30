export type Transaction = {
  id: string
  amount: number
  method: string
  at: string | null
  reference: string | null
}

export type Installment = {
  id: string
  due: string
  amount: number
  paid: number | null
  remaining: number | null
  state: "PAID" | "PARTIALLY_PAID" | "OVERDUE" | "UNPAID" | "CANCELLED"
  overdue: boolean
  lastPaid: string | null
  transactions: Transaction[]
}

export type Plan = {
  id: string
  studentId: string
  studentName: string | null
  campus: string
  registration: string | null
  program: string | null
  total: number
  paid: number | null
  balance: number | null
  reconciled: boolean
  installments: Installment[]
}

export type Candidate = { id: string; name: string; registration: string | null }

export const installmentOptions = [1, 2, 3, 4, 6]

export function money(amount: number | null) {
  if (amount == null || !Number.isFinite(amount)) return "—"
  return new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR",
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

// Reject instead of rounding a mistyped amount. Keep every calculation in paise.
export function paise(input: string) {
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(input.trim())
  if (!match) return null
  const value = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
  return value > 0 ? value : null
}

export function schedule(total: string, count: number, first: string, today: string) {
  const minor = paise(total)
  if (!minor || minor < 10000 || !installmentOptions.includes(count)) return []
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || first < today || first > "9997-12-31") return []
  const anchor = new Date(first + "T00:00:00Z")
  if (!Number.isFinite(anchor.getTime()) || anchor.toISOString().slice(0, 10) !== first) return []
  return Array.from({ length: count }, (_, index) => {
    const month = anchor.getUTCMonth() + index * 2
    const end = new Date(Date.UTC(anchor.getUTCFullYear(), month + 1, 0)).getUTCDate()
    const date = new Date(Date.UTC(anchor.getUTCFullYear(), month, Math.min(end, anchor.getUTCDate())))
    return {
      due: date.toISOString().slice(0, 10),
      amount: (Math.floor(minor / count) + (index < minor % count ? 1 : 0)) / 100,
    }
  })
}

export function summary(plans: Plan[]) {
  const consistent = plans.every(p => p.reconciled && p.paid != null && p.balance != null)
  const sum = (field: "total" | "paid" | "balance") =>
    plans.reduce((value, p) => value + Math.round((p[field] ?? 0) * 100), 0)
  const total = sum("total")
  const paid = sum("paid")
  const bills = plans.flatMap(p => p.installments).filter(i => i.state !== "CANCELLED")
  return {
    consistent,
    total: total / 100,
    paid: consistent ? paid / 100 : null,
    balance: consistent ? sum("balance") / 100 : null,
    percent: consistent && total > 0 ? (paid < total ? Math.min(99, Math.round(paid * 100 / total)) : 100) : null,
    count: bills.length,
    settled: bills.filter(i => i.state === "PAID").length,
    late: bills.filter(i => i.overdue).length,
  }
}

export function displayDate(value: string) {
  return new Date(value + "T00:00:00Z").toLocaleDateString("en-IN", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
  })
}

export function timestamp(value: string | null) {
  return value ? new Date(value).toLocaleString("en-IN", {
    timeZone: "UTC", dateStyle: "medium", timeStyle: "medium",
  }) + " UTC" : "Time unavailable"
}

export function installmentState(i: Installment) {
  if (i.state === "CANCELLED") return "Cancelled"
  if (i.remaining == null) return "Review needed"
  if (i.state === "PAID") return "Paid"
  if (i.paid) return i.overdue ? "Partly paid · overdue" : "Partly paid"
  return i.overdue ? "Overdue" : "Unpaid"
}
