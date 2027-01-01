import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import test from "node:test"

const load = createRequire(import.meta.url)
function stub(path: string, exports: object) {
  const filename = load.resolve(path)
  const dependency = new Module(filename)
  dependency.filename = filename
  dependency.loaded = true
  dependency.exports = exports
  load.cache[filename] = dependency
}
let pref: { email_enabled: boolean; push_enabled: boolean } | null = null
let prefError = false
let active = true
let inserts = 0
let emails = 0
let insertError: { code: string; message: string } | null = null
stub("resend", { Resend: class { emails = { send: async () => { emails++; return { data: { id: "simulated" }, error: null } } } } })
stub("./supabase-admin", { createSupabaseAdminClient: () => ({ from: (table: string) => ({
  select() { return this }, eq() { return this },
  maybeSingle: async () => table === "notification_preferences"
    ? { data: pref, error: prefError ? { code: "fixture" } : null }
    : { data: { email: "synthetic@example.invalid", is_active: active }, error: null },
  insert: async () => { inserts++; const error = insertError; insertError = null; return { error } },
}) }) })
const { dispatchNotification } = load("./notification-service") as typeof import("./notification-service")
const input = { userId: "synthetic", category: "announcements" as const, title: "Test", message: "Test" }

test("preference errors fail closed without either delivery", async () => {
  process.env.RESEND_API_KEY = "fixture_only"
  prefError = true
  const result = await dispatchNotification(input)
  assert.equal(result.emailSent, false)
  assert.equal(inserts, 0)
  assert.equal(emails, 0)
  prefError = false
})

test("disabled channels are suppressed independently and missing preferences preserve defaults", async () => {
  pref = { email_enabled: false, push_enabled: true }
  let result = await dispatchNotification(input)
  assert.equal(result.pushSaved, true)
  assert.equal(emails, 0)
  pref = { email_enabled: true, push_enabled: false }
  result = await dispatchNotification(input)
  assert.equal(result.emailSent, true)
  assert.equal(inserts, 1)
  pref = null
  result = await dispatchNotification(input)
  assert.equal(result.emailSent, true)
  assert.equal(result.pushSaved, true)
  assert.equal(inserts, 2)
  assert.equal(emails, 2)
  delete process.env.RESEND_API_KEY
})


test("only an identified missing link column triggers the compatibility retry", async () => {
  pref = { email_enabled: false, push_enabled: true }
  let before = inserts
  insertError = { code: "42703", message: 'column "title" does not exist' }
  let result = await dispatchNotification({ ...input, link: "/dashboard" })
  assert.equal(result.pushSaved, false)
  assert.equal(inserts, before + 1)
  before = inserts
  insertError = { code: "42703", message: 'column "link" of relation "notifications" does not exist' }
  result = await dispatchNotification({ ...input, link: "/dashboard" })
  assert.equal(result.pushSaved, true)
  assert.equal(inserts, before + 2)
})

test("an inactive account receives neither channel", async () => {
  pref = null
  active = false
  try {
    const before = { inserts, emails }
    const result = await dispatchNotification(input)
    assert.equal(result.pushEnabled, false)
    assert.equal(result.emailEnabled, false)
    assert.deepEqual({ inserts, emails }, before)
  } finally {
    active = true
  }
})
