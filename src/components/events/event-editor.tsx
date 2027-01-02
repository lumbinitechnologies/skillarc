"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import type { EventBoard } from "./event-board"

export const inputStyle = "block w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal text-slate-900 focus:border-orange-600 focus:outline-2 focus:outline-offset-2 focus:outline-orange-600 disabled:bg-slate-100"
function campusNow(zone: string) {
  const formatted = new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date())
  const parts = Object.fromEntries(formatted.map(({ type, value }) => [type, value]))
  return parts.year + "-" + parts.month + "-" + parts.day + "T" + parts.hour + ":" + parts.minute
}

export function EventEditor({ model }: { model: EventBoard }) {
  const { event, data, busy, change, back } = model
  const campuses = data!.campuses.filter(site => site.can_create)
  const [site, setSite] = useState(event?.institution_id ?? (campuses.length === 1 ? campuses[0].id : ""))
  const [department, setDepartment] = useState(event?.department_id ?? "")
  const [title, setTitle] = useState(event?.title ?? "")
  const [venue, setVenue] = useState(event?.venue ?? "")
  const [day, setDay] = useState(event?.event_date?.slice(0, 10) ?? "")
  const [time, setTime] = useState(event?.event_date?.slice(11, 16) ?? "")
  const [capacity, setCapacity] = useState(event?.capacity?.toString() ?? "")
  const [tags, setTags] = useState(event?.tags.join(", ") ?? "")
  const [description, setDescription] = useState(event?.description ?? "")
  const [preview, setPreview] = useState(false)
  const campus = campuses.find(entry => entry.id === site)
  const departments = data!.departments.filter(entry => entry.institution_id === site)
  const wall = day + "T" + time
  const choices = [...new Set(tags.split(",").map(tag => tag.trim()).filter(Boolean))]
  const seats = Number(capacity)
  const minimum = Math.max(event?.registered ?? 0, 1)
  const dateOk = !!(day && time && campus?.zone && wall > campusNow(campus.zone))
  const capacityOk = Number.isInteger(seats) && seats >= minimum && seats <= 2147483647
  const tagsOk = choices.length <= 10 && choices.every(tag => tag.length <= 40)
  const valid = !!title.trim() && !!venue.trim() && capacityOk && dateOk && tagsOk
  return <form className="min-w-0 space-y-4" onSubmit={e => {
    e.preventDefault()
    if (valid) void change(event ? "edit" : "create", { institution_id: site, department_id: department || null,
      event_date: wall, capacity: seats, title, venue, tags: choices, description })
  }}>
    <fieldset className="grid min-w-0 gap-4 text-sm font-semibold text-slate-700 sm:grid-cols-2 [&_label]:grid [&_label]:min-w-0 [&_label]:gap-1.5" disabled={busy}>
      <label>Event campus
        <select required className={inputStyle} disabled={!!event} value={site} onChange={e => {
          setSite(e.target.value)
          setDepartment("")
        }}>
          <option value="">Choose a campus</option>
          {campuses.map(item => <option key={item.id} value={item.id}>{item.name || "Unnamed campus"}</option>)}
        </select>
      </label>
      <label>Department
        <select className={inputStyle} value={department} onChange={e => setDepartment(e.target.value)}>
          <option value="">All departments</option>
          {departments.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
      </label>
      <label className="sm:col-span-2">Event title
        <input required className={inputStyle} maxLength={180} value={title} onChange={e => setTitle(e.target.value)}/>
      </label>
      <label>Event date
        <input required className={inputStyle} type="date" value={day} onChange={e => setDay(e.target.value)}/>
      </label>
      <label>Start time
        <input required className={inputStyle} type="time" value={time} onChange={e => setTime(e.target.value)}/>
      </label>
      <p className="text-xs font-normal sm:col-span-2" role="status">{campus?.zone ?
        (day && time && !dateOk ? "Choose a future time in " : "Local time in ") + campus.zone + "." :
        campus ? "Set a campus time zone before scheduling events." : "Choose the campus to confirm its local time."}</p>
      <label>Venue<input required className={inputStyle} maxLength={180} value={venue} onChange={e => setVenue(e.target.value)}/></label>
      <label>Capacity<input required className={inputStyle} min={minimum} max={2147483647} type="number"
        aria-invalid={!!capacity && !capacityOk} value={capacity} onChange={e => setCapacity(e.target.value)}/></label>
      {!!capacity && !capacityOk && <p role="alert" className="text-rose-700 sm:col-span-2">Enter a whole number of at least {minimum} seats.</p>}
      <label className="sm:col-span-2">Description
        <textarea className={inputStyle} rows={3} maxLength={4000} value={description} onChange={e => setDescription(e.target.value)}/>
      </label>
      <label className="sm:col-span-2">Tags
        <input className={inputStyle} placeholder="Workshop, exhibition" value={tags} maxLength={430} onChange={e => setTags(e.target.value)}/>
      </label>
      {!tagsOk && <p role="alert" className="text-rose-700 sm:col-span-2">Use up to ten tags of at most 40 characters each.</p>}
    </fieldset>
    <p className="text-xs leading-5 text-slate-600">Everyone at this campus can read the details, including the department and tags. Leave personal contact information out. You can add photos after saving.</p>
    {preview && <section aria-label="Event preview" className="space-y-2 rounded-2xl bg-orange-50 p-4 text-slate-800 [overflow-wrap:anywhere]">
      <h3 className="text-base font-bold">{title}</h3>
      <p>{day} · {time} {campus?.zone} · {venue}</p>
      <p>{campus?.name} · {seats} seats</p>
      <p className="whitespace-pre-line">{description}</p>
      <p>{choices.join(" · ")}</p>
    </section>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button type="button" disabled={busy} variant="outline" onClick={back}>Cancel</Button>
      <Button type="button" disabled={busy || !valid} variant="outline" onClick={() => setPreview(!preview)}>{preview ? "Hide preview" : "Preview event"}</Button>
      <Button type="submit" disabled={busy || !valid}>{event ? "Save changes" : "Publish event"}</Button>
    </div>
  </form>
}
