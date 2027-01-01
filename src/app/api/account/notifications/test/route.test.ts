import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import test from "node:test"
const load = createRequire(import.meta.url)
function stub(path: string, exports: object) {
  const filename = load.resolve(path)
  const mod = new Module(filename); mod.filename = filename; mod.loaded = true; mod.exports = exports
  load.cache[filename] = mod
}
let call: unknown
let unavailable = false
stub("@/lib/supabase-server", { createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner", email: "owner@example.invalid" } } }) } }) })
stub("@/lib/notification-service", { dispatchNotification: async (input: unknown) => {
  call = input
  return { emailSent: false, emailEnabled: false, pushEnabled: false, emailError: unavailable ? "Notification preferences unavailable" : undefined }
} })
const { POST } = load("./route") as typeof import("./route")
test("self-test uses fixed content and the authenticated owner", async () => {
  assert.equal((await POST()).status, 200)
  assert.deepEqual(call, { userId: "owner", category: "announcements", title: "SkillArc Notification Test", message: "This is a test of your notification settings.", link: "/dashboard" })
  unavailable = true
  assert.equal((await POST()).status, 503)
})
