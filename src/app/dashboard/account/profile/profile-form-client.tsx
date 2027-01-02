"use client"

import { useLayoutEffect, useRef } from "react"

import { Button } from "@/components/ui/button"
import { profileFields, profileValues, savedProfile, type PersonalProfile } from "@/modules/account/account"
import {
  usePersonalRecord,
  AccountStatus,
  LoadAccount,
  actionStyle,
  labelStyle,
  panelStyle,
  fieldStyle,
} from "@/modules/account/personal-record"
import { AccountPicture } from "@/modules/account/account-picture"
import { Plus, Trash2 } from "lucide-react"

export function ProfileFormClient() {
  const account = usePersonalRecord<PersonalProfile>("/api/account/profile", savedProfile)
  const { data, loading, saving, stale, update } = account
  const nextFocus = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (nextFocus.current) {
      document.getElementById(nextFocus.current)?.focus()
      nextFocus.current = null
    }
  }, [data?.links])
  if (!data || loading) return <LoadAccount {...account} />
  function changeLink(index: number, part: { url?: string; label?: string }) {
    update({ links: data!.links.map((link, i) => (index === i ? { ...link, ...part } : link)) })
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 text-slate-950">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Profile</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">Manage the information on your account.</p>
      </header>
      <AccountPicture data={data} disabled={saving} onSaved={update} />
      <form
        noValidate
        className={panelStyle}
        onSubmit={(event) => {
          event.preventDefault()
          const result = profileFields.safeParse(account.requestFor(profileValues(data)))
          if (!result.success) {
            const issue = result.error.issues[0]
            const field = "personal-" + issue.path.join("-")
            account.report(issue.message)
            document.getElementById(field)?.focus()
            return
          }
          void account.save(result.data, "Profile saved.")
        }}
      >
        <h2 className="text-xl font-semibold">Personal details</h2>
        <fieldset disabled={saving} className="grid min-w-0 gap-5">
          <legend className="sr-only">Edit personal details</legend>
          <div>
            <label htmlFor="personal-name" className={labelStyle}>
              Full name
            </label>
            <input
              id="personal-name"
              className={fieldStyle}
              autoComplete="name"
              value={data.name}
              maxLength={120}
              required
              onChange={(event) => update({ name: event.target.value })}
            />
            <p className="mt-1.5 text-xs leading-5 text-slate-600">
              This name also appears on your institution’s records in SkillArc.
            </p>
          </div>
          <div>
            <label htmlFor="personal-pronouns" className={labelStyle}>
              Pronouns
            </label>
            <input
              id="personal-pronouns"
              className={fieldStyle}
              placeholder="Optional"
              value={data.pronouns}
              maxLength={50}
              onChange={(event) => update({ pronouns: event.target.value })}
            />
          </div>
          <div>
            <label htmlFor="personal-email" className={labelStyle}>
              Email address
            </label>
            <input id="personal-email" className={fieldStyle} value={data.email} disabled />
          </div>
          <div>
            <label htmlFor="personal-phone" className={labelStyle}>
              Phone
            </label>
            <input
              type="tel"
              id="personal-phone"
              autoComplete="tel"
              maxLength={32}
              className={fieldStyle}
              value={data.phone ?? ""}
              onChange={(event) => update({ phone: event.target.value })}
            />
          </div>
          <div>
            <div className="flex justify-between gap-2">
              <label htmlFor="personal-bio" className={labelStyle}>
                About me
              </label>
              <span className="text-xs text-slate-600">{data.bio.length}/500</span>
            </div>
            <textarea
              id="personal-bio"
              rows={4}
              value={data.bio}
              className={fieldStyle}
              placeholder="A short introduction"
              maxLength={500}
              onChange={(event) => update({ bio: event.target.value })}
            />
          </div>
          <div className="space-y-3 border-t border-slate-200 pt-5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold text-slate-950">Links</h3>
              <Button
                type="button"
                variant="outline"
                id="personal-add-link"
                disabled={data.links.length >= 10}
                onClick={() => {
                  nextFocus.current = "personal-links-" + data.links.length + "-label"
                  update({ links: [...data.links, { label: "", url: "" }] })
                }}
              >
                <Plus aria-hidden />
                Add link
              </Button>
            </div>
            <p className="text-xs text-slate-600">
              Up to ten HTTPS links. Leave out passwords and private access codes.
            </p>
            {data.links.map((link, index) => (
              <div
                key={index}
                className="grid min-w-0 items-end gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-[2fr_3fr_auto]"
              >
                <div className="min-w-0">
                  <label className={labelStyle} htmlFor={"personal-links-" + index + "-label"}>
                    Link {index + 1} label
                  </label>
                  <input
                    id={"personal-links-" + index + "-label"}
                    className={fieldStyle}
                    maxLength={80}
                    value={link.label}
                    onChange={(event) => changeLink(index, { label: event.target.value })}
                  />
                </div>
                <div className="min-w-0">
                  <label className={labelStyle} htmlFor={"personal-links-" + index + "-url"}>
                    Link {index + 1} address
                  </label>
                  <input
                    type="url"
                    placeholder="https://"
                    id={"personal-links-" + index + "-url"}
                    className={fieldStyle}
                    maxLength={2048}
                    value={link.url}
                    onChange={(event) => changeLink(index, { url: event.target.value })}
                  />
                </div>
                <Button
                  type="button"
                  aria-label={"Remove link " + (index + 1)}
                  variant="outline"
                  className="min-h-11"
                  onClick={() => {
                    const links = data.links.filter((_, i) => i !== index)
                    nextFocus.current = links.length
                      ? "personal-links-" + Math.min(index, links.length - 1) + "-label"
                      : "personal-add-link"
                    update({ links })
                  }}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
            ))}
          </div>
        </fieldset>
        <AccountStatus {...account} />
        <Button type="submit" className={actionStyle} disabled={saving || stale}>
          {saving ? "Saving…" : "Save Changes"}
        </Button>
      </form>
    </div>
  )
}
