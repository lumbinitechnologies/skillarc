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

const input = {
  assignment_id: "task",
  student_id: "learner",
  subject_id: "course",
  file_url: null,
  quiz_answers: null,
  code_content: "Example",
  language: "text",
}
let active = true
let role = "STUDENT"
let visible = false
let deadline: string | undefined
let reads = 0
stub("@/lib/supabase-server", {
  createSupabaseServerClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "learner" } } }) },
    from(table: string) {
      assert.ok(["users", "assignments"].includes(table), "Denied submissions must not reach a write")
      return {
        select(columns: string) {
          assert.doesNotMatch(columns, /due_at|questions|test_cases/)
          return this
        },
        eq(key: string, id: string) {
          assert.equal(key, "id")
          assert.equal(id, table === "users" ? "learner" : "task")
          return this
        },
        maybeSingle: async () => ({
          data:
            table === "users"
              ? { role, is_active: active }
              : visible
                ? { id: "task", subject_id: "course", type: "Assignment" }
                : null,
        }),
      }
    },
  }),
})
stub("@/lib/supabase-admin", {
  createSupabaseAdminClient: () => ({
    from(table: string) {
      reads++
      assert.equal(table, "assignments")
      const filters: Record<string, string> = {}
      return {
        select(columns: string) {
          assert.equal(columns, "due_at")
          return this
        },
        eq(field: string, value: string) {
          filters[field] = value
          return this
        },
        maybeSingle: async () => {
          assert.deepEqual(filters, { id: "task", subject_id: "course" })
          return deadline
            ? { data: { due_at: deadline }, error: null }
            : { data: null, error: { message: "read failed" } }
        },
      }
    },
  }),
})
stub("@/lib/knowledge/assignment", {})
stub("@/lib/notification-service", {})
stub("@/lib/ai-detector", {})
const { submitAssignmentAction } = load("./assignments") as typeof import("./assignments")

test("identity, active status and role are required before checking a deadline", async () => {
  visible = true
  const before = reads
  try {
    const other = await submitAssignmentAction({ ...input, student_id: "other" })
    assert.match(other.error ?? "", /own account/)
    active = false
    assert.match((await submitAssignmentAction(input)).error ?? "", /active student/)
    active = true
    role = "FACULTY"
    assert.match((await submitAssignmentAction(input)).error ?? "", /active student/)
    assert.equal(reads, before)
  } finally {
    active = true
    role = "STUDENT"
  }
})

test("only a visible assignment in the selected course permits a deadline read", async () => {
  visible = false
  assert.equal((await submitAssignmentAction(input)).success, false)
  visible = true
  assert.equal((await submitAssignmentAction({ ...input, subject_id: "different" })).success, false)
  assert.equal(reads, 0)
})

test("a failed lookup or expired instant prevents submission", async () => {
  visible = true
  deadline = undefined
  assert.match((await submitAssignmentAction(input)).error ?? "", /could not be verified/)
  deadline = "2000-01-01T12:00:00Z"
  assert.match((await submitAssignmentAction(input)).error ?? "", /closed/)
})
