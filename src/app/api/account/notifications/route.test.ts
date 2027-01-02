import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import test from "node:test"
const load = createRequire(import.meta.url)
function stub(path: string, exports: object) {
  const filename = load.resolve(path)
  const mod = new Module(filename); mod.filename = filename; mod.loaded = true; mod.exports = exports
  load.cache[filename] = mod
}
let readError = false
let writeCode: string | null = null
let writes: unknown[] = []
stub("@/lib/supabase-server", { createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "synthetic", user_metadata: {} } } }) } }) })
stub("@/lib/supabase-admin", { createSupabaseAdminClient: () => ({
  from: (table: string) => ({ select() { return this }, eq() { return table === "users" ? this : Promise.resolve({ data: readError ? null : [], error: readError ? { code: "failed" } : null }) }, maybeSingle: async () => ({ data: { role: "STUDENT", is_active: true } }) }),
  rpc: async (_name: string, args: unknown) => { writes.push(args); return { error: writeCode ? { code: writeCode } : null } },
}) })
const { GET, PUT } = load("./route") as typeof import("./route")
const change = { category: "announcements", channel: "email", expected: true, enabled: false }
const request = (body: unknown) => new Request("http://localhost/api/account/notifications", { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) as import("next/server").NextRequest

test("read errors are surfaced rather than replaced with defaults", async () => {
  readError = true
  assert.equal((await GET()).status, 503)
  readError = false
  const response = await GET()
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.categories[0].email_enabled, true)
  assert.equal(body.categories.length, 7)
})
test("atomic changes use authenticated identity and report stale or failed writes", async () => {
  writes = []
  assert.equal((await PUT(request({ changes: [change] }))).status, 200)
  assert.deepEqual(writes[0], { p_user_id: "synthetic", p_changes: [change] })
  writeCode = "40001"
  assert.equal((await PUT(request({ changes: [change] }))).status, 409)
  writeCode = "42501"
  assert.equal((await PUT(request({ changes: [change] }))).status, 403)
  writeCode = "other"
  assert.equal((await PUT(request({ changes: [change] }))).status, 503)
  writeCode = null
  assert.equal((await PUT(request({ changes: [change, change] }))).status, 400)
})
