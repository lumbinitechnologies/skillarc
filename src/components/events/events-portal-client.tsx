"use client"

import { useRef, useState } from "react"
import { ArrowLeft, ArrowRight, CalendarDays, LayoutGrid, List, Plus, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useDashboardSession } from "@/components/dashboard-session-provider"
import type { EventsDashboardData } from "@/lib/dashboard-read-model-types"
import { type Activity, useEventBoard } from "./event-board"
import { EventDialog, eventStatus, when } from "./event-dialog"
import { inputStyle } from "./event-editor"
import { EventImage } from "./event-photos"

function Month({ date, events, choose }: { date: string; events: Activity[]; choose: (value: string) => void }) {
  const [month, setMonth] = useState(() => (date || new Date().toISOString()).slice(0, 7))
  const first = new Date(month + "-01T00:00:00Z")
  const shift = (delta: number) => new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + delta, 1))
  const length = new Date(+shift(1) - 86400000).getUTCDate()
  const name = first.toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" })
  return <section aria-label="Monthly events" className="max-w-lg space-y-3 rounded-2xl border border-slate-200 bg-white p-3">
    <div className="flex items-center justify-between">
      <Button variant="ghost" aria-label="Previous month" onClick={() => setMonth(shift(-1).toISOString().slice(0, 7))}><ArrowLeft/></Button>
      <h2 className="font-semibold" aria-live="polite">{name}</h2>
      <Button variant="ghost" aria-label="Next month" onClick={() => setMonth(shift(1).toISOString().slice(0, 7))}><ArrowRight/></Button>
    </div>
    <div className="grid grid-cols-7 gap-1 text-center text-sm">
      {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map(day => <span className="text-xs font-semibold text-slate-500" key={day}>{day}</span>)}
      {Array.from({ length: first.getUTCDay() }, (_, index) => <span key={"space" + index}/>)}
      {Array.from({ length }, (_, index) => {
        const value = month + "-" + String(index + 1).padStart(2, "0")
        const count = events.filter(item => item.event_date?.startsWith(value)).length
        return <button key={value} aria-label={value + ", " + count + (count === 1 ? " event" : " events")}
          aria-pressed={date === value} className={"min-h-10 rounded-lg focus-visible:outline-2 focus-visible:outline-orange-600 " +
            (value === date ? "bg-slate-900 text-white" : count ? "bg-orange-100 font-bold text-orange-900" : "text-slate-600 hover:bg-slate-100")}
          onClick={() => choose(value === date ? "" : value)}>{index + 1}</button>
      })}
    </div>
  </section>
}

