"use client"

import type { RefObject } from "react"
import { CalendarDays, MapPin, Users } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { type Activity, type EventBoard, type Mode } from "./event-board"
import { EventEditor } from "./event-editor"
import { ActivityPhotos, PhotoViewer } from "./event-photos"

export function when(item: Activity) {
  if (!item.event_date || !item.starts) return "Time to be confirmed"
  return item.event_date.slice(0, 10) + " · " + item.event_date.slice(11, 16) + " " + item.zone
}
export function eventStatus(item: Activity) {
  if (item.state === "CANCELLED") return "Event cancelled"
  if (item.state === "CLOSED") return "Registration closed"
  if (!item.starts) return "Schedule pending"
  if (!item.future) return "Registration ended"
  if (!item.capacity) return "Capacity pending"
  return item.registered >= item.capacity ? "Full" : "Registration open"
}

const headings: Record<Exclude<Mode, "details">, string> = {
  new: "Schedule event", edit: "Edit event", register: "Register for event", pass: "Entry pass",
  withdraw: "Withdraw registration", close: "Close registration", cancel: "Cancel event",
  roster: "Participants", gallery: "Event photos", remove: "Remove photo",
}
function Details({ model }: { model: EventBoard }) {
  const item = model.event!
  const { open, change, busy } = model
  const cancelled = item.state === "CANCELLED"
  return <>
    <div className="grid gap-2 rounded-2xl bg-slate-50 p-4 text-sm text-slate-700 [&_p]:flex [&_p]:items-center [&_p]:gap-2 [&_svg]:shrink-0">
      <p><CalendarDays size={16}/>{when(item)}</p>
      <p><MapPin size={16}/><span>{item.venue || "Venue to be confirmed"}</span></p>
      <p><Users size={16}/>{item.capacity ? item.registered + " of " + item.capacity + " seats" : item.registered + " registered"}</p>
      <p className="font-bold text-slate-900">{eventStatus(item)}</p>
    </div>
    {item.description && <p className="whitespace-pre-line leading-6">{item.description}</p>}
    {(item.department || !!item.tags.length) && <p className="text-sm font-medium text-slate-600">{[item.department, ...item.tags].filter(Boolean).join(" · ")}</p>}
    {item.can_attend && <div className="flex flex-wrap gap-2">
      {item.can_register && <Button onClick={() => open("register")}>Register for event</Button>}
      {!!item.ticket && <>
        {!cancelled && <Button onClick={() => void model.showPass()}>View entry pass</Button>}
        <Button variant="outline" onClick={() => open("withdraw")}>Withdraw registration</Button>
      </>}
    </div>}
    {item.can_manage && <section className="space-y-2">
      <h3 className="font-bold">Organizer controls</h3>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => void model.roster()}>Participants</Button>
        {cancelled ? <Button variant="outline" onClick={() => void change("restore")}>Restore to closed</Button> : <>
          <Button variant="outline" onClick={() => open("edit")}>Edit event</Button>
          {item.state === "OPEN" ? <Button variant="outline" onClick={() => open("close")}>Close registration</Button> :
            <Button variant="outline" disabled={!item.capacity || !item.future} onClick={() => void change("open")}>Reopen registration</Button>}
          <Button variant="destructive" onClick={() => open("cancel")}>Cancel event</Button>
        </>}
      </div>
      {!item.capacity && !cancelled && <p>Confirm the start time and capacity in Edit event before taking bookings.</p>}
    </section>}
    <ActivityPhotos model={model}/>
    <Button variant="outline" onClick={() => void model.refresh()}>Refresh event</Button>
  </>
}

function Roster({ model }: { model: EventBoard }) {
  return <div className="space-y-4">
    <p>Only authorized organizers and administrators can view these registrations.</p>
    {model.participants && (model.participants.length ? <ol className="divide-y divide-slate-200">
      {model.participants.map((person, index) => <li key={index} className="flex flex-wrap justify-between gap-2 py-3">
        <strong>{person.name || "Unnamed participant"}</strong>
        <span>{person.registered_at ? new Date(person.registered_at).toLocaleString("en-GB", {
          timeZone: model.event?.zone || "UTC", timeZoneName: "short",
        }) : "Time unavailable"}</span>
      </li>)}
    </ol> : <p>No current registrations.</p>)}
    <Button variant="outline" onClick={() => void model.roster()}>Refresh participants</Button>
  </div>
}

