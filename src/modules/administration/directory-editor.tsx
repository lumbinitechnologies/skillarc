"use client"

import { useRef, useState, type FormEvent } from "react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { ALL_ORG_FEATURES } from "@/lib/organization-features"
import { DEFAULT_FEATURES_BY_TYPE, HIDDEN_FEATURES_BY_TYPE, type OrgType } from "@/lib/org-terminology"
import {
  directoryChange,
  featureLabels,
  type Administrator,
  type Campus,
  type Directory,
  type Organization,
} from "./directory"

export type Editor =
  | { action: "campus"; current?: Campus }
  | { action: "organization"; current?: Organization }
  | { action: "invite"; site?: Campus }
  | { action: "resend" | "revoke"; current: Administrator }

const titles = {
  organization: ["Create organization", "Edit organization", "Save organization", "Save changes"],
  campus: ["Create institution", "Edit institution", "Save institution", "Save changes"],
  invite: [
    "Invite institution administrator",
    "Invite organization administrator",
    "Send invitation",
    "Send invitation",
  ],
  resend: ["Resend invitation", "Resend invitation", "Confirm resend", "Confirm resend"],
  revoke: [
    "Revoke administrator access",
    "Revoke administrator access",
    "Confirm revocation",
    "Confirm revocation",
  ],
}
const field =
  "mt-1 block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base font-normal text-slate-900 outline-offset-2 focus-visible:outline-2 focus-visible:outline-orange-700"
const label = "block text-sm font-semibold text-slate-800"

