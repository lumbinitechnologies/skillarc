import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import test from "node:test"
const load = createRequire(import.meta.url)
function stub(path: string, exports: object) {
  const filename = load.resolve(path)
  const mod = new Module(filename); mod.filename = filename; mod.loaded = true; mod.exports = exports
  load.cache[filename] = mod
}
let inserted: unknown
let reserved = true
let prefError = false
stub("@/lib/supabase-server", { createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner" } } }) } }) })
stub("@/lib/supabase-admin", { createSupabaseAdminClient: () => ({
  rpc: async (_name: string, args: unknown) => { assert.deepEqual(args, { p_user: "owner" }); return { data: reserved, error: null } },
  from: (table: string) => table === "notifications" ? { insert: async (input: unknown) => { inserted = input; return { error: null } } } : {
    select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: prefError ? {} : null }) }) }) }),
  },
}) })
const { POST } = load("./route") as typeof import("./route")
const request = (body?: string) => new Request("http://127.0.0.1/test", { method: "POST", body })
test("self-test is gated, fixed, owner-bound and rate limited", async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321"
  process.env.NEXT_PUBLIC_APP_URL = "http://127.0.0.1:3000"
  delete process.env.SKILLARC_NOTIFICATION_SIMULATION
  assert.equal((await POST(request())).status, 503)
  process.env.SKILLARC_NOTIFICATION_SIMULATION = "1"
  assert.equal((await POST(request('{"title":"custom"}'))).status, 400)
  const response = await POST(request())
  assert.equal(response.status, 200)
  assert.equal((await response.json()).simulated, true)
  assert.deepEqual(inserted, { user_id: "owner", title: "SkillArc Notification Test", message: "This is a simulated test of your notification settings.", link: "/dashboard", is_read: false })
  reserved = false
  assert.equal((await POST(request())).status, 429)
  prefError = true
  assert.equal((await POST(request())).status, 503)
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.invalid"
  assert.equal((await POST(request())).status, 503)
})