function EntryPass({ model }: { model: EventBoard }) {
  const item = model.event!
  return <div className="space-y-4">
    <style>{`@media print {
      body:has([data-event-pass]) > :not([data-slot=dialog-content]) {display:none!important}
      [data-slot=dialog-content]:has([data-event-pass]) {position:static;translate:none;transform:none;max-height:none;box-shadow:none}
      [data-event-pass] {break-inside:avoid}
    }`}</style>
    <section data-event-pass className="space-y-3 rounded-2xl border border-slate-300 p-5">
      <h3 className="text-xl font-bold">{item.title}</h3>
      <p>{item.campus} · {item.venue}</p>
      <p>{when(item)}</p>
      <p className="border-t border-dashed border-slate-300 pt-4 text-lg font-bold">{model.data?.name || "Registered attendee"}</p>
      <p className="font-mono text-sm">{item.ticket}</p>
      <p className="text-xs text-slate-600">Keep this reference private. Check the current event status before travelling.</p>
    </section>
    <Button className="print:hidden" onClick={() => void model.showPass(true)}>Print pass</Button>
  </div>
}

const prompts = {
  register: ["Confirm registration", "Cancel", "Reserve one place for yourself. Organizers and authorized administrators can see your name."],
  withdraw: ["Confirm withdrawal", "Keep registration", "This releases your place and invalidates your entry pass."],
  close: ["Confirm closure", "Keep registration open", "Existing reservations stay valid. No one can reserve a new place until you reopen registration."],
  cancel: ["Confirm cancellation", "Keep event", "Entry passes will no longer be valid. You can restore the event with registration closed."],
  remove: ["Confirm removal", "Keep photo", "Remove the photo from this event and revoke the download link."],
}
function Confirmation({ model }: { model: EventBoard }) {
  const item = model.event!
  const action = model.mode as keyof typeof prompts
  const [confirm, cancel, prompt] = prompts[action]
  return <div className="space-y-4">
    <p className="font-medium">{item.venue} · {when(item)}</p>
    <p>{prompt}</p>
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" onClick={model.back}>{cancel}</Button>
      <Button variant={action === "register" || action === "close" ? "default" : "destructive"}
        onClick={() => void model.change(action, action === "remove" ? { media_id: model.selectedPhoto } : {})}>{confirm}</Button>
    </div>
  </div>
}

export function EventDialog({ model, trigger }: { model: EventBoard; trigger: RefObject<HTMLElement | null> }) {
  const { mode, event, busy } = model
  if (!mode || (!event && mode !== "new")) return null
  const heading = mode === "details" ? event!.title : headings[mode]
  return <Dialog open onOpenChange={next => { if (!next) model.back() }}>
    <DialogContent className="max-h-[90dvh] min-w-0 grid-cols-[minmax(0,1fr)] overflow-y-auto text-slate-800 [overflow-wrap:anywhere] sm:max-w-xl [&_button]:min-h-10"
      showCloseButton={!busy && mode !== "pass"}
      onCloseAutoFocus={e => {
        e.preventDefault()
        trigger.current?.focus()
      }}>
      <div className="pr-10">
        <DialogTitle className="text-xl leading-snug" aria-live="polite">{heading}</DialogTitle>
        <DialogDescription className="text-sm text-slate-600">
          {mode === "new" ? "Create a campus activity." : mode === "details" ? event?.campus : event?.title}
        </DialogDescription>
      </div>
      <fieldset className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" disabled={busy}>
        {mode === "new" || mode === "edit" ? <EventEditor model={model}/> :
          mode === "details" ? <Details model={model}/> :
          mode === "pass" ? <EntryPass model={model}/> :
          mode === "gallery" ? <PhotoViewer model={model}/> :
          mode === "roster" ? <Roster model={model}/> : <Confirmation model={model}/>}
      </fieldset>
      {busy && <p role="status">Checking the latest event details…</p>}
      {model.notice && <p role="status">{model.notice}</p>}
      {model.error && <div role="alert" className="grid gap-3 rounded-xl bg-rose-50 p-3 text-rose-900">
        <p>{model.error}</p>
        <Button variant="outline" disabled={busy} onClick={() => void model.refresh()}>Reload events</Button>
      </div>}
      {["pass", "roster", "gallery"].includes(mode) && <Button variant="outline" disabled={busy}
        className="print:hidden" onClick={model.back}>Back to event</Button>}
    </DialogContent>
  </Dialog>
}
