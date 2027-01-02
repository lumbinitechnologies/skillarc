"use client"

import { useState } from "react"
import { supabase } from "@/lib/supabase"

export type HeadAccess = {
  heads: { id: string; name: string }[]
  grants: { head_id: string; program_id: string }[]
}

export function ProgramHeadAccess({ initial, programs, institutionId }: {
  initial: HeadAccess
  programs: { id: string; name: string }[]
  institutionId: string
}) {
  const [head, setHead] = useState("")
  const [grants, setGrants] = useState(initial.grants)
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState("")
  const [failed, setFailed] = useState(false)

  async function change(program: string, enabled: boolean) {
    if (pending || !head) return
    setPending(true)
    setMessage("")
    setFailed(false)
    const key = { institution_id: institutionId, head_id: head, program_id: program }
    try {
      const table = supabase.from("program_head_assignments")
      const operation = enabled ? table.insert(key) : table.delete().match(key)
      const { data, error } = await operation.select("head_id,program_id").single()
      if (error || !data) throw new Error("Assignment not saved")
      setGrants(previous => enabled ? [...previous, data] :
        previous.filter(row => row.head_id !== head || row.program_id !== program))
      setMessage(enabled ? "Access granted." : "Access revoked.")
    } catch {
      setFailed(true)
      setMessage("Could not confirm this change. Reload to check the current assignments.")
    } finally {
      setPending(false)
    }
  }

  return (
    <details className="rounded-2xl border border-slate-200 bg-white px-5 py-4">
      <summary className="cursor-pointer font-semibold text-slate-900">Manage program heads</summary>
      <p className="mt-2 text-sm text-slate-600">
        Each selection saves immediately. Teaching assignments are managed separately.
      </p>
      {initial.heads.length === 0 ? (
        <p className="mt-3 text-sm">There are no active program heads at this institution.</p>
      ) : (
        <div className="mt-4">
          <label htmlFor="head" className="block text-sm font-medium">Program head</label>
          <select id="head" value={head} disabled={pending}
            className="mt-1 w-full max-w-md rounded-xl border border-slate-300 px-3 py-2"
            onChange={e => { setHead(e.target.value); setMessage(""); setFailed(false) }}>
            <option value="">Select a program head</option>
            {initial.heads.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select>
          {head && (
            <fieldset disabled={pending || failed} className="mt-4 grid gap-1 md:grid-cols-2">
              <legend className="text-sm font-semibold">Assigned programs</legend>
              {programs.length === 0 && <p className="text-sm">Create a program to assign access.</p>}
              {programs.map(program => (
                <label className="flex cursor-pointer items-center gap-3 py-2 text-sm" key={program.id}>
                  <input type="checkbox" className="size-4 accent-orange-700"
                    checked={grants.some(row => row.head_id === head && row.program_id === program.id)}
                    onChange={e => void change(program.id, e.target.checked)} />
                  {program.name}
                </label>
              ))}
            </fieldset>
          )}
          <p role={failed ? "alert" : "status"} className="mt-2 text-sm">{pending ? "Saving…" : message}</p>
        </div>
      )}
    </details>
  )
}
