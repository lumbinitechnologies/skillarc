import assert from "node:assert/strict"
import test from "node:test"
import { NextRequest } from "next/server"
import { previewCookie } from "@/modules/administration/preview"
import { isStudentPortalSetup, proxy } from "./proxy"

test("mobile routes reach Bearer-authenticated handlers without web cookies", async () => {
  for (const pathname of ["/api/mobile/v1", "/api/mobile/v1/me"]) {
    const response = await proxy(new NextRequest(`https://example.test${pathname}`))
    assert.equal(response.headers.get("x-middleware-next"), "1")
    assert.equal(response.headers.get("location"), null)
  }
})

test("mobile forwarding removes caller-supplied identity while preserving Bearer auth", async () => {
  const response = await proxy(new NextRequest("https://example.test/api/mobile/v1/me", {
    headers: {
      authorization: "Bearer synthetic-token",
      "x-user-id": "forged-user",
      "x-user-email": "forged@example.test",
      "x-user-role": "SUPER_ADMIN",
      "x-user-institution-id": "other-institution",
    },
  }))

  assert.equal(response.headers.get("x-middleware-next"), "1")
  assert.equal(response.headers.get("x-middleware-request-authorization"), "Bearer synthetic-token")
  const overriddenHeaders = response.headers.get("x-middleware-override-headers")
  assert.ok(overriddenHeaders)
  const forwardedNames = overriddenHeaders.split(",").map((name) => name.trim())
  assert.ok(forwardedNames.includes("authorization"))
  for (const name of ["x-user-id", "x-user-email", "x-user-role", "x-user-institution-id"]) {
    assert.equal(forwardedNames.includes(name), false)
    assert.equal(response.headers.has(`x-middleware-request-${name}`), false)
    assert.equal(response.headers.has(name), false)
  }
})

test("main's public auth routes remain reachable without web cookies", async () => {
  const response = await proxy(new NextRequest("https://example.test/api/auth/forgot-password"))
  assert.equal(response.headers.get("x-middleware-next"), "1")
})

test("non-mobile protected APIs and similarly named paths still require a web session", async () => {
  for (const pathname of ["/api/students", "/api/mobile/v10/me", "/api/mobile/v1-other"]) {
    const response = await proxy(new NextRequest(`https://example.test${pathname}`))
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), { error: "Unauthorized" })
  }
})

test("only the existing knowledge worker methods reach their bearer-token handler", async () => {
  const url = "https://example.test/api/internal/knowledge/worker"
  for (const method of ["GET", "POST"]) {
    const response = await proxy(new NextRequest(url, {
      method, headers: { authorization: "Bearer synthetic-cron-token", "x-user-role": "SUPER_ADMIN" },
    }))
    assert.equal(response.headers.get("x-middleware-next"), "1")
    assert.equal(response.headers.get("x-middleware-request-authorization"), "Bearer synthetic-cron-token")
    assert.equal(response.headers.has("x-middleware-request-x-user-role"), false)
  }
  assert.equal((await proxy(new NextRequest(url + "-other"))).status, 401)
  assert.equal((await proxy(new NextRequest(url, { method: "PUT" }))).status, 401)
  const preview = new NextRequest(url, { headers: { cookie: `${previewCookie}=synthetic` } })
  assert.equal((await proxy(preview)).status, 403)
})

// The handler still verifies the session and current single-use invitation proof.
test("only the exact setup POST receives the profile-lookup exception", async () => {
  assert.equal(isStudentPortalSetup("POST", "/api/students/portal-setup"), true)
  for (const [method, path] of [["GET", "/api/students/portal-setup"], ["POST", "/api/students/portal-setup/other"], ["POST", "/api/students"]]) {
    assert.equal(isStudentPortalSetup(method, path), false)
  }
  const unauthenticated = await proxy(new NextRequest("https://example.test/api/students/portal-setup", { method: "POST" }))
  assert.equal(unauthenticated.status, 401)
  const preview = await proxy(new NextRequest("https://example.test/api/students/portal-setup", {
    method: "POST", headers: { cookie: `${previewCookie}=synthetic` },
  }))
  assert.notEqual(preview.headers.get("x-middleware-next"), "1")
})
