"use client"

import { useEffect, useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"

type Result<T> = { data: T | null; error: string; stale: boolean }
export async function accountRequest<T>(path: string, options: RequestInit = {}): Promise<Result<T>> {
  const fallback = options.method
    ? "Could not confirm the change. Check your connection and try again."
    : "Could not load your account. Check your connection and try again."
  try {
    const response = await fetch(path, { cache: "no-store", ...options })
    const value = await response.json()
    if (!response.ok)
      return {
        data: null,
        error: typeof value?.error === "string" ? value.error : fallback,
        stale: response.status === 409,
      }
    if (value && typeof value === "object" && !Array.isArray(value))
      return { data: value, error: "", stale: false }
  } catch {}
  return { data: null, error: fallback, stale: false }
}

export function usePersonalRecord<T extends { revision: number }>(
  path: string,
  afterSave?: (current: T, confirmed: T) => T,
) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [refreshing, refreshDashboard] = useTransition()
  const [stale, setStale] = useState(false)
  const [error, setError] = useState("")
  const [message, setMessage] = useState("")
  const [refresh, trigger] = useState(0)
  const key = useRef<{ body: string; request: string } | null>(null)
  const lock = useRef(false)
  const router = useRouter()
  useEffect(() => {
    const ctrl = new AbortController()
    void accountRequest<T>(path, { signal: ctrl.signal }).then((result) => {
      if (ctrl.signal.aborted) return
      if (result.data && Number.isInteger(result.data.revision)) {
        setData(result.data)
        key.current = null
        setStale(false)
        setError("")
      } else setError(result.error || "Could not load your account. Try again.")
      setLoading(false)
    })
    return () => ctrl.abort()
  }, [path, refresh])

  function reload() {
    if (lock.current) return
    setMessage("")
    setError("")
    setLoading(true)
    trigger((n) => n + 1)
  }

  function update(part: Partial<T>) {
    setMessage("")
    if (!stale) setError("")
    setData((previous) => (previous ? { ...previous, ...part } : null))
  }
  function report(text: string) {
    setMessage("")
    setError(text)
  }
  const requestFor = (input: object) => {
    const body = JSON.stringify(input)
    if (key.current?.body !== body) key.current = { body, request: crypto.randomUUID() }
    return { ...input, request: key.current.request }
  }
  async function save(input: object, success: string) {
    if (lock.current || stale || !data) return
    lock.current = true
    setSaving(true)
    setError("")
    setMessage("")
    try {
      const result = await accountRequest<T>(path, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      })
      if (!result.data || result.data.revision !== data.revision + 1) {
        setError(result.error || "Could not confirm the change. Try again.")
        setStale(result.stale)
        return
      }
      key.current = null
      const saved = result.data
      setData((current) => (current && afterSave ? afterSave(current, saved) : saved))
      setMessage(success)
      // Keep the form busy until the dashboard has also consumed the
      // confirmed profile. A second navigation must not race its refresh.
      refreshDashboard(() => router.refresh())
    } finally {
      lock.current = false
      setSaving(false)
    }
  }
  return {
    data,
    loading,
    saving: saving || refreshing,
    stale,
    error,
    message: refreshing ? "" : message,
    update,
    report,
    requestFor,
    save,
    reload,
  }
}

export function AccountStatus({
  error,
  stale,
  message,
  reload,
}: {
  error: string
  stale: boolean
  message: string
  reload: () => void
}) {
  return (
    <>
      {error && (
        <p role="alert" className="text-sm font-medium text-red-800">
          {error}
        </p>
      )}
      {stale && (
        <Button type="button" variant="outline" onClick={reload}>
          Load saved version
        </Button>
      )}
      {message && (
        <p role="status" className="text-sm font-medium text-emerald-800">
          {message}
        </p>
      )}
    </>
  )
}
export function LoadAccount({ loading, error, reload }: { loading: boolean; error: string; reload: () => void }) {
  if (loading)
    return (
      <div role="status" className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6">
        <span className="sr-only">Loading your account…</span>
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-12 rounded-xl bg-slate-100 motion-safe:animate-pulse" />
        ))}
      </div>
    )
  return (
    <div className="space-y-3 rounded-2xl border border-red-200 bg-white p-5">
      <p role="alert" className="text-sm font-medium text-red-800">
        {error}
      </p>
      <Button type="button" variant="outline" onClick={reload}>
        Try again
      </Button>
    </div>
  )
}
export const fieldStyle =
  "mt-1.5 block min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 py-2 text-base text-slate-950 outline-orange-700 disabled:bg-slate-100 disabled:text-slate-600"
export const labelStyle = "block text-sm font-semibold text-slate-800"
export const panelStyle = "min-w-0 space-y-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6"
export const actionStyle = "min-h-11 bg-slate-950 px-5 text-white hover:bg-slate-800"