export function DirectoryEditor({
  edit,
  data,
  close,
  refresh,
  trigger,
}: {
  edit: Editor
  data: Directory
  close: () => void
  refresh: (message: string) => Promise<void>
  trigger: HTMLElement | null
}) {
  const current = "current" in edit ? edit.current : undefined
  const item = edit.action === "organization" ? edit.current : undefined
  const campus = edit.action === "campus" ? edit.current : undefined
  const [name, setName] = useState(current?.name ?? "")
  const [orgType, setType] = useState<OrgType>(item?.org_type ?? "college")
  const [features, setFeatures] = useState<string[]>(
    item
      ? ALL_ORG_FEATURES.filter((feature) => item.features?.includes(feature))
      : DEFAULT_FEATURES_BY_TYPE.college,
  )
  const [domain, setDomain] = useState(campus?.domain ?? "")
  const [owner, setOwner] = useState(
    campus?.organization_id ?? (data.role === "ORG_ADMIN" ? (data.organizations[0]?.id ?? "") : ""),
  )
  const [email, setEmail] = useState("")
  const [reason, setReason] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const previous = useRef<{ body: string; key: string } | null>(null)
  const editKey = current ? { id: current.id, version: current.revision } : {}
  const action = edit.action
  const change =
    action === "organization"
      ? { action, name, org_type: orgType, features, ...editKey }
      : action === "campus"
        ? { action, organization: owner, name, domain, ...editKey }
        : action === "invite"
          ? {
              action,
              name,
              email: email.trim().toLowerCase(),
              ...(edit.site
                ? { role: "INSTITUTION_ADMIN", campus: edit.site.id }
                : { role: "ORG_ADMIN", organization: owner }),
            }
          : { action, ...editKey, ...(action === "revoke" ? { reason } : {}) }
  const [request] = useState(() => crypto.randomUUID())
  const valid = directoryChange.safeParse({ ...change, request }).success
  const title = titles[action][(action === "invite" ? !edit.site : !!current) ? 1 : 0]
  const submit = titles[action][current ? 3 : 2]
  const description =
    action === "organization"
      ? "Choose which modules are available in this organization."
      : action === "campus"
        ? campus
          ? "The current organization will keep this institution."
          : "Save the institution first. Its organization administrator can invite a campus administrator afterwards."
        : action === "invite"
          ? "Send a private invitation. The recipient sets their own password."
          : action === "resend"
            ? "Send a fresh setup link to the registered address."
            : "This ends access immediately and preserves the account and its history."

  async function save(event: FormEvent) {
    event.preventDefault()
    if (lock.current || !valid) return
    lock.current = true
    setError("")
    setBusy(true)
    try {
      const body = JSON.stringify(change)
      if (previous.current?.body !== body)
        previous.current = { body, key: previous.current ? crypto.randomUUID() : request }
      const response = await fetch("/api/administration", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...change, request: previous.current.key }),
      })
      const result = await response.json()
      if (!response.ok) {
        setError(result.error || "Unable to confirm the change. Refresh the directory.")
        return
      }
      const message =
        result.delivery === "failed"
          ? "The administrator was saved, but email delivery failed. Use Resend invitation to retry."
          : result.delivery === "sent"
            ? "Invitation sent."
            : action === "revoke"
              ? "Administrator access revoked."
              : action === "campus"
                ? "Institution saved."
                : "Organization saved."
      await refresh(message)
      close()
    } catch {
      setError("Unable to confirm the change. Retry the same request or refresh the directory.")
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !lock.current) close()
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-xl"
        showCloseButton={!busy}
        onCloseAutoFocus={(event) => {
          if (trigger?.isConnected) {
            event.preventDefault()
            trigger.focus()
          }
        }}
      >
        <div className="space-y-2 pr-6">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </div>
        <form onSubmit={save} className="space-y-4" aria-busy={busy}>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            {action === "invite" && edit.site && <p className="font-bold">{edit.site.name}</p>}
            {(action === "organization" || action === "campus" || action === "invite") && (
              <label className={label}>
                {action === "organization"
                  ? "Organization name"
                  : action === "campus"
                    ? "Institution name"
                    : "Full name"}
                <input
                  className={field}
                  maxLength={160}
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            )}
            {action === "organization" && (
              <>
                <label className={label}>
                  Organization type
                  <select
                    className={field}
                    value={orgType}
                    onChange={(e) => {
                      const next = e.target.value as OrgType
                      setType(next)
                      setFeatures((previous) =>
                        item
                          ? previous.filter((f) => !HIDDEN_FEATURES_BY_TYPE[next].includes(f))
                          : DEFAULT_FEATURES_BY_TYPE[next],
                      )
                    }}
                  >
                    <option value="college">College or university</option>
                    <option value="school">School</option>
                  </select>
                </label>
                <fieldset>
                  <legend className="mb-2 text-sm font-bold">Available modules</legend>
                  <div className="grid gap-1 sm:grid-cols-2">
                    {ALL_ORG_FEATURES.filter((f) => !HIDDEN_FEATURES_BY_TYPE[orgType].includes(f)).map((key) => (
                      <label
                        key={key}
                        className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg bg-slate-50 px-3 py-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          className="size-4 shrink-0 accent-orange-700"
                          checked={features.includes(key)}
                          onChange={(e) =>
                            setFeatures(e.target.checked ? [...features, key] : features.filter((f) => f !== key))
                          }
                        />
                        {featureLabels[key]}
                      </label>
                    ))}
                  </div>
                </fieldset>
                {item?.features?.some((value) => !Object.hasOwn(featureLabels, value)) && (
                  <p>Existing custom modules will be retained.</p>
                )}
              </>
            )}
            {data.role === "SUPER_ADMIN" && (action === "invite" || (action === "campus" && !campus)) && (
              <div>
                <label className={label} htmlFor="directory-organization">Organization</label>
                <select id="directory-organization" className={field} required value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="">Select an organization</option>
                  {data.organizations.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {action === "campus" && (
              <div>
                <label className={label}>
                  Domain
                  <input
                    className={field}
                    value={domain}
                    maxLength={253}
                    placeholder="campus.example.org"
                    aria-describedby="domain-help"
                    onChange={(e) => setDomain(e.target.value)}
                  />
                </label>
                <p id="domain-help" className="mt-1 text-sm text-slate-600">
                  Optional. Use a domain without a protocol or path.
                </p>
              </div>
            )}
            {action === "invite" && (
              <label className={label}>
                Email address
                <input
                  type="email"
                  required
                  className={field}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  maxLength={254}
                />
              </label>
            )}
            {(action === "revoke" || action === "resend") && (
              <div className="rounded-xl bg-slate-50 p-4 [overflow-wrap:anywhere]">
                <p className="font-semibold">{edit.current.name}</p>
                <p>{edit.current.email}</p>
                <p className="text-sm">
                  {data.campuses.find((c) => c.id === edit.current.institution_id)?.name ??
                    data.organizations.find((o) => o.id === edit.current.organization_id)?.name}
                </p>
              </div>
            )}
            {action === "revoke" && (
              <label className={label}>
                Reason
                <textarea
                  required
                  maxLength={500}
                  rows={3}
                  className={field}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            )}
          </fieldset>
          {error && (
            <p role="alert" className="text-sm font-semibold text-red-800">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-3 pt-2">
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              {action === "revoke" ? "Keep access" : "Cancel"}
            </Button>
            <Button
              type="submit"
              variant={action === "revoke" ? "destructive" : "default"}
              disabled={busy || !valid}
            >
              {busy ? "Saving…" : submit}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
