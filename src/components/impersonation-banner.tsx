"use client"

import { useInteractive } from "@/lib/use-interactive"
import { useEffect, useRef, useState } from "react"
import type { UserContext } from "@/lib/user-context"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Eye } from "lucide-react"
import {
  needsAccount,
  previewLabels,
  previewRoles,
  previewEndpoint,
  type PreviewRole,
} from "@/modules/administration/preview"
import { replacePreview } from "@/modules/administration/preview-transition"

type Option = { id: string; name: string }
type Directory = { organizations: Option[]; institutions: (Option & { organization_id: string })[] }
type Matches = { users: Option[]; more: boolean }
const control =
  "mt-1.5 block h-11 w-full rounded-xl border border-slate-300 bg-white px-2.5 text-base font-normal text-slate-950 focus-visible:outline-2 focus-visible:outline-orange-700 disabled:bg-slate-100"
const label = "block text-sm font-semibold text-slate-800"
export default function ImpersonationBanner({ profile }: { profile: UserContext | null }) {
  if (!profile?.isSuperAdmin || profile.isImpersonating || !profile.is_active) return null
  return <Launcher />
}

function Launcher() {
  const interactive = useInteractive()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) setOpen(next)
      }}
    >
      <DialogTrigger asChild>
        <Button
          disabled={!interactive}
          className="fixed bottom-5 left-1/2 z-30 min-h-11 -translate-x-1/2 whitespace-nowrap rounded-full bg-slate-950 px-5 text-white shadow-lg hover:bg-slate-800"
        >
          <Eye aria-hidden="true" />
          Preview a role
        </Button>
      </DialogTrigger>
      {open && <Picker busy={busy} setBusy={setBusy} />}
    </Dialog>
  )
}

