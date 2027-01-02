"use client"

import { Button } from "@/components/ui/button"
import { languages, zones, preferenceFields, preferenceValues, type Preferences } from "@/modules/account/account"
import {
  usePersonalRecord,
  AccountStatus,
  LoadAccount,
  actionStyle,
  labelStyle,
  panelStyle,
  fieldStyle,
} from "@/modules/account/personal-record"

export function SettingsFormClient() {
  const account = usePersonalRecord<Preferences>("/api/account/settings")
  const { data, loading, saving, stale, update } = account
  if (!data || loading) return <LoadAccount {...account} />
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 text-slate-950">
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">Settings</h1>
        <p className="mt-2 text-sm leading-6 text-slate-600">
          Save your name and regional preferences. Academic dates use your institution’s time zone.
        </p>
      </header>
      <form
        noValidate
        className={panelStyle}
        onSubmit={(event) => {
          event.preventDefault()
          const checked = preferenceFields.safeParse(account.requestFor(preferenceValues(data)))
          if (!checked.success) {
            const key = String(checked.error.issues[0]?.path[0] ?? "")
            account.report(key === "display_name" ? "Enter a display name." : "Check the selected preference.")
            document.getElementById("account-" + key)?.focus()
            return
          }
          void account.save(checked.data, "Settings saved.")
        }}
      >
        <fieldset className="grid min-w-0 gap-5" disabled={saving}>
          <legend className="sr-only">Personal preferences</legend>
          <div>
            <label htmlFor="account-full" className={labelStyle}>
              Full name
            </label>
            <input id="account-full" className={fieldStyle} value={data.full_name} disabled />
            <p className="mt-1.5 text-xs text-slate-600">You can edit your full name in Profile.</p>
          </div>
          <div>
            <label className={labelStyle} htmlFor="account-display_name">
              Display name
            </label>
            <input
              className={fieldStyle}
              id="account-display_name"
              maxLength={120}
              required
              value={data.display_name}
              onChange={(event) => update({ display_name: event.target.value })}
            />
          </div>
          <div>
            <label className={labelStyle} htmlFor="account-sortable_name">
              Sortable name
            </label>
            <input
              className={fieldStyle}
              id="account-sortable_name"
              maxLength={120}
              placeholder="Last name, first name"
              value={data.sortable_name}
              onChange={(event) => update({ sortable_name: event.target.value })}
            />
          </div>
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <label className={labelStyle} htmlFor="account-language">
                Language
              </label>
              <select
                className={fieldStyle}
                value={data.language}
                id="account-language"
                onChange={(event) => update({ language: event.target.value as Preferences["language"] })}
              >
                {Object.entries(languages).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0">
              <label className={labelStyle} htmlFor="account-timezone">
                Time zone
              </label>
              <select
                className={fieldStyle}
                value={data.timezone}
                id="account-timezone"
                onChange={(event) => update({ timezone: event.target.value as Preferences["timezone"] })}
              >
                {zones.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-xs leading-5 text-slate-600">
            These preferences are saved to your account. Some pages have a fixed language or time zone.
          </p>
        </fieldset>
        <AccountStatus {...account} />
        <Button type="submit" className={actionStyle} disabled={saving || stale}>
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </form>
      <section className={panelStyle}>
        <h2 className="text-xl font-semibold">Sign-in methods</h2>
        {data.logins.length === 0 ? (
          <p className="text-sm text-slate-600">No linked sign-in methods.</p>
        ) : (
          <dl className="space-y-3">
            {data.logins.map((entry, i) => (
              <div key={i} className="flex flex-wrap justify-between gap-2 text-sm">
                <dt className="font-semibold capitalize">{entry.provider}</dt>
                <dd className="[overflow-wrap:anywhere]">{entry.identifier}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </div>
  )
}
