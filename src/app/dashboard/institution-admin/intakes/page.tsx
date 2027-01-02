"use client"

import { useCallback, useEffect, useState } from "react"
import { FolderKanban, Search, Plus, Calendar, Users } from "lucide-react"
import { useDashboardSession } from "@/components/dashboard-session-provider"
import { supabase } from "@/lib/supabase"

type IntakeItem = {
  id: string
  name: string
  start_date: string
  end_date: string
  capacity: number | null
  confirmed_count: number
  admissions_open: boolean
}

const fields = "id, name, start_date, end_date, capacity, confirmed_count, admissions_open"

export default function IntakesPage() {
  const [intakes, setIntakes] = useState<IntakeItem[]>([])
  const [search, setSearch] = useState("")
  const [showAdd, setShowAdd] = useState(false)
  const [newName, setNewName] = useState("")
  const [newStart, setNewStart] = useState("")
  const [newEnd, setNewEnd] = useState("")
  const [capacity, setCapacity] = useState("")
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const actor = useDashboardSession()
  const campus = actor?.institution_id
  const enabled = actor && campus && actor.is_active && !actor.isImpersonating &&
    actor.role === "INSTITUTION_ADMIN" && actor.features.includes("intake_cohorts")

  const loadIntakes = useCallback(async () => {
    if (!enabled || !campus) return
    setLoading(true)
    setError("")
    const result = await supabase.from("intakes").select(fields)
      .eq("institution_id", campus).order("start_date")
    if (result.error) setError("Could not load cohorts. Please try again.")
    else setIntakes(result.data)
    setLoading(false)
  }, [campus, enabled])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadIntakes()
  }, [loadIntakes])

  if (!enabled) return <p role="alert" className="p-6">Intake management is unavailable.</p>

  async function handleCreateIntake(e: React.FormEvent) {
    e.preventDefault()
    if (saving || !campus) return
    if (!newName.trim()) return setError("Enter a cohort name.")
    if (!newStart || !newEnd || newStart >= newEnd) return setError("End date must be after start date.")
    const limit = capacity === "" ? null : Number(capacity)
    if (limit !== null && (!Number.isInteger(limit) || limit < 1)) {
      return setError("Enter a positive number of seats or leave capacity blank.")
    }
    setError("")
    setSaving(true)
    const { data, error } = await supabase.from("intakes").insert({
      institution_id: campus,
      name: newName.trim(),
      start_date: newStart,
      end_date: newEnd,
      capacity: limit,
      admissions_open: false,
    }).select(fields).single()
    setSaving(false)
    if (error || !data) return setError("Cohort was not saved. Check the dates and try again.")
    setIntakes(previous => [data, ...previous])
    setNewName("")
    setNewStart("")
    setNewEnd("")
    setCapacity("")
    setShowAdd(false)
  }

  async function toggle(item: IntakeItem) {
    if (saving) return
    setSaving(true)
    setError("")
    const { data, error } = await supabase.from("intakes")
      .update({ admissions_open: !item.admissions_open })
      .eq("id", item.id).eq("institution_id", campus).eq("admissions_open", item.admissions_open)
      .select(fields).single()
    setSaving(false)
    if (error || !data) return setError("The cohort may have changed. Refresh the list and try again.")
    setIntakes(previous => previous.map(row => row.id === item.id ? data : row))
  }

  const filtered = intakes.filter((i) => i.name.toLowerCase().includes(search.toLowerCase()))

  return (
    <div className="space-y-6 p-6 font-sans">
      <div className="flex justify-between items-start">
        <div>
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">Intake Cohorts</h1>
          <p className="text-xs text-slate-500 mt-1">New cohorts start closed. Only confirmed enrolments take a seat.</p>
        </div>
        <button
          onClick={() => setShowAdd(!showAdd)}
          className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl transition shadow-sm"
        >
          <Plus size={14} /> Create Cohort
        </button>
      </div>

      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {loading && <p role="status">Loading cohorts…</p>}
      {error && !showAdd && <button onClick={() => void loadIntakes()}>Refresh cohorts</button>}
      {showAdd && (
        <form onSubmit={handleCreateIntake} className="bg-white p-6 border border-slate-100 rounded-3xl shadow-sm space-y-4 max-w-xl">
          <h3 className="font-bold text-slate-800 text-sm">New Cohort Intake</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label htmlFor="intake-name" className="block text-xs font-bold text-slate-500 mb-1">Cohort Name</label>
              <input id="intake-name"
                required
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. GDM - January 2026 Cohort"
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-100 rounded-xl outline-none"
              />
            </div>
            <div>
              <label htmlFor="intake-start" className="block text-xs font-bold text-slate-500 mb-1">Start Date</label>
              <input id="intake-start"
                required
                type="date"
                value={newStart}
                onChange={(e) => setNewStart(e.target.value)}
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-100 rounded-xl outline-none"
              />
            </div>
            <div>
              <label htmlFor="intake-end" className="block text-xs font-bold text-slate-500 mb-1">End Date</label>
              <input id="intake-end"
                required
                type="date"
                value={newEnd}
                onChange={(e) => setNewEnd(e.target.value)}
                className="w-full text-xs p-2.5 bg-slate-50 border border-slate-100 rounded-xl outline-none"
              />
            </div>
          </div>
          <label className="block text-xs font-semibold text-slate-700">
            Capacity (optional)
            <input type="number" min="1" step="1" value={capacity} onChange={e => setCapacity(e.target.value)}
              placeholder="Unlimited" className="mt-1 w-full rounded-xl border border-slate-200 p-2.5" />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="px-3.5 py-2 border border-slate-100 rounded-xl text-xs font-semibold hover:bg-slate-50 transition"
            >
              Cancel
            </button>
            <button
              type="submit" disabled={saving}
              className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-semibold transition"
            >
              Create
            </button>
          </div>
        </form>
      )}

      <div className="flex gap-2 bg-white p-3 rounded-2xl border border-slate-100 shadow-sm max-w-md">
        <Search size={18} className="text-slate-400 self-center ml-2" />
        <input
          type="text"
          aria-label="Search cohorts" placeholder="Search academic intakes..."
          className="w-full text-sm outline-none border-none bg-transparent"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {filtered.length === 0 && !loading && !error ? (
          <div className="col-span-full rounded-3xl border border-dashed border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            {search ? "No matching cohorts." : "No intake cohorts have been created yet."}
          </div>
        ) : (
          filtered.map((item) => (
            <div key={item.id} className="bg-white rounded-3xl border border-slate-100 shadow-sm p-6 space-y-4 hover:border-slate-200 transition-all">
              <div className="flex items-start justify-between">
                <div className="p-2.5 bg-indigo-50 text-indigo-600 rounded-2xl">
                  <FolderKanban size={20} />
                </div>
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{item.capacity === null ? "Unlimited capacity" : `${item.capacity} seats`}</span>
              </div>

              <div>
                <h4 className="font-bold text-slate-800 text-sm leading-tight">{item.name}</h4>
                <div className="flex items-center gap-1.5 mt-2 text-xs text-slate-400">
                  <Calendar size={13} />
                  <span>{item.start_date} to {item.end_date}</span>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-50 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                  <Users size={14} className="text-slate-400" />
                  <span>{item.confirmed_count} confirmed</span>
                </div>
                <span className="text-[10px] font-bold bg-slate-50 text-slate-500 py-1 px-2.5 rounded-lg uppercase">
                  {!item.admissions_open ? "Closed" : item.capacity !== null && item.confirmed_count >= item.capacity ? "Full" : "Open"}
                </span>
              </div>
              <button type="button" disabled={saving} onClick={() => void toggle(item)}
                aria-label={`${item.admissions_open ? "Close" : "Open"} admissions for ${item.name}`}
                className="mt-3 rounded-xl border border-indigo-200 px-3 py-2 text-sm font-medium text-indigo-700 disabled:opacity-50">
                {item.admissions_open ? "Close admissions" : "Open admissions"}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
