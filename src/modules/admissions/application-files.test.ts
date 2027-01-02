import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import test from "node:test"

const load = createRequire(import.meta.url)
let state = ""
let inFlight = false
let uploadFails = false
let removed: string[] = []
let slotFiles: { path: string }[] = []
let slotId = ""
let operations: string[] = []
const bucket = {
  upload: async () => ({ error: uploadFails ? new Error("upload failed") : null }),
  remove: async (paths: string[]) => { removed.push(...paths); return { error: null } },
}
const db = {
  storage: { getBucket: async () => ({ data: { public: false, file_size_limit: 20 * 1024 * 1024 }, error: null }), from: () => bucket },
  rpc: async (name: string, args?: { p_id: string; p_files: { path: string }[] }) => {
    operations.push(name)
    if (name === "create_applicant_upload_slot") {
      state = "signing"; slotFiles = args!.p_files; slotId = args!.p_id
      return { data: true, error: null }
    }
    if (name === "finish_applicant_upload_slot") {
      inFlight = true
      return { data: null, error: new Error("lost response") }
    }
    if (name === "claim_applicant_upload_cleanup") {
      if (inFlight || !["ready", "cancelled"].includes(state)) return { data: [], error: null }
      state = "cleaning"
      return { data: [{ id: slotId, files: slotFiles, cleanup_claimed_at: "claim" }], error: null }
    }
    throw new Error(`unexpected RPC ${name}`)
  },
  from: () => ({ update: (values: { state: string }) => {
    const query = {
      eq: () => query,
      in: async () => { state = values.state; return { error: null } },
      select: () => query,
      maybeSingle: async () => { state = values.state; return { data: { id: slotId }, error: null } },
      then: (resolve: (value: unknown) => unknown) => { state = values.state; return Promise.resolve(resolve({ error: null })) },
    }
    return query
  } }),
}
const path = load.resolve("@/lib/supabase-admin")
const mod = new Module(path)
mod.filename = path
mod.loaded = true
mod.exports = { createSupabaseAdminClient: () => db }
load.cache[path] = mod
const nativeModule = Module as typeof Module & {
  _resolveFilename: (specifier: string, ...args: unknown[]) => string
}
const resolveFilename = nativeModule._resolveFilename
const emptyServerOnly = load.resolve("next/dist/compiled/server-only/empty")
const { submitApplication, cleanupApplicationSlots } = (() => {
  nativeModule._resolveFilename = function (specifier, ...args) {
    return specifier === "server-only" ? emptyServerOnly : resolveFilename.call(nativeModule, specifier, ...args)
  }
  try {
    return load("./application-files") as typeof import("./application-files")
  } finally {
    nativeModule._resolveFilename = resolveFilename
  }
})()
const files = [{ name: "test.pdf", label: "Test", type: "application/pdf", bytes: Buffer.from("%PDF-1.4"), checksum: "test" }]
const draft = { institution_id: "12345678-1234-4234-8234-123456789abc" }
function reset() { state = ""; inFlight = false; uploadFails = false; removed = []; slotFiles = []; operations = [] }

test("uncertain finish preserves files through a delayed commit", async () => {
  reset()
  await assert.rejects(submitApplication(draft, files), /lost response/)
  await cleanupApplicationSlots()
  assert.deepEqual(removed, [])
  state = "committed"; inFlight = false
  await cleanupApplicationSlots()
  assert.deepEqual(removed, [])
})

test("uncertain finish is cleaned after a rollback", async () => {
  reset()
  await assert.rejects(submitApplication(draft, files), /lost response/)
  inFlight = false
  await cleanupApplicationSlots()
  assert.deepEqual(removed, slotFiles.map(file => file.path))
})

test("an upload failure is cancelled before finalization and cleaned", async () => {
  reset(); uploadFails = true
  await assert.rejects(submitApplication(draft, files), /Private document upload failed/)
  assert.equal(state, "cleaned")
  assert.deepEqual(removed, slotFiles.map(file => file.path))
})

test("next inline upload cleans an expired rollback before trying to allocate", async () => {
  reset()
  state = "ready"
  slotId = "expired"
  slotFiles = [{ path: "synthetic-expired-rollback" }]
  await assert.rejects(submitApplication(draft, files), /lost response/)
  assert.deepEqual(removed, ["synthetic-expired-rollback"])
  assert.deepEqual(operations.slice(0, 2), ["claim_applicant_upload_cleanup", "create_applicant_upload_slot"])
})
