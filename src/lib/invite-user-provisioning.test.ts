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

const email = "learner@example.invalid"
const guardian = "guardian@example.invalid"
const campus = { actorId: "admin", institutionId: "campus", organizationId: "group", origin: "http://localhost" }
const details = {
  source: "create" as const, role: "STUDENT", name: "Test Learner", email, phone: null,
  guardian: { email: guardian, name: "Test Guardian", phone: null, relationship: "Guardian", existing_id: null },
}
const events: string[] = []
const identities = new Map<string, string>()
let interrupt: string | null = guardian
let failCommit = false
let mismatch = false
let saved = false
stub("@/lib/auth-email", { sendInviteEmail: async ({ to }: { to: string }) => {
  assert.ok(saved)
  events.push("deliver " + to)
  return { success: true }
} })
stub("@/lib/supabase-admin", {
  createSupabaseAdminClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      assert.equal(name, "provision_campus_identity")
      assert.equal(args.p_actor, campus.actorId)
      assert.equal(args.p_organization, campus.organizationId)
      assert.equal(args.p_institution, campus.institutionId)
      assert.deepEqual(args.p_details, details)
      if (!args.p_complete) {
        events.push("reserve")
        return { data: { binding: "first", guardian_binding: "second", campus: "Campus",
          id: identities.get(email) ?? null, guardian_id: identities.get(guardian) ?? null } }
      }
      assert.deepEqual(args.p_complete, { id: "first", guardian_id: "second" })
      events.push("commit")
      if (failCommit) return { error: { code: "23505" } }
      saved = true
      return { data: { id: "first", linked: true } }
    },
    auth: { admin: { generateLink: async (input: {
      type: string; email: string; options: { data?: { campus_reservation: string } }
    }) => {
      events.push(input.type + " " + input.email)
      if (input.type === "invite") {
        assert.ok(!identities.has(input.email))
        assert.ok(input.options.data?.campus_reservation)
        identities.set(input.email, input.options.data.campus_reservation)
      } else {
        assert.equal(input.type, "recovery")
        assert.equal(input.options.data, undefined)
        assert.ok(identities.has(input.email))
      }
      if (input.email === interrupt) return { error: { message: "synthetic lost acknowledgement" } }
      return { data: { user: { id: mismatch ? "unrelated" : identities.get(input.email), email: input.email },
        properties: { action_link: "http://localhost/fake-setup" } } }
    } } },
  }),
})
const { provisionCampusMember, InvitationConflict } = load("./invite-user") as typeof import("./invite-user")

test("lost guardian acknowledgement, failed application commit and retry keep both identities and defer mail", async () => {
  await assert.rejects(provisionCampusMember(campus, details), /Retry with the same details/)
  assert.deepEqual(events.splice(0), ["reserve", "invite " + email, "invite " + guardian])
  assert.deepEqual([...identities], [[email, "first"], [guardian, "second"]])
  interrupt = null
  failCommit = true
  await assert.rejects(provisionCampusMember(campus, details), InvitationConflict)
  assert.deepEqual(events.splice(0), ["reserve", "recovery " + email, "recovery " + guardian, "commit"])
  failCommit = false
  mismatch = true
  await assert.rejects(provisionCampusMember(campus, details), InvitationConflict)
  assert.deepEqual(events.splice(0), ["reserve", "recovery " + email])
  mismatch = false
  const result = await provisionCampusMember(campus, details)
  assert.equal(result.id, "first")
  assert.equal(result.linked, true)
  assert.deepEqual(events.splice(0), ["reserve", "recovery " + email, "recovery " + guardian, "commit"])
  for (const item of result.deliveries) await item.deliver()
  assert.deepEqual(events, ["deliver " + email, "deliver " + guardian])
  assert.equal(identities.size, 2)
})
