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

let saved: { id: string; status: string } | null = null
const refreshed: string[] = []
stub("next/cache", { revalidatePath: (path: string) => refreshed.push(path) })
stub("./period-picker-action", {
  getAttendancePeriods: () => assert.fail("Leave review must not load a class register"),
})
stub("@/lib/supabase-server", {
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "advisor" } } }) },
    from(table: string) {
      assert.equal(table, "leave_applications")
      return {
        select() {
          return this
        },
        eq(field: string, value: string) {
          assert.equal(field, "id")
          assert.equal(value, "request")
          return this
        },
        update(payload: { status: string }) {
          assert.deepEqual(Object.keys(payload), ["status"])
          assert.ok(["APPROVED", "REJECTED"].includes(payload.status))
          return this
        },
        maybeSingle: async () => ({ data: saved, error: null }),
      }
    },
  }),
})
const { reviewLeaveApplicationAction } = load("./actions") as typeof import("./actions")

test("leave review only reports success after confirming the saved request and decision", async () => {
  const approve = () => reviewLeaveApplicationAction({ leaveId: "request", status: "APPROVED" })
  for (saved of [null, { id: "other", status: "APPROVED" }, { id: "request", status: "PENDING" }]) {
    assert.equal((await approve()).success, false)
  }
  assert.deepEqual(refreshed, [])
  saved = { id: "request", status: "APPROVED" }
  assert.equal((await approve()).success, true)
  assert.deepEqual(refreshed, ["/dashboard/faculty/attendance", "/dashboard/student/attendance"])
})


test("leave review accepts rejection and rejects invalid runtime decisions", async () => {
  saved = { id: "request", status: "REJECTED" }
  assert.equal((await reviewLeaveApplicationAction({ leaveId: "request", status: "REJECTED" })).success, true)
  // @ts-expect-error Server actions receive untrusted runtime input.
  assert.equal((await reviewLeaveApplicationAction({ leaveId: "request", status: "PENDING" })).success, false)
})
