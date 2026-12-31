import { strict as assert } from "node:assert"
import test from "node:test"
import {
  lookupFilter,
  needsAccount,
  previewAccess,
  previewEndpoint,
  previewPage,
  previewRoles,
  selectedPreview,
} from "./preview"
import { dashboardNavigation } from "@/lib/dashboard-navigation"

const organization_id = "ab100000-0000-4000-8000-000000000001"
const campus = "ab100000-0000-4000-8000-000000000002"
const person = "ab100000-0000-4000-8000-000000000003"
test("role choices need a known scope and personal previews need a current user", () => {
  for (const role of previewRoles) {
    const scope = { role, organization_id, institution_id: role === "ORG_ADMIN" ? null : campus }
    assert.ok(lookupFilter.safeParse(scope).success)
    assert.ok(!lookupFilter.safeParse({ ...scope, user_id: person }).success)
    assert.equal(selectedPreview.safeParse(scope).success, !needsAccount(role))
    assert.ok(selectedPreview.safeParse({ ...scope, user_id: person }).success)
    assert.ok(!selectedPreview.safeParse({ ...scope, organization_id: null, user_id: person }).success)
    assert.ok(
      !selectedPreview.safeParse({
        ...scope,
        institution_id: scope.institution_id ? null : campus,
        user_id: person,
      }).success,
    )
  }
})
test("a role preview has no route to ordinary dashboard data or action handlers", () => {
  for (const path of [
    "/api/administration",
    "/api/account/profile",
    "/api/notifications",
    "/api/super-admin/reports",
    "/api/storage/files",
    "/api/search",
    "/api/new-feature",
  ]) {
    for (const method of ["GET", "HEAD", "PATCH", "PUT", "POST", "DELETE"]) {
      assert.equal(previewAccess(path, method, false), "deny")
    }
  }
  for (const method of ["GET", "HEAD"]) {
    assert.equal(previewAccess(previewPage, method, false), "allowed")
    assert.equal(previewAccess("/dashboard", method, false), "redirect")
    assert.equal(previewAccess("/dashboard/institution-admin", method, false), "redirect")
    assert.equal(previewAccess("/meetings/live", method, false), "redirect")
  }
  for (const path of [previewPage, previewEndpoint, "/dashboard", "/api/assistant/chat", "/api/auth/profile"]) {
    assert.equal(previewAccess(path, "POST", true), "deny")
  }
  assert.equal(previewAccess(previewEndpoint, "POST", false), "allowed")
  assert.equal(previewAccess(previewEndpoint, "GET", false), "deny")
  assert.equal(previewAccess("/api/auth/profile", "PATCH", false), "deny")
  assert.equal(previewAccess("/api/assistant/threads/" + person, "GET", false), "allowed")
  assert.equal(previewAccess("/api/assistant/threads/" + person, "DELETE", false), "deny")
})
test("preview menus use the same role, terminology, modules and teaching permissions as the dashboard", () => {
  const settings = { features: [], is_timetable_builder: false }
  for (const role of previewRoles) {
    const menu = dashboardNavigation("college", { ...settings, role })
    assert.ok(menu.length)
    assert.equal(menu[0].path, "/dashboard/" + role.toLowerCase().replaceAll("_", "-"))
    assert(!menu.some((entry) => entry.path.startsWith("/dashboard/super-admin")))
    assert(!menu.some((entry) => entry.path.endsWith("/placements")))
  }
  const ordinary = dashboardNavigation("college", { ...settings, role: "FACULTY" })
  const builder = dashboardNavigation("college", { ...settings, role: "FACULTY", is_timetable_builder: true })
  assert(!ordinary.some((item) => item.name === "Timetable Builder"))
  assert.equal(builder.filter((item) => item.name === "Timetable Builder").length, 1)
  const withBilling = dashboardNavigation("school", { ...settings, role: "STUDENT", features: ["billing"] })
  assert(withBilling.find((item) => item.path === "/dashboard/student/billing"))
})
