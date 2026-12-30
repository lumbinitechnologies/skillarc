"use client"

import { useEffect, useRef, useState } from "react"
import { readRegisterAction, saveAttendanceAction } from "@/app/dashboard/faculty/attendance/actions"

import { useCurrentTime } from "@/hooks/use-current-time"
import { academicTimeContext } from "@/lib/academic-time-zone"

export function useCampusToday(clock: {zone: string | null, today: string}) {
  const now = useCurrentTime()
  if (!now) return clock.today
  const date = new Date(now)
  return academicTimeContext(clock.zone,date).today ?? date.toISOString().slice(0,10)
}

type Response = Awaited<ReturnType<typeof readRegisterAction>>
type Sheet = Exclude<Response, { error: string }>
type Form = {
  key: string
  sheet?: Sheet
  reason: string
  error?: string
  saved?: boolean
  stale?: boolean
  saving?: boolean
}

export function useAttendanceRegister(
  sectionId: string, subjectId: string, attendanceDate: string, period: number | null, selection = 0,
) {
  const [attempt, refresh] = useState(0)
  const [form, setForm] = useState<Form | null>(null)
  const busy = useRef(false)
  const key = sectionId && subjectId && attendanceDate && period
    ? JSON.stringify([sectionId, subjectId, attendanceDate, period, selection, attempt]) : null
  if (form && form.key !== key) setForm(null)
  const current = form?.key === key ? form : null
  const sheet = current?.sheet
  const enabled = !!sheet?.canEdit && !current?.stale && !current?.saving
  const correction = !!sheet?.sessionId
  const canSave = enabled && (!correction || !!current?.reason.trim()) &&
    !!sheet && Object.keys(sheet.records).length > 0

  useEffect(() => {
    if (!key) return
    let active = true
    readRegisterAction({ sectionId, subjectId, attendanceDate, period }).then(result => {
      if (!active) return
      setForm("error" in result ? { key, reason: "", error: result.error } : { key, reason: "", sheet: result })
    }).catch(() => {
      if (active) setForm({ key, reason: "", error: "Attendance could not be loaded." })
    })
    return () => { active = false }
  }, [key, sectionId, subjectId, attendanceDate, period])

  function update(change: (value: Sheet) => Partial<Sheet>) {
    if (!enabled) return
    setForm(prev => prev?.key === key && prev.sheet && !prev.saving
      ? { ...prev, saved: false, error: undefined, sheet: { ...prev.sheet, ...change(prev.sheet) } } : prev)
  }

  function setReason(value: string) {
    setForm(prev => prev?.key === key ? { ...prev, saved: false, reason: value } : prev)
  }

  function handleStatusChange(id: string, value: string) {
    update(({ records }) => {
      const next = { ...records }
      if (value) next[id] = value
      else delete next[id]
      return { records: next }
    })
  }

  async function save() {
    if (!canSave || !current || !sheet || !period || busy.current) return
    busy.current = true
    setForm({ ...current, saving: true, saved: false, error: undefined })
    const input = { sectionId, subjectId, attendanceDate, period }
    const apply = (changes: Partial<Form>) =>
      setForm(prev => prev?.key === key ? { ...prev, saving: false, ...changes } : prev)
    try {
      const result = await saveAttendanceAction({
        ...input, sessionId: sheet.sessionId, revision: sheet.revision, reason: current.reason,
        records: sheet.records, notes: sheet.notes, sessionNotes: sheet.sessionNotes,
      })
      if ("error" in result) {
        apply({ error: result.error, stale: result.stale })
        return
      }
      const fresh = await readRegisterAction(input)
      if ("error" in fresh) apply({ sheet: undefined, error: "Saved. Reload to view the register." })
      else apply({ sheet: fresh, reason: "", saved: true })
    } catch {
      apply({ error: "The save could not be confirmed. Check the register before retrying.", stale: true })
    } finally {
      busy.current = false
    }
  }

  return {
    loading: !!key && !current, ready: !!sheet, correction, enabled, canSave,
    locked: !!sheet && !sheet.canEdit, error: current?.error, saved: current?.saved,
    needsReload: current?.stale || (!!current?.error && !sheet), reload: () => refresh(n => n+1),
    reason: current?.reason ?? "", setReason, isSaving: !!current?.saving, save,
    showAdvisories: sheet?.advisories ?? false,
    roster: sheet?.roster ?? [], studentCumulativeRates: sheet?.rates ?? {}, markedBy: sheet?.facultyName,
    attendance: sheet?.records ?? {}, notes: sheet?.notes ?? {}, sessionNotes: sheet?.sessionNotes ?? "",
    setAttendance: (records: Record<string, string>) => update(() => ({ records })),
    handleStatusChange,
    handleNoteChange: (id: string, value: string) => update(({ notes }) => ({ notes: { ...notes, [id]: value } })),
    setSessionNotes: (value: string) => update(() => ({ sessionNotes: value })),
  }
}

export function RegisterNotice({ register }: { register: ReturnType<typeof useAttendanceRegister> }) {
  if (register.loading) return <p role="status">Loading attendance…</p>
  return (
    <div className="space-y-2 text-sm">
      {register.saved && <p role="status" className="text-emerald-700">Attendance records saved successfully.</p>}
      {register.error && <p role="alert" className="text-rose-800">{register.error}</p>}
      {register.needsReload && (
        <button type="button" className="font-semibold underline" onClick={register.reload}>Reload register</button>
      )}
      {register.locked && (
        <p role="status">Read only. Only the original faculty member with a current assignment or a campus administrator can correct attendance.</p>
      )}
      {register.correction && !register.locked && !register.needsReload && (
        <label className="block space-y-1 font-medium">
          <span>Reason for correction</span>
          <input type="text" required maxLength={1000} value={register.reason}
            onChange={event => register.setReason(event.target.value)} disabled={register.isSaving}
            className="block w-full rounded-xl border border-slate-300 bg-white p-3" />
        </label>
      )}
    </div>
  )
}