function Picker({ busy, setBusy }: { busy: boolean; setBusy: (value: boolean) => void }) {
  const [directory, setDirectory] = useState<Directory | null>(null)
  const [names, setNames] = useState<Matches | null>(null)
  const [role, setRole] = useState<PreviewRole | "">("")
  const [org, setOrg] = useState("")
  const [campus, setCampus] = useState("")
  const [search, setSearch] = useState("")
  const [user, setUser] = useState("")
  const [error, setError] = useState("")
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [reload, setReload] = useState(0)
  const field = useRef<HTMLSelectElement>(null)
  const lock = useRef(false)
  const needsCampus = !!role && role !== "ORG_ADMIN"
  const named = !!role && needsAccount(role)
  const canLookup = named && !!org && !!campus
  const ready =
    !!role && !!org && (!needsCampus || !!campus) && (!named || names?.users.some((row) => row.id === user))
  useEffect(() => {
    const abort = new AbortController()
    const { signal } = abort
    async function lookup() {
      try {
        const result = await fetch(previewEndpoint + "-options", { cache: "no-store", signal })
        if (!result.ok) throw new Error()
        const values = await result.json()
        if (!signal.aborted) setDirectory(values)
      } catch {
        if (!signal.aborted) setFailed(true)
      }
    }
    void lookup()
    return () => abort.abort()
  }, [refresh])

  useEffect(() => {
    if (!canLookup) return
    const params = new URLSearchParams({
      role,
      organization_id: org,
      institution_id: campus,
      search: search.trim(),
    })
    const abort = new AbortController()
    const { signal } = abort
    async function lookup() {
      try {
        const result = await fetch("/api/super-admin/impersonated-users?" + params, { cache: "no-store", signal })
        if (!result.ok) throw new Error()
        const entries = await result.json()
        if (!signal.aborted) setNames(entries)
      } catch {
        if (!signal.aborted) setError("Unable to load accounts. Check the name and try again.")
      }
    }
    const timer = setTimeout(lookup, 200)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [canLookup, role, org, campus, search, reload])

  function reset(query = "") {
    setError("")
    setNames(null)
    setSearch(query)
    setUser("")
  }
  async function begin() {
    if (!ready || lock.current) return
    lock.current = true
    setBusy(true)
    setError("")
    try {
      const result = await fetch(previewEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role,
          organization_id: org,
          institution_id: campus || null,
          user_id: user || null,
        }),
      })
      if (result.status === 409) {
        replacePreview(true)
        return
      }
      if (!result.ok) throw new Error()
      replacePreview(true)
    } catch {
      setError("Unable to confirm this preview. Check that the selection is current and try again.")
      setBusy(false)
      lock.current = false
    }
  }

  return (
    <DialogContent
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        field.current?.focus()
      }}
      className="max-h-[90dvh] max-w-md gap-5 overflow-y-auto rounded-2xl p-6"
    >
      <DialogHeader>
        <DialogTitle>Preview a role</DialogTitle>
        <DialogDescription>
          Check the navigation for an organization or campus. Access is read-only and lasts up to 15 minutes.
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-4">
        <label className={label}>
          Role
          <select
            className={control}
            ref={field}
            value={role}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.value as PreviewRole | ""
              setRole(next)
              // Two campus roles may share the institution, never the account.
              if (!next || next === "ORG_ADMIN") setCampus("")
              reset()
            }}
          >
            <option value="">Choose a role</option>
            {previewRoles.map((value) => (
              <option key={value} value={value}>
                {previewLabels[value]}
              </option>
            ))}
          </select>
        </label>
        {!directory ? (
          failed ? (
            <div role="alert" className="space-y-2 text-sm text-red-800">
              <p>Unable to load organizations. Check your connection.</p>
              <Button
                variant="outline"
                onClick={() => {
                  setFailed(false)
                  setRefresh(refresh + 1)
                }}
              >
                Try again
              </Button>
            </div>
          ) : (
            <p role="status" className="text-sm text-slate-600">
              Loading organizations…
            </p>
          )
        ) : (
          <>
            <label className={label}>
              Organization
              <select
                className={control}
                disabled={busy || !role}
                value={org}
                onChange={(event) => {
                  setOrg(event.target.value)
                  setCampus("")
                  reset()
                }}
              >
                <option value="">Choose an organization</option>
                {directory.organizations.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            {!directory.organizations.length && <p role="status">No organizations available.</p>}
            {needsCampus && (
              <label className={label}>
                Institution
                <select
                  className={control}
                  disabled={busy || !org}
                  value={campus}
                  onChange={(event) => {
                    setCampus(event.target.value)
                    reset()
                  }}
                >
                  <option value="">Choose an institution</option>
                  {directory.institutions
                    .filter((row) => row.organization_id === org)
                    .map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name || "Unnamed institution"}
                      </option>
                    ))}
                </select>
              </label>
            )}
            {needsCampus && org && !directory.institutions.some((row) => row.organization_id === org) && (
              <p role="status">No institutions available.</p>
            )}
            {named && (
              <>
                <label className={label}>
                  Search by name
                  <input
                    type="search"
                    className={control}
                    maxLength={100}
                    value={search}
                    disabled={busy || !canLookup}
                    onChange={(event) => reset(event.target.value)}
                  />
                </label>
                <label className={label}>
                  Account
                  <select
                    className={control}
                    value={user}
                    disabled={busy || !names?.users.length}
                    onChange={(event) => {
                      setError("")
                      setUser(event.target.value)
                    }}
                  >
                    <option value="">Choose an account</option>
                    {names?.users.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name} · {row.id.slice(-8)}
                      </option>
                    ))}
                  </select>
                </label>
                {canLookup && !names && !error && <p role="status">Finding accounts…</p>}
                {names && !names.users.length && <p role="status">No matching accounts.</p>}
                {names?.more && <p role="status">First 50 matches shown. Refine your search by name.</p>}
              </>
            )}
          </>
        )}
        {error && (
          <div role="alert" className="space-y-2 text-sm text-red-800">
            <p>{error}</p>
            {canLookup && !names && (
              <Button
                variant="outline"
                onClick={() => {
                  reset(search)
                  setReload(reload + 1)
                }}
              >
                Try again
              </Button>
            )}
          </div>
        )}
        <Button disabled={busy || !ready} onClick={() => void begin()}>
          {busy ? "Starting…" : "Start preview"}
        </Button>
      </div>
    </DialogContent>
  )
}
