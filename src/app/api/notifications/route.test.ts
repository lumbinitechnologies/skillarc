import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import test from "node:test"
const load = createRequire(import.meta.url)
function stub(path: string, exports: object) {
  const filename = load.resolve(path)
  const mod = new Module(filename); mod.filename = filename; mod.loaded = true; mod.exports = exports
  load.cache[filename] = mod
}
let fail = false
let exists = true
const scoped: string[] = []
stub("@/lib/supabase-server", { createSupabaseServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: "owner" } } }) } }) })
stub("@/lib/supabase-admin", { createSupabaseAdminClient: () => ({ from: () => {
  let mode = ""
  const query = {
    select: (_columns: string, options?: { head?: boolean }) => {
      if (mode === "update") return Promise.resolve({ data: exists ? [{ id: "owned" }] : [], error: fail ? {} : null })
      mode = options?.head ? "count" : "items"; return query
    },
    update: () => { mode = "update"; return query },
    eq: (column: string, value: string) => { if (column === "user_id") scoped.push(value); return query },
    order: () => query,
    limit: async () => ({
      data: [
        { id: "external", link: "https://outside.invalid/untrusted" },
        { id: "escaped", link: "/dashboard/../auth/login" },
        { id: "local", link: "/dashboard/student/grades?term=2#results" },
      ],
      error: fail ? {} : null,
    }),
    then: (resolve: (value: unknown) => void) => resolve({ count: 35, error: fail ? {} : null }),
  }
  return query
} }) })
const { GET, PATCH } = load("./route") as typeof import("./route")
test("inbox uses owner scope, reports total and refuses false success", async () => {
  const response = await GET()
  assert.equal(response.status, 200)
  const inbox = await response.json()
  assert.equal(inbox.unreadCount, 35)
  assert.deepEqual(inbox.notifications.map((row: { link: string | null }) => row.link), [
    null, null, "/dashboard/student/grades?term=2#results",
  ])
  assert.ok(scoped.every(id => id === "owner"))
  fail = true
  assert.equal((await GET()).status, 503)
  const patch = () => new Request("http://localhost/api/notifications", { method: "PATCH", body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000001" }) })
  assert.equal((await PATCH(patch())).status, 503)
  fail = false; exists = false
  assert.equal((await PATCH(patch())).status, 404)
  exists = true
  assert.equal((await PATCH(patch())).status, 200)
})
