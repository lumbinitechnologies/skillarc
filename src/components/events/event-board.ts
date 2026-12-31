"use client"

import { useRef, useState } from "react"
import type { DashboardEvent, EventPhoto, EventsDashboardData } from "@/lib/dashboard-read-model-types"

export type Activity = DashboardEvent
export type Mode = "new" | "edit" | "details" | "register" | "pass" | "withdraw" | "close" | "cancel" |
  "roster" | "gallery" | "remove"

type Participant = { name: string | null; registered_at: string | null }
type Change = "create" | "edit" | "register" | "withdraw" | "open" | "close" | "cancel" | "restore" | "remove"
type Receipt = { id: string; ticket?: string; revision?: number }
const base = "/api/events"
export const photoUrl = (item: Activity, photo: EventPhoto) =>
  base + "/upload?event_id=" + item.id + "&photo=" + photo.id

class EventFailure extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...init })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data) throw new EventFailure(data?.error || "Unable to check events.", response.status)
  return data
}

export type EventBoard = ReturnType<typeof useEventBoard>
export function useEventBoard(initialData: EventsDashboardData | null) {
  const [data, setData] = useState(initialData)
  const [mode, setMode] = useState<Mode | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [selectedPhoto, setSelectedPhoto] = useState<string | null>(null)
  const [participants, setParticipants] = useState<Participant[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const pending = useRef(false)
  const retry = useRef<{ signature: string; key: string } | null>(null)
  const event = data?.events.find(entry => entry.id === active)

  function open(next: Mode | null, key = active, photo: string | null = null) {
    if (pending.current) return
    setError("")
    setNotice("")
    setParticipants(null)
    setSelectedPhoto(photo)
    setActive(next === "new" || !next ? null : key)
    setMode(next)
  }

  function back() {
    if (mode === "new" || mode === "details" || !event) open(null)
    else open("details")
  }

  async function run(action: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError("")
    setNotice("")
    try {
      await action()
    } catch (err) {
      setParticipants(null)
      if (err instanceof EventFailure && [401, 403, 404].includes(err.status)) {
        setData(null)
        setMode(null)
        setActive(null)
        retry.current = null
      }
      if (err instanceof EventFailure && err.status < 500) retry.current = null
      setError(err instanceof EventFailure ? err.message : "Connection interrupted. Retry or refresh to check what was saved.")
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  async function reload() {
    const current = await request<EventsDashboardData>("/api/dashboard/events")
    setData(current)
    setParticipants(null)
    return current
  }

  function refresh() {
    return run(async () => {
      const current = await reload()
      const item = current.events.find(value => value.id === active)
      setMode(item ? "details" : null)
      retry.current = null
      setNotice("Events refreshed.")
    })
  }

  function roster() {
    if (!event) return
    setMode("roster")
    setParticipants(null)
    return run(async () => {
      const result = await request<{ participants: Participant[] }>(base + "/" + event.id + "?roster=1")
      setParticipants(result.participants)
    })
  }

  function showPass(print = false) {
    return run(async () => {
      const item = (await reload()).events.find(value => value.id === active)
      if (!item?.ticket || item.state === "CANCELLED" || item.ticket !== event?.ticket) {
        setMode(item ? "details" : null)
        throw new EventFailure("This entry pass is no longer available.", 409)
      }
      setMode("pass")
      if (print) window.requestAnimationFrame(() => window.print())
    })
  }

  function change(action: Change, details: Record<string, unknown> = {}) {
    return run(async () => {
      if (action !== "create" && !event) return
      const booking = action === "register" || action === "withdraw"
      const path = action === "create" ? base : action === "remove" ? base + "/upload" :
        booking ? base + "/register" : base + "/" + event!.id
      const method = ["cancel", "withdraw", "remove"].includes(action) ? "DELETE" :
        ["create", "register"].includes(action) ? "POST" : "PATCH"
      const values = {
        ...details,
        ...(booking || action === "remove" ? { event_id: event!.id } : {}),
        ...(action === "withdraw" ? { ticket: event!.ticket } : { version: event?.revision }),
        ...(method === "PATCH" ? { action } : {}),
      }
      // A retry after a lost confirmation must not allocate again.
      const signature = JSON.stringify([method, path, values])
      if (retry.current?.signature !== signature) retry.current = { signature, key: crypto.randomUUID() }
      const receipt = await request<Receipt>(path, {
        method, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, request: retry.current.key }),
      })
      const current = await reload()
      retry.current = null
      if (action === "create") {
        setMode(null)
        setNotice("Event published.")
        return
      }
      const item = current.events.find(value => value.id === active)
      setMode(item ? "details" : null)
      if (action === "register") {
        if (!item?.ticket || item.ticket !== receipt.ticket || item.state === "CANCELLED") {
          throw new EventFailure("Check your current registration before trying again.", 409)
        }
        setMode("pass")
      }
      setSelectedPhoto(null)
    })
  }

  function upload(kind: EventPhoto["kind"], files: File[], caption: string, reset: () => void) {
    if (!event) return
    return run(async () => {
      let revision = event.revision
      let completed = 0
      try {
        for (const file of files) {
          const body = new FormData()
          body.append("file", file)
          body.append("event_id", event.id)
          body.append("caption", caption)
          body.append("version", String(revision))
          body.append("type", kind)
          const saved = await request<Receipt>(base + "/upload", { method: "POST", body })
          if (!saved.revision) throw new EventFailure("Refresh to check the saved photos.", 503)
          revision = saved.revision
          completed++
        }
      } finally {
        // Do not silently submit the first photos again if a later upload fails.
        reset()
        if (completed) await reload()
        if (completed < files.length) setNotice(completed + " of " + files.length + " photos confirmed. Refresh before adding more.")
      }
    })
  }

  return { event, data, busy, notice, error, mode, open, back, refresh, change, roster, participants, showPass,
    upload, selectedPhoto, setSelectedPhoto }
}
