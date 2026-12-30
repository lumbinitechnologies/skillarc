"use client"

import { useEffect, useRef, useState } from "react"
import type { Slot } from "../types/timetable.types"
import { useTimetable } from "../context/timetable-context"
import { useDashboardSession } from "@/components/dashboard-session-provider"
import { errorMessage } from "@/lib/error-message"

const field = "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal"
const quiet = "rounded-lg border border-slate-300 bg-white px-4 py-2 text-slate-700 hover:bg-slate-50"
const primary = "rounded-lg bg-indigo-700 px-4 py-2 text-white hover:bg-indigo-800 disabled:opacity-50"

export default function SlotDialog({initial,onClose}:{initial:Slot;onClose:(message?:string)=>void}) {
  const { assignments, slots, subjects, saveSlot, selectedWeek } = useTimetable()
  const session = useDashboardSession()
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft,setDraft] = useState(initial)
  const [removing,setRemoving] = useState(false)
  const [saving,setSaving] = useState(false)
  const [error,setError] = useState("")
  const selfOnly = session?.role === "FACULTY"
  const candidates = (subject?:string)=>assignments.filter(row=>row.subject_id===subject &&
    (!selfOnly || row.id===session?.id))
  const faculty = candidates(draft.subject?.id)
  const roster = selfOnly ? subjects.filter(subject=>candidates(subject.id).length) : subjects
  const rooms = [...new Set(slots.map(s=>s.room).filter(Boolean))]
  const mode = draft.delivery_mode ?? "ON_CAMPUS"

  useEffect(()=>{
    const node = dialog.current
    node?.showModal()
    return ()=>node?.close()
  },[])

  function close(message?:string) {
    dialog.current?.close()
    onClose(message)
  }
  function choose(subjectId:string) {
    const subject = roster.find(item=>item.id===subjectId)
    const eligible = candidates(subjectId)
    const facultyId = eligible.length===1 ? eligible[0].id : null
    setDraft({...draft,subject,faculty_id:facultyId})
    setError("")
  }
  async function submit(event:React.FormEvent) {
    event.preventDefault()
    if (saving) return
    if (!removing && !draft.subject) return setError("Choose a subject.")
    if (!removing && draft.faculty_id && !faculty.some(row=>row.id===draft.faculty_id))
      return setError("The previous faculty assignment has changed. Review the instructor.")
    setSaving(true)
    setError("")
    try {
      await saveSlot(draft,removing)
      close(removing ? "Class removed." : "Class saved.")
    } catch (err) {
      setSaving(false)
      setError(errorMessage(err) || "Unable to confirm the change. Reload before retrying.")
    }
  }

  return <dialog ref={dialog} aria-labelledby="class-time" className="m-auto max-h-[90dvh] w-[min(94vw,30rem)] overflow-y-auto rounded-2xl p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/40"
      onCancel={event=>{event.preventDefault(); if(!saving) close()}}>
    <form onSubmit={submit} className="space-y-4 p-5 text-sm font-medium">
      <header>
        <p className="mb-1 text-xs font-semibold text-indigo-700">{selectedWeek?.title || (selectedWeek ? "Week "+selectedWeek.week_number : "Weekly timetable")}</p>
        <h2 id="class-time" className="text-xl font-semibold">{initial.day} {initial.period}</h2>
      </header>
      <fieldset disabled={saving} className="space-y-4">
        {removing ? <p>Remove {initial.subject?.name || "this class"} from this timetable? This also updates the calendars of enrolled students.</p> : <>
          <label className="block">Subject
            <select className={field} required value={draft.subject?.id ?? ""} onChange={e=>choose(e.target.value)}>
              <option value="">Choose subject</option>
              {roster.map(row=><option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}
            </select>
          </label>
          <label className="block">Faculty
            <select className={field} required={selfOnly} value={draft.faculty_id ?? ""}
                onChange={e=>setDraft({...draft,faculty_id:e.target.value||null})}>
              <option value="" disabled={selfOnly}>Unassigned</option>
              {faculty.map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
            </select>
          </label>
          {!faculty.length && draft.subject && <p className="text-xs text-slate-600">No active faculty assigned for this class.</p>}
          <label className="block">Delivery
            <select className={field} value={mode} onChange={e=>setDraft({...draft,delivery_mode:e.target.value})}>
              <option value="ON_CAMPUS">On campus</option><option value="ONLINE">Online</option><option value="HYBRID">Hybrid</option>
            </select>
          </label>
          {mode!=="ONLINE" && <label className="block">Room
            <input className={field} maxLength={120} value={draft.room ?? ""} list="class-rooms"
              onChange={e=>setDraft({...draft,room:e.target.value})}/>
            <datalist id="class-rooms">{rooms.map(room=><option key={room} value={room ?? ""}/>)}</datalist>
          </label>}
          {mode!=="ON_CAMPUS" && <label className="block">Meeting link
            <input className={field} type="url" placeholder="https://" maxLength={2048} value={draft.meeting_link ?? ""}
              onChange={e=>setDraft({...draft,meeting_link:e.target.value})}/>
          </label>}
          <label className="block">Notes
            <textarea className={field} maxLength={2000} rows={2} value={draft.notes ?? ""}
              onChange={e=>setDraft({...draft,notes:e.target.value})}/>
          </label>
        </>}
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {initial.id && !removing && <button type="button" className="mr-auto py-2 text-red-800"
            onClick={()=>{setRemoving(true);setError("")}}>Remove class</button>}
          <button type="button" className={quiet} onClick={()=>close()}>Cancel</button>
          <button type="submit" className={removing ? "rounded-lg bg-red-700 px-4 py-2 text-white" : primary}>
            {saving ? "Saving…" : removing ? "Confirm removal" : "Save class"}
          </button>
        </div>
      </fieldset>
    </form>
  </dialog>
}