function EventCard({ item, list, show }: { item: Activity; list: boolean; show: (trigger: HTMLElement) => void }) {
  const photo = item.photos.find(entry => entry.kind === "cover")
  const day = item.event_date?.slice(8, 10)
  const month = item.starts && item.event_date ? new Date(item.event_date.slice(0, 10) + "T00:00:00Z")
    .toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : null
  return <article className="relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition-colors hover:border-orange-400 focus-within:ring-2 focus-within:ring-orange-600">
    {photo && !list && <EventImage event={item} photo={photo} alt="" className="h-36 w-full object-cover"/>}
    <div className="flex flex-1 gap-4 p-4 sm:p-5">
      <div aria-hidden="true" className="flex h-16 w-14 shrink-0 flex-col items-center justify-center rounded-2xl bg-orange-50 text-orange-900">
        {month ? <><span className="text-xl font-bold leading-tight">{day}</span><span className="text-xs font-bold uppercase">{month}</span></> : <CalendarDays/>}
      </div>
      <div className="min-w-0 flex-1 space-y-2 [overflow-wrap:anywhere]">
        <p className="text-xs font-semibold text-slate-600">{item.campus}</p>
        <h4 className="text-base font-bold leading-snug text-slate-900">
          <button className="block w-full text-left outline-none after:absolute after:inset-0" onClick={e => show(e.currentTarget)}>{item.title}</button>
        </h4>
        <div className="space-y-1 text-sm text-slate-600">
          <p>{when(item)}</p>
          {item.venue && <p>{item.venue}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1 text-xs font-semibold text-slate-700">
          <span className="rounded-lg bg-slate-100 px-2 py-1.5">{eventStatus(item)}</span>
          {item.ticket && item.state !== "CANCELLED" && <span className="text-emerald-800">Registered</span>}
          {!!item.capacity && <span>{item.registered} of {item.capacity}</span>}
        </div>
      </div>
    </div>
  </article>
}

export default function EventsPortalClient({ initialData }: { initialData: EventsDashboardData | null }) {
  const session = useDashboardSession()
  const model = useEventBoard(initialData)
  const { data, busy, open, refresh } = model
  const trigger = useRef<HTMLElement | null>(null)
  const [query, setQuery] = useState("")
  const [date, setDate] = useState("")
  const [department, setDepartment] = useState("")
  const [site, setSite] = useState("")
  const [view, setView] = useState("all")
  const [list, setList] = useState(false)
  const [calendar, setCalendar] = useState(false)
  if (!data || data.role !== session?.role) {
    return <section className="space-y-4 p-6">
      <h1 className="text-2xl font-bold">Events</h1>
      <p role="alert">{model.error || "Events are unavailable for this account."}</p>
      <Button disabled={busy} variant="outline" onClick={() => void refresh()}>Refresh events</Button>
    </section>
  }
  const creators = data.campuses.filter(item => item.can_create)
  const departments = new Map(data.events.filter(item => item.department_id && item.department && (!site || item.institution_id === site))
    .map(entry => [entry.department_id!, entry.department!]))
  const text = query.trim().toLowerCase()
  const matching = data.events.filter(item =>
    (!site || item.institution_id === site) && (!department || item.department_id === department) &&
    (view === "all" || (view === "upcoming" && item.future && item.state !== "CANCELLED") ||
      (view === "completed" && !!item.starts && !item.future && item.state !== "CANCELLED") ||
      (view === "reservations" && !!item.ticket) || (view === "managed" && item.can_manage)) &&
    [item.title, item.campus, item.venue, item.department, ...item.tags].join(" ").toLowerCase().includes(text))
  const events = matching.filter(item => !date || item.event_date?.startsWith(date))
  return <section aria-label="Campus events" className="mx-auto max-w-7xl space-y-6 p-4 text-slate-900 sm:p-7 [&_button[data-slot=button]]:min-h-10">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Campus events</h1>
        <p className="text-sm text-slate-600">Activities, reservations and photos. Times follow the event campus.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void refresh()}><RefreshCw/>Refresh events</Button>
        {creators.some(campus => campus.zone) && <Button className="rounded-xl bg-slate-900 px-4 text-white hover:bg-slate-700" disabled={busy}
          onClick={e => { trigger.current = e.currentTarget; open("new") }}><Plus/>Schedule Event</Button>}
      </div>
    </header>
    {!!creators.length && creators.every(campus => !campus.zone) && <p>Set a campus time zone before scheduling events.</p>}
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-end gap-3 text-xs font-semibold text-slate-700 [&_label]:grid [&_label]:min-w-0 [&_label]:gap-1.5">
        <label className="w-full sm:flex-[2_0_240px]">Search events
          <input className={inputStyle} type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Title, venue or tag"/>
        </label>
        <label className="grow">Filter by date
          <input className={inputStyle} type="date" value={date} onChange={e => setDate(e.target.value)}/>
        </label>
        {data.campuses.length > 1 && <label className="grow">Filter by campus
          <select className={inputStyle} value={site} onChange={e => { setSite(e.target.value); setDepartment("") }}>
            <option value="">All campuses</option>
            {data.campuses.map(entry => <option key={entry.id} value={entry.id}>{entry.name || "Unnamed campus"}</option>)}
          </select>
        </label>}
        {!!departments.size && <label className="grow">Filter by department
          <select className={inputStyle} value={department} onChange={e => setDepartment(e.target.value)}>
            <option value="">All departments</option>
            {[...departments].map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
        </label>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Event collection" className={inputStyle + " w-auto max-w-full"} value={view} onChange={e => setView(e.target.value)}>
          <option value="all">All events</option><option value="upcoming">Upcoming</option>
          <option value="completed">Past events</option><option value="reservations">My registrations</option>
          {!!creators.length && <option value="managed">Events I manage</option>}
        </select>
        <Button variant="ghost" onClick={() => {setQuery(""); setDate(""); setDepartment(""); setSite(""); setView("all")}}>Clear filters</Button>
        <div className="flex flex-wrap gap-1 sm:ml-auto">
          <Button variant="outline" aria-pressed={calendar} onClick={() => setCalendar(!calendar)}><CalendarDays/>Calendar</Button>
          <Button variant={list ? "outline" : "default"} aria-label="Grid view" aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid/></Button>
          <Button variant={list ? "default" : "outline"} aria-label="List view" aria-pressed={list} onClick={() => setList(true)}><List/></Button>
        </div>
      </div>
      {calendar && <Month key={date.slice(0, 7)} date={date} events={matching} choose={setDate}/>}
    </div>
    {!model.mode && model.error && <p role="alert" className="text-rose-800">{model.error}</p>}
    {!model.mode && <p role="status" className="text-sm text-slate-600">{busy ? "Checking events…" : model.notice ||
      (events.length === 0 ? (data.events.length ? "No matching events." : "No campus events yet.") :
        events.length + (events.length === 1 ? " event" : " events"))}</p>}
    <div className={list ? "grid gap-3" : "grid gap-4 md:grid-cols-2 xl:grid-cols-3"}>
      {events.map(item => <EventCard item={item} list={list} key={item.id} show={element => {
        trigger.current = element
        open("details", item.id)
      }}/>)}
    </div>
    <EventDialog model={model} trigger={trigger}/>
  </section>
}
