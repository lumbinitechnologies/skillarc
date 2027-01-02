import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import test from "node:test"

const load = createRequire(import.meta.url)
function stub(path: string, exports: object) {
  const filename = load.resolve(path)
  const mod = new Module(filename)
  mod.filename = filename
  mod.loaded = true
  mod.exports = exports
  load.cache[filename] = mod
}

const id = "95990000-0000-4000-8000-000000000010"
const email = "directory-recovery@example.invalid"
const binding = "95990000-0000-4000-8000-000000000030"
let providerError = true
let authIdentity: { id: string; email: string; marker: string } | undefined
let calls: string[] = []
stub("@/modules/administration/server", { directoryActor: async () => ({ id, role: "ORG_ADMIN" }) })
stub("@/lib/invite-user", { getRequestAppOrigin: async () => "http://localhost" })
stub("@/lib/auth-email", { sendInviteEmail: async () => { throw new Error("Unexpected invitation delivery") } })
stub("@/lib/supabase-admin", {
  createSupabaseAdminClient: () => ({
    auth: { admin: { generateLink: async ({ options }: { options: { data: { directory_reservation: string } } }) => {
      authIdentity = { id, email, marker: options.data.directory_reservation }
      if (providerError) return { data: null, error: { message: "Synthetic lost Auth acknowledgement" } }
      return { data: { user: authIdentity, properties: { action_link: "http://localhost/auth/callback" } }, error: null }
    } } },
    rpc: async (_name: string, args: { p_step?: string }) => {
      if (!args.p_step) return { data: { status: 100, email, binding }, error: null }
      calls.push(args.p_step)
      return { data: null, error: { code: "23505" } }
    },
  }),
})
const { POST } = load("./route") as typeof import("./route")
const request = () => new Request("http://localhost/api/administration", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ action: "invite", request: id, campus: id, name: "Test Admin", email, role: "INSTITUTION_ADMIN" }),
})

test("an invitation with an uncertain Auth result remains recoverable", async () => {
  calls = []
  const response = await POST(request())
  assert.equal(response.status, 503)
  assert.deepEqual(authIdentity, { id, email, marker: binding })
  assert.deepEqual(calls, [])
})

test("a new identity whose directory binding cannot be confirmed remains recoverable", async () => {
  providerError = false
  calls = []
  const response = await POST(request())
  assert.equal(response.status, 409)
  assert.deepEqual(calls, ["bind"])
})
