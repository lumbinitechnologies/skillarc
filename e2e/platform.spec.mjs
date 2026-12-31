import { randomUUID } from "node:crypto"
import { test, expect, signIn } from "./roles.mjs"
import { asUser, fixtures, rows } from "./local.mjs"
import { person } from "./course.mjs"
import { fixtureId as id } from "../scripts/fixtures/academic.mjs"

const home = "/dashboard/super-admin"
const endpoint = "/api/super-admin/reports"
const analytics = home + "/analytics",
  history = home + "/audit-logs",
  preferences = home + "/settings"
const get = (page, view, filters = {}) => page.request.get(endpoint, { params: { view, ...filters } })
const save = (page, settings, request = randomUUID()) =>
  page.request.post(endpoint, { data: { ...settings, request } })
const result = async (response) => {
  expect(response.status()).toBe(200)
  expect(response.headers()["cache-control"]).toContain("no-store")
  const data = await response.json()
  expect(JSON.stringify(data)).not.toMatch(
    /secret-note|actor-raw|private-field|access_token|raw_user_meta_data|\bpassword\b/i,
  )
  return data
}
const settings = async (page) => (await result(await get(page, "settings"))).settings
const button = (page, name) => page.getByRole("button", { name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
const counts = (page, name) => page.getByRole("group", { name, exact: true })
const from = "2004-02-28",
  to = "2004-03-01"
const initialPeriod = { from, to }
async function setFilters(page, organization, campus) {
  await field(page, "From date").fill(from)
  await field(page, "Through date").fill(to)
  await field(page, "Organization").selectOption(organization)
  if (campus) await field(page, "Institution").selectOption(campus)
  await expect(field(page, "From date")).toHaveValue(from)
  await expect(field(page, "Through date")).toHaveValue(to)
  await expect(field(page, "Organization")).toHaveValue(organization)
  await button(page, "Apply filters").click()
}
async function seedGroup(key) {
  const db = fixtures()
  const organization = id(key),
    campus = id(key + 1),
    other = id(key + 2)
  const name = "Synthetic reporting lab " + key
  await rows(db.from("organizations").insert({ id: organization, name, created_at: "2004-02-27T18:30:00" }))
  await rows(
    db.from("institutions").insert([
      { id: campus, name: name + " West", organization_id: organization, created_at: "2004-02-29T17:30:00Z" },
      { id: other, name: name + " East", organization_id: organization, created_at: null },
    ]),
  )
  return { name, organization, campus, other }
}

test("super-admin-analytics reconcile new records and current counts across both date boundaries, campus scope and empty periods", async ({
  login,
  page,
}) => {
  const db = fixtures(),
    { organization, campus, other, name } = await seedGroup(4200)
  await rows(
    db.from("users").insert(
      [
        ["ORG_ADMIN", null, "2004-02-27T18:29:59", true],
        ["INSTITUTION_ADMIN", campus, "2004-02-27T18:30:00", true],
        ["HOD", campus, "2004-02-28T18:30:00", true],
        ["PROGRAM_HEAD", other, "2004-02-29T18:30:00", true],
        ["FACULTY", campus, "2004-03-01T18:29:59", false],
        ["STUDENT", campus, "2004-03-01T18:30:00", true],
        ["STUDENT", other, null, true],
        ["INSTITUTION_ADMIN", other, "2004-02-28T18:10:00", false],
      ].map(([role, institution_id, created_at, is_active], n) => ({
        id: id(4210 + n),
        organization_id: organization,
        institution_id,
        role,
        name: "Report fixture " + n,
        created_at,
        is_active,
        email: "actor-raw-" + n + "@reports.invalid",
      })),
    ),
  )
  await login("super-admin", analytics)
  await setFilters(page, organization)
  await expect(counts(page, "Current accounts")).toContainText("8")
  await expect(counts(page, "Active administrators")).toContainText("2")
  await expect(counts(page, "New accounts")).toContainText("5")
  await expect(counts(page, "New institutions")).toContainText("1")
  await expect(page.getByRole("row").filter({ hasText: name }).first()).toContainText("3 teaching")
  const filter = { ...initialPeriod, organization }
  const response = await result(await get(page, "analytics", filter))
  expect(response.settings.zone).toBe("Asia/Kolkata")
  const data = response.analytics
  expect(data.current).toMatchObject({
    users: 8,
    organizations: 1,
    campuses: 2,
    activeAdmins: 2,
    students: 2,
    faculty: 3,
  })
  expect(data.added).toMatchObject({ users: 5, campuses: 1, organizations: 1 })
  expect(data.undated).toMatchObject({ users: 1, campuses: 1 })
  expect(data.days).toEqual([
    { day: from, users: 2, organizations: 1, campuses: 0 },
    { day: "2004-02-29", users: 1, organizations: 0, campuses: 1 },
    { day: to, users: 2, organizations: 0, campuses: 0 },
  ])
  for (const [metric, total] of [
    ["Institutions", 1],
    ["Organizations", 1],
    ["Accounts", 5],
  ]) {
    await button(page, metric).click()
    await expect(counts(page, "Daily additions")).toContainText(total + " in range")
  }
  await setFilters(page, organization, campus)
  await expect(counts(page, "Current accounts")).toContainText("4")
  const scoped = (await result(await get(page, "analytics", { ...filter, campus }))).analytics
  expect(scoped.current).toMatchObject({ users: 4, campuses: 1, activeAdmins: 1, students: 1, faculty: 2 })
  expect(scoped.added.users).toBe(3)
  await field(page, "From date").fill("2001-02-05")
  await field(page, "Through date").fill("2001-02-05")
  await button(page, "Apply filters").click()
  await expect(page.getByText("No additions in this period.")).toBeVisible()
  await expect(counts(page, "Current accounts")).toContainText("4")
  await expect(counts(page, "New accounts")).toContainText("0")
  for (const days of [7, 30, 90]) {
    await button(page, "Last " + days + " days").click()
    await expect(counts(page, "Daily additions")).toContainText(days + " days")
  }
  for (const invalid of [
    { from: to, to: from },
    { from: "2004-02-30", to },
    { from: "2000-01-01", to },
    { from },
  ])
    expect((await get(page, "analytics", invalid)).status()).toBe(400)
  expect((await get(page, "analytics", { ...filter, campus: id(200) })).status()).toBe(404)
  expect((await get(page, "analytics", { ...filter, organization: id(4299) })).status()).toBe(404)
})
test("super-admin-audit show committed operations, recorded scope, actor and local time without raw private details", async ({
  login,
  page,
  browser,
}) => {
  const db = fixtures(),
    { organization, campus, other } = await seedGroup(4300)
  const actor = await person("super-admin")
  const account = await rows(db.from("users").select("name").eq("id", actor).single())
  const auditEntries = Array.from({ length: 24 }, (_, n) => ({
    id: id(4310 + n),
    user_id: actor,
    action: n === 1 ? "INSTITUTION_UPDATED" : "INSTITUTION_CREATED",
    entity_type: "INSTITUTION",
    entity_id: n === 23 ? other : campus,
    metadata: {
      organization_id: organization,
      institution_id: n === 23 ? other : campus,
      reason: "secret-note",
      document: "private-field",
      email: "actor-raw@reports.invalid",
    },
    created_at: n === 0 ? "2004-02-27T18:29:59" : n === 1 ? "2004-02-27T18:30:00" : "2004-02-29T17:30:00",
  }))
  await rows(db.from("audit_logs").insert(auditEntries))
  await login("super-admin", history)
  await setFilters(page, organization, campus)
  await expect(page.getByText("22 records", { exact: true })).toBeVisible()
  const query = { ...initialPeriod, organization, campus }
  const first = (await result(await get(page, "audit", query))).audit
  expect(first.total).toBe(22)
  expect(first.rows).toHaveLength(20)
  const last = (await result(await get(page, "audit", { ...query, page: 2 }))).audit
  expect(last.rows).toHaveLength(2)
  expect(new Set([...first.rows, ...last.rows].map((row) => row.id)).size).toBe(22)
  const change = last.rows.find((row) => row.id === id(4311))
  expect(change).toMatchObject({
    action: "INSTITUTION_UPDATED",
    entity: "INSTITUTION",
    target: campus,
    actor: actor,
    actorName: account.name,
    role: "SUPER_ADMIN",
    organization,
    campus,
  })
  expect(new Date(change.at).toISOString()).toBe("2004-02-27T18:30:00.000Z")
  expect(change).not.toHaveProperty("metadata")
  await button(page, "Next page").click()
  const row = page.getByRole("row").filter({ hasText: "Institution updated" })
  await expect(row).toContainText(account.name)
  await expect(row).toContainText("28 Feb 2004")
  await expect(row).toContainText("00:00")
  await button(row, "View record").click()
  const details = page.getByRole("dialog", { name: "Activity record" })
  for (const item of [actor, campus, organization, id(4311)]) await expect(details).toContainText(item)
  await expect(details).not.toContainText("secret-note")
  await details.press("Escape")
  await button(page, "Previous page").click()
  await field(page, "Search activity").fill("institution updated")
  await field(page, "Actor role").selectOption("SUPER_ADMIN")
  await field(page, "Record type").selectOption("INSTITUTION")
  await button(page, "Apply filters").click()
  await expect(page.getByText("1 record", { exact: true })).toBeVisible()
  await expect(row).toBeVisible()
  await field(page, "Actor role").selectOption("FACULTY")
  await button(page, "Apply filters").click()
  await expect(page.getByText("No recorded activity matches these filters.")).toBeVisible()
  const invalid = await get(page, "audit", { ...query, page: 0 })
  expect(invalid.status()).toBe(400)
  const direct = await asUser("admin-au")
  expect(await rows(direct.from("audit_logs").select("id").eq("entity_id", campus))).toEqual([])
  const otherPage = await browser.newPage()
  try {
    await signIn(otherPage, "super-admin", "/dashboard/super-admin/institutions")
    const response = await otherPage.request.post("/api/administration", {
      data: {
        request: randomUUID(),
        action: "campus",
        organization,
        name: "Report trail readback",
        domain: "report-trail.invalid",
      },
    })
    expect(response.status()).toBe(201)
    const saved = await response.json()
    await page.reload()
    await field(page, "Organization").selectOption(organization)
    await button(page, "Apply filters").click()
    const latest = page.getByRole("row").filter({ hasText: "Institution created" }).first()
    await button(latest, "View record").click()
    await expect(details).toContainText(saved.id)
    await expect(details).toContainText(actor)
    const readback = (await result(await get(page, "analytics", { organization }))).analytics
    expect(readback.recent[0]).toMatchObject({ target: saved.id, action: "INSTITUTION_CREATED", actor })
  } finally {
    await otherPage.close()
  }
})
test("super-admin-settings save and restore display settings, verify reporting in another session and refuse privileged policy fields", async ({
  page,
  login,
  browser,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login("super-admin", preferences)
  const current = await settings(page)
  expect(current).toMatchObject({ name: "SkillArc", support: "", zone: "Asia/Kolkata" })
  const name = field(page, "Report name"),
    support = field(page, "Support email"),
    zone = field(page, "Reporting time zone")
  const submit = button(page, "Save settings")
  await expect(name).toHaveValue(current.name)
  await expect(submit).toBeDisabled()
  await name.fill("   ")
  await expect(submit).toBeDisabled()
  await name.fill("Synthetic education report")
  await support.fill("invalid address")
  await expect(submit).toBeDisabled()
  await support.fill("report-team@reports.invalid")
  await zone.selectOption("UTC")
  await button(page, "Discard changes").click()
  await expect(name).toHaveValue(current.name)
  await expect(support).toHaveValue(current.support)
  await expect(zone).toHaveValue(current.zone)
  for (const section of ["Security", "Limits", "Maintenance"]) {
    await button(page, section).click()
    await expect(page.getByText(/management approval/i).first()).toBeVisible()
    await expect(page.getByRole("checkbox")).toHaveCount(0)
    await expect(page.locator("form input:enabled")).toHaveCount(0)
  }
  await button(page, "General").click()
  const updated = { name: "Synthetic education report", support: "report-team@reports.invalid", zone: "UTC" }
  await name.fill(updated.name)
  await support.fill(updated.support)
  await zone.selectOption(updated.zone)
  const independent = await browser.newPage()
  try {
    await signIn(independent, "super-admin", preferences)
    await field(independent, "Report name").fill("Competing title")
    await submit.press("Enter")
    await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible()
    await page.reload()
    await expect(name).toHaveValue(updated.name)
    await expect(support).toHaveValue(updated.support)
    await expect(zone).toHaveValue(updated.zone)
    await button(independent, "Save settings").click()
    await expect(independent.getByRole("alert").filter({ hasText: /changed/ })).toBeVisible()
    await button(independent, "Reload settings").click()
    await expect(field(independent, "Report name")).toHaveValue(updated.name)
    const changed = await settings(independent)
    expect(changed).toEqual({ ...updated, revision: current.revision + 1 })
    await independent.goto(analytics)
    await expect(independent.getByText(updated.name, { exact: true })).toBeVisible()
    await expect(independent.getByText(updated.support, { exact: true })).toBeVisible()
    await expect(independent.getByText("UTC", { exact: true }).first()).toBeVisible()
    for (const values of [
      { name: "   " },
      { support: "x" },
      { zone: "Other/location" },
      { session_timeout_hours: 5 },
      { maintenance_mode: true },
      { allow_self_registration: true },
      { require_email_verification: false },
      { max_orgs_per_plan: 40 },
      { max_institutions_per_org: 10 },
    ]) {
      expect((await save(page, { ...changed, ...values })).status()).toBe(400)
    }
    expect(await settings(page)).toEqual(changed)
    const site = await rows(
      fixtures().from("institutions").select("academic_time_zone").eq("id", id(100)).single(),
    )
    expect(site.academic_time_zone).toBe("Asia/Kolkata")
    const restored = { ...current, revision: changed.revision }
    const request = randomUUID()
    const results = await Promise.all([save(page, restored, request), save(independent, restored, request)])
    const a = await result(results[0])
    expect(await result(results[1])).toEqual(a)
    expect((await save(page, { ...restored, name: "Conflicting title" }, request)).status()).toBe(409)
    await page.reload()
    await expect(name).toHaveValue(current.name)
    expect(await settings(page)).toEqual({ ...current, revision: changed.revision + 1 })
    const log = await rows(
      fixtures()
        .from("audit_logs")
        .select("action,user_id,created_at,metadata")
        .eq("action", "REPORT_SETTINGS_UPDATED"),
    )
    expect(log.length).toBe(2)
    const actor = await person("super-admin")
    expect(log.every((row) => row.user_id === actor && row.created_at)).toBe(true)
    expect(JSON.stringify(log)).not.toContain(updated.support)
  } finally {
    await independent.close()
  }
})

test("platform-settings-retry recover a lost confirmation and order competing writes without applying either twice", async ({
  page,
  login,
  browser,
}) => {
  await login("super-admin", preferences)
  const old = await settings(page)
  const title = "Temporary report heading"
  await field(page, "Report name").fill(title)
  let response
  await page.route(
    "**" + endpoint,
    async (intercept) => {
      if (intercept.request().method() !== "POST") return intercept.continue()
      response = (await intercept.fetch()).status()
      await intercept.abort("failed")
    },
    { times: 1 },
  )
  await button(page, "Save settings").click()
  await expect(page.getByRole("alert").filter({ hasText: "Unable to confirm" })).toBeVisible()
  expect(response).toBe(200)
  await button(page, "Save settings").click()
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible()
  const actual = await settings(page)
  expect(actual).toMatchObject({ name: title, revision: old.revision + 1 })
  const second = await browser.newPage()
  try {
    await signIn(second, "super-admin", preferences)
    const attempts = await Promise.all([
      save(page, { ...actual, name: "A different report" }),
      save(second, { ...actual, name: "Another report" }),
    ])
    expect(attempts.map((v) => v.status()).sort()).toEqual([200, 409])
    const won = await settings(second)
    expect(won.name).toBe(attempts[0].ok() ? "A different report" : "Another report")
    expect(won.revision).toBe(actual.revision + 1)
    await result(await save(page, { ...old, revision: won.revision }))
    expect(await settings(second)).toEqual({ ...old, revision: won.revision + 1 })
  } finally {
    await second.close()
  }
})
test("platform-report-denials reject each lower role from reports, settings, change history and unscoped direct data", async ({
  login,
  page,
  browser,
  request,
}) => {
  expect((await request.get(endpoint + "?view=settings")).status()).toBe(401)
  await login("super-admin", analytics)
  const saved = await settings(page)
  const values = await rows(
    fixtures().from("audit_logs").select("id").eq("action", "REPORT_SETTINGS_UPDATED").order("id"),
  )
  for (const [alias, path] of [
    ["org-admin", "org-admin"],
    ["admin", "institution-admin"],
    ["faculty", "faculty"],
    ["hod", "hod"],
    ["program-head", "program-head"],
    ["student", "student"],
    ["guardian", "parent"],
  ]) {
    const other = await browser.newPage()
    try {
      await signIn(other, alias)
      for (const [view, url] of [
        ["analytics", analytics],
        ["audit", history],
        ["settings", preferences],
      ]) {
        const response = await get(other, view)
        expect(response.status()).toBe(403)
        const body = await response.json()
        expect(Object.keys(body)).toEqual(["error"])
        // Wait for both redirects, including the role landing page. Leaving the
        // restricted address may only mean the intermediate /dashboard loaded.
        await other.goto(url, { waitUntil: "commit" })
        await expect(other).toHaveURL("/dashboard/" + path)
        await expect(other.getByRole("button", { name: /Log out/ }).first()).toBeVisible()
        await expect(button(other, "Save settings")).toHaveCount(0)
        await expect(field(other, "Search activity")).toHaveCount(0)
        await expect(counts(other, "Current accounts")).toHaveCount(0)
      }
      expect((await save(other, { ...saved, name: "Unowned" })).status()).toBe(403)
      const direct = await asUser(alias)
      const attempt = await direct.rpc("platform_report", {
        p_actor: await person("super-admin"),
        p: { view: "settings" },
      })
      expect(attempt.error?.code).toBe("42501")
      const edit = await direct.rpc("save_report_settings", {
        p_actor: await person("super-admin"),
        p: { ...saved, name: "Unowned", request: randomUUID() },
      })
      expect(edit.error?.code).toBe("42501")
    } finally {
      await other.close()
    }
  }
  expect(await settings(page)).toEqual(saved)
  expect(
    await rows(fixtures().from("audit_logs").select("id").eq("action", "REPORT_SETTINGS_UPDATED").order("id")),
  ).toEqual(values)
})

test("platform-audit-fields keep authorized event headers without disclosing free-text notes to signed-in clients", async () => {
  const db = fixtures()
  const actor = await person("admin")
  const event = {
    id: id(4390),
    user_id: actor,
    action: "STUDENT_DOCUMENT_REVIEWED",
    entity_type: "STUDENT",
    entity_id: await person("student"),
    metadata: { review_feedback: "secret-note", private_document: "private-field" },
  }
  await rows(db.from("audit_logs").insert(event))
  for (const alias of ["admin", "super-admin", "admin-au", "student"]) {
    const client = await asUser(alias)
    const header = await rows(
      client.from("audit_logs").select("action,user_id,entity_type,entity_id,created_at").eq("id", event.id),
    )
    if (alias === "admin" || alias === "super-admin") {
      expect(header).toEqual([
        {
          user_id: actor,
          action: event.action,
          entity_type: event.entity_type,
          entity_id: event.entity_id,
          created_at: expect.any(String),
        },
      ])
    } else {
      expect(header).toEqual([])
    }
    const raw = await client.from("audit_logs").select("metadata").eq("id", event.id)
    expect(raw.error?.code).toBe("42501")
    expect(raw.data).toBeNull()
    const edit = await client.from("audit_logs").update({ action: "CORRUPTED" }).eq("id", event.id)
    expect(edit.error?.code).toBe("42501")
  }
  expect(await rows(db.from("audit_logs").select("action,metadata").eq("id", event.id).single())).toEqual({
    action: event.action,
    metadata: event.metadata,
  })
})

test("platform-report-recovery preserve known counts on a failed refresh, recover and clear the view when access ends", async ({
  login,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login("super-admin", analytics)
  const current = counts(page, "Current accounts")
  await expect(current).toBeVisible()
  const count = await current.textContent()
  const apply = button(page, "Apply filters")
  await field(page, "From date").fill(to)
  await field(page, "Through date").fill(from)
  await apply.click()
  await expect(page.getByRole("alert").filter({ hasText: "valid date range" })).toBeVisible()
  await field(page, "From date").fill(from)
  const pattern = "**" + endpoint + "?*"
  let finish
  const hold = new Promise((resolve) => {
    finish = resolve
  })
  await page.route(
    pattern,
    async (route) => {
      await hold
      await route.fulfill({ status: 503, json: { error: "Service unavailable" } })
    },
    { times: 1 },
  )
  try {
    await apply.press("Enter")
    await expect(page.getByRole("status").filter({ hasText: "Updating report" })).toBeVisible()
    await expect(apply).toBeDisabled()
    await expect(field(page, "Organization")).toBeDisabled()
  } finally {
    finish()
  }
  await expect(page.getByRole("alert").filter({ hasText: "Earlier results are still shown." })).toBeVisible()
  await expect(current).toHaveText(count)
  await expect(apply).toBeEnabled()
  await apply.click()
  await expect(page.getByRole("status").filter({ hasText: from + " to " + from })).toBeVisible()
  await expect(page.getByText(/Earlier results/)).toHaveCount(0)
  await button(page, "Reset filters").click()
  await expect(counts(page, "Daily additions")).toContainText("30 days")
  await page.route(pattern, (route) => route.fulfill({ status: 403, json: { error: "Unavailable" } }), {
    times: 1,
  })
  await apply.click()
  await expect(page.getByRole("link", { name: "Access changed. Return to dashboard" })).toBeVisible()
  await expect(current).toHaveCount(0)
})

test("platform-report-startup disable inputs until the report is interactive, then keep both dates and the selected scope", async ({
  login,
  page,
}) => {
  await login("super-admin", home)
  for (const [url, control] of [
    [analytics, "From date"],
    [history, "Through date"],
    [preferences, "Report name"],
  ]) {
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    let blocked = false
    const hold = async (route) => {
      if (route.request().resourceType() === "script" && route.request().url().includes("/_next/static/")) {
        blocked = true
        await gate
      }
      return route.continue()
    }
    await page.route("**/_next/static/**/*.js*", hold)
    try {
      await page.goto(url, { waitUntil: "commit" })
      const input = field(page, control)
      await expect(input).toHaveCount(1)
      await expect.poll(() => blocked).toBe(true)
      await expect(input).toBeDisabled({ timeout: 4000 })
      if (url !== preferences) await expect(field(page, "Organization")).toBeDisabled()
    } finally {
      release()
      await page.unrouteAll({ behavior: "wait" })
      await page.waitForLoadState("load")
    }
    await expect(field(page, control)).toBeEnabled()
    if (url !== preferences) {
      await setFilters(page, id(1), id(100))
      await expect(page.getByRole("status").filter({ hasText: from + " to " + to })).toBeVisible()
      await expect(field(page, "From date")).toHaveValue(from)
      await expect(field(page, "Through date")).toHaveValue(to)
      await expect(field(page, "Institution")).toHaveValue(id(100))
    } else {
      const input = field(page, control)
      const previous = await input.inputValue()
      await input.fill("Unsaved temporary title")
      await button(page, "Discard changes").click()
      await expect(input).toHaveValue(previous)
    }
  }
})
