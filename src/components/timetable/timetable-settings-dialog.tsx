"use client"

import { errorMessage as readErrorMessage } from "@/lib/error-message"

import { useState, useEffect } from "react"
import { generatePeriods, periodSettings } from "@/modules/timetable/period-settings"
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { X, Settings, Clock, Save, Loader2, RefreshCw } from "lucide-react"
import { useToast } from "@/components/ui/use-toast"

interface PeriodTiming {
  id: string
  label: string
  time: string
}

export function TimetableSettingsDialog({ open, onOpenChange }: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [startTime, setStartTime] = useState("08:45")
  const [endTime, setEndTime] = useState("16:00")
  const [duration, setDuration] = useState(60)
  const [numPeriods, setNumPeriods] = useState(5)
  const [periodTimings, setPeriodTimings] = useState<PeriodTiming[]>([])
  
  const { toast } = useToast()

  const [problem, setProblem] = useState("")
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    if (!open) return
    const abort = new AbortController()
    async function loadSettings() {
      setLoading(true)
      setProblem("")
      setAvailable(false)
      try {
        const res = await fetch("/api/timetable/settings", {signal:abort.signal})
        if (!res.ok) throw new Error()
        const data = await res.json()
        if (abort.signal.aborted) return
        const first = data.start_time?.slice(0,5) || "08:45"
        const last = data.end_time?.slice(0,5) || "16:00"
        const count = data.period_timings?.length || data.number_of_periods || 5
        const length = data.period_duration_minutes || 60
        setStartTime(first)
        setEndTime(last)
        setDuration(length)
        setNumPeriods(count)
        setPeriodTimings(data.period_timings?.length ? data.period_timings : generatePeriods(first,last,count,length) ?? [])
        setAvailable(true)
      } catch {
        if (!abort.signal.aborted) setProblem("Unable to load saved periods. Close and reopen to retry.")
      } finally {
        if (!abort.signal.aborted) setLoading(false)
      }
    }
    void loadSettings()
    return () => abort.abort()
  }, [open])

  const handleAutoGenerate = () => {
    const generated = generatePeriods(startTime,endTime,numPeriods,duration)
    if (!generated) return setProblem("Choose a positive duration and period count that fit within the campus day.")
    setProblem("")
    setPeriodTimings(generated)
  }

  const handleSave = async () => {
    if (!available || saving) return
    const payload = periodSettings.safeParse({
      start_time:startTime+":00",end_time:endTime+":00",period_duration_minutes:duration,
      number_of_periods:numPeriods,period_timings:periodTimings,
    })
    if (!payload.success) return setProblem("Check the period count and use non-overlapping times within the campus day.")
    setSaving(true)
    setProblem("")
    try {
      const res = await fetch("/api/timetable/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload.data)
      })

      if (!res.ok) {
        const detail = await res.json().catch(()=>({}))
        throw new Error(detail.error || "Failed to save settings")
      }

      toast({
        title: "Success",
        description: "Timetable settings updated successfully",
      })
      onOpenChange(false)
    } catch (err: unknown) {
      setProblem(readErrorMessage(err) || "Failed to save settings")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="max-h-[92dvh] overflow-y-auto p-0 sm:max-w-xl rounded-3xl border border-slate-100 bg-white shadow-2xl">
        <div className="flex items-center justify-between px-6 py-5 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-[#6C63FF] flex items-center justify-center shadow-sm">
              <Settings className="w-5 h-5" />
            </div>
            <div>
              <DialogTitle className="text-base font-bold text-slate-900 font-['Plus_Jakarta_Sans']">Timetable Configuration</DialogTitle>
              <DialogDescription className="text-xs text-slate-600 mt-0.5">Set campus hours and period times using the 24-hour clock.</DialogDescription>
            </div>
          </div>
          <button aria-label="Close" onClick={() => onOpenChange(false)} className="w-8 h-8 rounded-xl border border-slate-100 flex items-center justify-center hover:bg-slate-50 transition">
            <X className="w-4 h-4 text-slate-500" />
          </button>
        </div>

        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <Loader2 className="w-8 h-8 text-[#6C63FF] animate-spin" />
            <p className="text-xs text-slate-400 font-medium">Loading configuration...</p>
          </div>
        ) : available && (
          <div className="p-6 space-y-6 max-h-[70vh] overflow-y-auto">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 block" htmlFor="period-startTime">College Start Time</label>
                <div className="relative">
                  <Clock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="time"
                    id="period-startTime" value={startTime}
                    onChange={e => setStartTime(e.target.value)}
                    className="w-full pl-9 pr-4 py-2.5 text-sm font-semibold border border-slate-100 rounded-2xl bg-slate-50/50 text-slate-800 outline-none hover:border-slate-200 focus:border-[#6C63FF] focus:bg-white transition"
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 block" htmlFor="period-endTime">College End Time</label>
                <div className="relative">
                  <Clock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <input
                    type="time"
                    id="period-endTime" value={endTime}
                    onChange={e => setEndTime(e.target.value)}
                    className="w-full pl-9 pr-4 py-2.5 text-sm font-semibold border border-slate-100 rounded-2xl bg-slate-50/50 text-slate-800 outline-none hover:border-slate-200 focus:border-[#6C63FF] focus:bg-white transition"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 block" htmlFor="period-duration">Period Duration (Minutes)</label>
                <input
                  type="number"
                  id="period-duration" value={duration}
                  onChange={e => setDuration(Number(e.target.value))}
                  className="w-full px-4 py-2.5 text-sm font-semibold border border-slate-100 rounded-2xl bg-slate-50/50 text-slate-800 outline-none hover:border-slate-200 focus:border-[#6C63FF] focus:bg-white transition"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-2 block" htmlFor="period-numPeriods">Number of Periods</label>
                <input
                  type="number"
                  id="period-numPeriods" value={numPeriods}
                  onChange={e => setNumPeriods(Number(e.target.value))}
                  className="w-full px-4 py-2.5 text-sm font-semibold border border-slate-100 rounded-2xl bg-slate-50/50 text-slate-800 outline-none hover:border-slate-200 focus:border-[#6C63FF] focus:bg-white transition"
                />
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={handleAutoGenerate}
                className="flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-indigo-600 bg-indigo-50 hover:bg-indigo-100 rounded-xl transition"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Auto-Generate Timings
              </button>
            </div>

            <div className="space-y-3">
              <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Period Timings Preview</label>
              <div className="space-y-3 bg-slate-50/50 border border-slate-100 rounded-2xl p-4">
                {periodTimings.map((p, index) => (
                  <div key={p.id} className="flex items-center gap-4">
                    <span className="text-xs font-bold text-slate-600 w-16">{p.label}</span>
                    <input
                      type="text"
                      aria-label={p.label+" time"} value={p.time}
                      onChange={e => {
                        const updated = [...periodTimings]
                        updated[index] = { ...p, time: e.target.value }
                        setPeriodTimings(updated)
                      }}
                      placeholder="e.g. 8:45 – 9:45"
                      className="flex-1 px-3 py-1.5 text-xs font-semibold border border-slate-150 rounded-xl bg-white text-slate-800 outline-none focus:border-[#6C63FF] transition"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {problem && <p role="alert" className="px-6 py-2 text-sm text-red-800">{problem}</p>}
        <div className="flex items-center gap-3 px-6 py-4 border-t border-slate-100 bg-slate-50/30">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="flex-1 py-2.5 text-xs font-semibold text-slate-600 bg-white border border-slate-100 rounded-xl hover:bg-slate-50 transition"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || loading || !available}
            className="flex-[2] py-2.5 text-xs font-bold text-white bg-gradient-to-r from-[var(--primary)] to-[var(--secondary)] hover:from-[var(--primary-600)] hover:to-[var(--primary-700)] rounded-xl shadow-sm flex items-center justify-center gap-2 transition disabled:opacity-50"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save Settings
          </button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
