import assert from "node:assert/strict"
import Module, { createRequire } from "node:module"
import test from "node:test"

const load = createRequire(import.meta.url)
const section = "00000000-0000-4000-8000-000000000001"
const subject = "00000000-0000-4000-8000-000000000002"
const institution = "00000000-0000-4000-8000-000000000003"
const date = "2026-12-25"

let authorized = true
let closed = false
let adminCalls = 0
let closureFilters: unknown[][] = []

function stub(path: string, exports: object) {
  const filename = load.resolve(path)
  const dependency = new Module(filename)
  dependency.filename = filename
  dependency.loaded = true
  dependency.exports = exports
  load.cache[filename] = dependency
}

function query(data: unknown, filters: unknown[][] = []) {
  const result = Promise.resolve({ data, error: null })
  const builder = {
    select(...args: unknown[]) { filters.push(["select", ...args]); return builder },
    eq(...args: unknown[]) { filters.push(["eq", ...args]); return builder },
    lte(...args: unknown[]) { filters.push(["lte", ...args]); return builder },
    gte(...args: unknown[]) { filters.push(["gte", ...args]); return builder },
    limit() { return builder },
    is() { return builder },
    maybeSingle: () => result,
    then: result.then.bind(result),
  }
  return builder
}

stub("@/lib/dashboard-session", {
  getCurrentDashboardSession: async () => ({
    id: "synthetic-faculty",
    role: "FACULTY",
    is_active: true,
    institution_id: institution,
    organization_id: "synthetic-organization",
    features: [],
  }),
})
stub("@/lib/supabase-server", {
  createSupabaseServerClient: async () => ({
    rpc: async () => ({ data: authorized, error: null }),
    from(table: string) {
      switch (table) {
        case "sections": return query({ semester: 1 })
        case "institution_timetable_settings":
          return query({ period_timings: [{ id: "P1", label: "Period 1", time: "09:00 - 10:00" }] })
        case "attendance_sessions": return query([{ period: 9 }])
        case "timetable_slots": return query([{ period: 1 }])
        default: throw new Error(`Unexpected scoped read of ${table}`)
      }
    },
  }),
})
stub("@/lib/supabase-admin", {
  createSupabaseAdminClient: () => {
    adminCalls++
    return {
      from(table: string) {
        assert.equal(table, "academic_calendar_events")
        return query(closed ? { id: "synthetic-closure" } : null, closureFilters)
      },
    }
  },
})
const { getAttendancePeriods } = load("./period-picker-action") as typeof import("./period-picker-action")

test("rejects an unassigned selection before using the server calendar client", async () => {
  authorized = false
  assert.deepEqual(await getAttendancePeriods(section, subject, date), {
    error: "You do not have attendance access for this subject and section.",
  })
  assert.equal(adminCalls, 0)
  authorized = true
})

test("reads only an authorized campus closure and keeps saved periods selectable", async () => {
  closed = true
  closureFilters = []
  const result = await getAttendancePeriods(section, subject, date)
  assert.deepEqual(closureFilters, [
    ["select", "id"],
    ["eq", "institution_id", institution],
    ["eq", "affects_classes", true],
    ["lte", "start_date", date],
    ["gte", "end_date", date],
  ])
  assert.deepEqual(result, {
    options: [
      { period: 1, time: "09:00–10:00", scheduled: false },
      { period: 9, time: null, scheduled: false },
    ],
    notice: "Campus closed on this date. Extra periods are available.",
  })
})

test("loads scheduled periods with the scoped staff client when the campus is open", async () => {
  closed = false
  const result = await getAttendancePeriods(section, subject, date)
  assert.deepEqual(result, {
    options: [
      { period: 1, time: "09:00–10:00", scheduled: true },
      { period: 9, time: null, scheduled: false },
    ],
    notice: null,
  })
})
