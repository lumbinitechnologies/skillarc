"use client"

import { useState } from "react"
import { type Plan } from "@/modules/billing/ledger"
import Statement from "@/modules/billing/components/Statement"

type Child = { id: string; name: string; plans: Plan[] }

export default function ParentBillingClient({ students }: { students: Child[] }) {
  const [selected, setSelected] = useState("")
  const child = students.find(item => item.id === selected) ?? students[0]
  if (!child) return <p role="status" className="p-6">No student linked yet.</p>
  return (
    <Statement family plans={child.plans} name={child.name}>
      {students.length > 1 && (
        <select aria-label="Student" value={child.id} onChange={event => setSelected(event.target.value)}
          className="h-10 max-w-56 rounded-xl border bg-white px-3 text-sm font-semibold">
          {students.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      )}
    </Statement>
  )
}
