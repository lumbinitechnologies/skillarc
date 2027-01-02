"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"

type Recovery = { request: string; name: string; email: string; role: string; organization: string; campus: string | null }

export function InvitationRecovery({ refresh }: { refresh: (message: string) => Promise<void> }) {
  const [items, setItems] = useState<Recovery[]>([])
  const [selected, setSelected] = useState<Recovery | null>(null)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  async function load() {
    try {
      const response = await fetch("/api/administration/recovery", { cache: "no-store" })
      if (!response.ok) throw new Error()
      setItems(await response.json())
      setError("")
    } catch {
      setError("Unable to check interrupted invitations. Refresh this page to try again.")
    }
  }
  async function recover() {
    if (!selected || busy) return
    setBusy(true)
    try {
      const response = await fetch("/api/administration/recovery", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request: selected.request }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || "Unable to recover invitation.")
      setSelected(null)
      await load()
      await refresh("Administrator recovered. No email was sent; review the directory and choose Resend invitation when ready.")
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to confirm recovery. Refresh before retrying.")
    } finally { setBusy(false) }
  }
  return <>
    <Button variant="outline" disabled={busy} onClick={() => void load()}>Check interrupted invitations</Button>
    {error && <p role="alert" className="rounded-xl bg-orange-50 p-4 text-orange-950">{error}</p>}
    {items.length > 0 && <section className="space-y-3 rounded-2xl border border-orange-200 bg-white p-4">
      <h2 className="font-bold">Interrupted invitations</h2>
      <p className="text-sm">Review invitations you started that stopped before the administrator was saved.</p>
      {items.map((item) => <div key={item.request} className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <p className="text-sm">{item.name} · {item.email} · {item.role === "ORG_ADMIN" ? "Organization administrator" : "Institution administrator"} · {item.campus ?? item.organization}</p>
        <Button variant="outline" onClick={() => setSelected(item)}>Review recovery</Button>
      </div>)}
    </section>}
    <Dialog open={!!selected} onOpenChange={(open) => { if (!open && !busy) setSelected(null) }}>
      <DialogContent>
        <DialogTitle>Recover administrator invitation?</DialogTitle>
        <DialogDescription>Save {selected?.name} ({selected?.email}) as {selected?.role === "ORG_ADMIN" ? "organization" : "institution"} administrator for {selected?.campus ?? selected?.organization}. No email will be sent. You can review the saved administrator and explicitly resend an invitation afterwards.</DialogDescription>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setSelected(null)}>Cancel</Button>
          <Button disabled={busy} onClick={() => void recover()}>{busy ? "Recovering..." : "Recover administrator"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
