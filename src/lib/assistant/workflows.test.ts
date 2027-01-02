import assert from "node:assert/strict"
import test from "node:test"

import { getNavigationContext, getPreviewWorkflows, getWorkflowInstructions } from "./workflows"
import type { AssistantPrincipal } from "./types"

function principal(role: AssistantPrincipal["role"]): AssistantPrincipal {
  return {
    userId: "user-1",
    actorUserId: "user-1",
    name: "User One",
    organizationId: "org-1",
    institutionId: "institution-1",
    departmentId: "department-1",
    role,
    isImpersonating: false,
  }
}

test("faculty project publishing guidance is curated and role-scoped", () => {
  const workflow = getWorkflowInstructions("How do I publish a project team?", principal("FACULTY"))
  assert.ok(workflow)
  assert.equal(workflow.id, "faculty-publish-project-team")
  assert.equal(workflow.steps[0]?.href, "/dashboard/project-groups")
  assert.deepEqual(workflow.relatedRoutes, ["/dashboard/project-groups"])
})

test("students cannot receive faculty-only project publishing instructions", () => {
  assert.equal(getWorkflowInstructions("How do I publish a project team?", principal("STUDENT")), null)
})

test("parent timetable guidance uses the parent dashboard link", () => {
  const workflow = getWorkflowInstructions("Where can I see my timetable?", principal("PARENT"))
  assert.ok(workflow)
  assert.equal(workflow.steps[0]?.href, "/dashboard/parent")
})

test("navigation contains only validated role-appropriate routes", () => {
  assert.deepEqual(getNavigationContext(principal("FACULTY")), [
    { label: "Dashboard", href: "/dashboard/faculty" },
    { label: "My Subjects", href: "/dashboard/faculty/subjects" },
    { label: "Attendance", href: "/dashboard/faculty/attendance" },
    { label: "Project Groups", href: "/dashboard/project-groups" },
    { label: "My Profile", href: "/dashboard/faculty/profile" },
  ])
})

 test("assistant feature navigation and preview guidance respect available modules and role", () => {
  const admin = principal("INSTITUTION_ADMIN")
  const disabled = getNavigationContext(admin)
  assert.equal(disabled.some((item) => ["Admissions", "Placements"].includes(item.label)), false)
  const enabled = getNavigationContext({ ...admin, features: ["admissions_workflow", "placements"] })
  assert.equal(enabled.some((item) => item.label === "Admissions"), true)
  assert.equal(enabled.some((item) => item.label === "Placements"), true)
  const workflows = getPreviewWorkflows("FACULTY", ["/dashboard/faculty", "/dashboard/project-groups"])
  assert.ok(workflows.some((item) => item.id === "faculty-publish-project-team"))
  assert.ok(workflows.every((item) => item.roles.includes("FACULTY")))
  assert.equal(getPreviewWorkflows("FACULTY", ["/dashboard/faculty"]).some((item) => item.id === "faculty-publish-project-team"), false)
})
