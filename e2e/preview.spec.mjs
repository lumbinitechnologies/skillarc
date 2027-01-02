import { randomUUID } from "node:crypto"
import { test, expect, signIn } from "./roles.mjs"
import { fixtures, rows } from "./local.mjs"
import { person } from "./course.mjs"
import { fixtureId as id } from "../scripts/fixtures/academic.mjs"

const platform = "/dashboard/super-admin"
const landing = "/dashboard/preview"
const start = "/api/super-admin/impersonate"
const choices = start + "-options"
const people = start + "d-users"
const identity = "/api/auth/profile"
const cookie = "sa_role_preview"
const org = { role: "ORG_ADMIN", organization_id: id(1) }
const site = { role: "INSTITUTION_ADMIN", organization_id: id(1), institution_id: id(100) }
const target = async (alias = "student", role = "STUDENT") => ({ ...site, role, user_id: await person(alias) })
const issue = (page, data) => page.request.post(start, { data })
const clear = (page) => issue(page, { clear: true })
const obtain = async (page, url, params) => {
  const response = await page.request.get(url, { params })
  expect(response.status()).toBe(200)
  expect(response.headers()["cache-control"]).toContain("no-store")
  return response.json()
}
const button = (page, name) => page.getByRole("button", { name, exact: true })
const field = (page, name) =>
  page.getByRole(name === "Search by name" ? "searchbox" : "combobox", { name, exact: true })
const show = async (page, choice) => {
  const response = await issue(page, choice)
  expect(response.status()).toBe(200)
  expect(response.headers()["cache-control"]).toContain("no-store")
  expect(await response.json()).toEqual({ success: true })
  const entries = await page.context().cookies()
  expect(entries.some((row) => row.name.startsWith("sa_impersonate_"))).toBe(false)
  const stored = entries.find((c) => c.name === cookie)
  expect(stored).toMatchObject({ httpOnly: true, path: "/", sameSite: "Lax" })
  expect(stored.value).not.toContain(choice.role)
  return stored
}
const profile = async (alias) =>
  rows(
    fixtures()
      .from("users")
      .select("id,name,role,institution_id,organization_id,is_active")
      .eq("id", await person(alias))
      .single(),
  )
const owner = async (page) => {
  const actual = await obtain(page, identity)
  expect(actual).toMatchObject({ id: await person("super-admin"), role: "SUPER_ADMIN", is_impersonating: false })
}

async function inactiveStudent() {
  const account = {
    ...site,
    id: id(4490),
    role: "STUDENT",
    email: "inactive-preview@profiles.invalid",
    name: "Inactive Preview",
    is_active: false,
  }
  await rows(fixtures().from("users").insert(account))
  return account.id
}
test.afterEach(async () => {
  for (const [key, email] of [
    [4490, "inactive-preview@profiles.invalid"],
    [4492, "preview-test@accounts.invalid"],
  ])
    await rows(fixtures().from("users").delete().eq("id", id(key)).eq("email", email))
})

test("preview-scope refuse unavailable users and mismatched role or owner choices before starting a preview", async ({
  page,
  login,
}) => {
  await login("super-admin", platform)
  const student = await target()
  const disabled = await inactiveStudent()
  for (const data of [
    { role: "SUPER_ADMIN" },
    { role: "INSTRUCTOR" },
    { role: "ORG_ADMIN" },
    { ...org, institution_id: id(100) },
    { role: "INSTITUTION_ADMIN", institution_id: id(100) },
    { ...site, role: "STUDENT" },
    { ...student, department_id: id(101) },
    { ...student, role: "bad" },
    { ...student, organization_id: null },
    { ...student, user_id: "wrong" },
    { ...student, clear: true },
  ])
    expect((await issue(page, data)).status()).toBe(400)
  for (const data of [
    { ...org, organization_id: id(4430) },
    { ...site, organization_id: id(2) },
    { ...site, institution_id: id(200) },
    { ...student, user_id: disabled },
    { ...student, user_id: await person("student-au") },
    { ...student, role: "FACULTY" },
    { ...student, user_id: await person("super-admin") },
    { ...student, user_id: id(4491) },
    { ...org, user_id: student.user_id },
  ])
    expect((await issue(page, data)).status()).toBe(404)
  const crossOrigin = await page.request.post(start, {
    headers: { "sec-fetch-site": "cross-site" },
    data: student,
  })
  expect(crossOrigin.status()).toBe(403)
  expect((await page.context().cookies()).some((c) => c.name.startsWith("sa_"))).toBe(false)
  await owner(page)
  const old = Object.entries({ role: "STUDENT", org_id: id(1), inst_id: id(100), user_id: student.user_id }).map(
    ([key, value]) => ({ name: "sa_impersonate_" + key, value, url: page.url().split("/dashboard")[0] }),
  )
  await page.context().addCookies(old)
  await owner(page)
  await page.reload()
  await expect(page).toHaveURL(platform)
  await show(page, student)
  expect((await clear(page)).status()).toBe(200)
  await owner(page)
})

test("preview-directory list only current matches in the selected campus and require a direct platform session", async ({
  page,
  login,
  request,
  browser,
}) => {
  const student = await target()
  for (const url of [choices, people]) expect((await request.get(url)).status()).toBe(401)
  expect((await request.post(start, { data: student })).status()).toBe(401)
  await login("super-admin", platform)
  const options = await obtain(page, choices)
  expect(options.organizations).toContainEqual({
    id: org.organization_id,
    name: "[Synthetic v1] India organization",
  })
  expect(options.institutions).toContainEqual({
    id: id(100),
    name: "[Synthetic v1] India example campus",
    organization_id: id(1),
  })
  const filter = { ...site, role: "STUDENT" }
  await inactiveStudent()
  const result = await obtain(page, people, filter)
  const chosen = await profile("student")
  expect(result.users).toContainEqual({ id: chosen.id, name: chosen.name })
  expect(result.users.every((u) => Object.keys(u).sort().join(",") === "id,name")).toBe(true)
  for (const denied of [await person("student-au"), await person("admin"), id(4490)])
    expect(result.users.map((u) => u.id)).not.toContain(denied)
  const match = await obtain(page, people, { ...filter, search: chosen.name })
  expect(match.users).toContainEqual({ id: chosen.id, name: chosen.name })
  expect((await obtain(page, people, { ...filter, search: "Missing 123" })).users).toEqual([])
  for (const params of [
    {},
    { role: "STUDENT" },
    { ...site, role: "SUPER_ADMIN" },
    { ...filter, search: "x".repeat(101) },
    { ...filter, sort: "email" },
  ])
    expect((await page.request.get(people, { params })).status()).toBe(400)
  expect((await page.request.get(people, { params: { ...filter, organization_id: id(2) } })).status()).toBe(404)
  for (const alias of ["admin", "org-admin", "student", "faculty", "guardian", "hod", "program-head"]) {
    const other = await browser.newPage()
    try {
      await signIn(other, alias)
      for (const url of [choices, people])
        expect((await other.request.get(url, { params: filter })).status()).toBe(403)
      expect((await issue(other, student)).status()).toBe(403)
      expect((await clear(other)).status()).toBe(403)
      expect((await other.context().cookies()).some((c) => c.name === cookie)).toBe(false)
    } finally {
      await other.close()
    }
  }
})

test("preview-session bind each effective role to the verified actor, prevent ordinary requests until explicit exit and retain an audit trail", async ({
  page,
  login,
  browser,
}) => {
  await login("super-admin", platform)
  const actor = await person("super-admin")
  const readHistory = async () =>
    rows(
      fixtures()
        .from("audit_logs")
        .select("action,entity_id,user_id,metadata,created_at")
        .eq("entity_type", "IMPERSONATION")
        .eq("user_id", actor)
        .order("created_at"),
    )
  const before = await readHistory()
  const personView = await target()
  const stored = await show(page, personView)
  await page.goto("/dashboard")
  await expect(page).toHaveURL(landing)
  await expect(page.getByRole("heading", { name: "Student preview" })).toBeVisible()
  const active = await obtain(page, identity)
  expect(active).toMatchObject({
    role: "STUDENT",
    institution_id: id(100),
    organization_id: id(1),
    id: personView.user_id,
    is_impersonating: true,
    original_id: actor,
    original_role: "SUPER_ADMIN",
    email: "",
  })
  const admin = await browser.newPage()
  try {
    await signIn(admin, "super-admin", platform)
    await owner(admin)
    const saved = await obtain(admin, "/api/super-admin/reports", { view: "settings" })
    const writesBefore = await profile("super-admin")
    for (const path of [
      choices,
      people,
      "/api/administration",
      "/api/super-admin/reports?view=settings",
      "/api/notifications",
      "/api/search?q=India",
    ])
      expect((await page.request.get(path)).status()).toBe(403)
    const attempts = [
      [
        "/api/administration",
        {
          action: "organization",
          request: randomUUID(),
          name: "No preview change",
          org_type: "college",
          features: [],
        },
      ],
      ["/api/super-admin/reports", { ...saved.settings, name: "No preview report", request: randomUUID() }],
      ["/api/account/profile", { name: "Preview change" }],
      ["/api/super-admin/reports?view=settings", {}],
    ]
    for (const [path, data] of attempts) expect((await page.request.post(path, { data })).status()).toBe(403)
    expect((await page.request.patch("/api/account/profile", { data: { name: "Wrong actor" } })).status()).toBe(
      403,
    )
    expect(
      (
        await page.request.post("/dashboard/super-admin", { headers: { "Next-Action": "unused" }, data: {} })
      ).status(),
    ).toBe(403)
    expect((await issue(page, org)).status()).toBe(409)
    expect(await obtain(admin, "/api/super-admin/reports", { view: "settings" })).toEqual(saved)
    expect(await profile("super-admin")).toEqual(writesBefore)
    expect(await rows(fixtures().from("organizations").select("id").eq("name", "No preview change"))).toEqual([])
    await page.goto(platform + "/organizations")
    await expect(page).toHaveURL(landing)
    await expect(button(page, "New organization")).toHaveCount(0)
    await admin.context().addCookies([stored])
    expect((await admin.request.get(identity)).status()).toBe(403)
    await admin.goto(landing)
    await expect(admin.getByRole("heading", { name: "Preview unavailable" })).toBeVisible()
    expect((await clear(admin)).status()).toBe(200)
    await owner(admin)
    expect((await obtain(page, identity)).id).toBe(personView.user_id)
  } finally {
    await admin.close()
  }
  await button(page, "Exit preview").click()
  await expect(page).toHaveURL(platform)
  await owner(page)
  expect((await page.context().cookies()).some((c) => c.name === cookie)).toBe(false)
  const added = (await readHistory()).slice(before.length)
  expect(added.map((r) => r.action)).toEqual(["PREVIEW_STARTED", "PREVIEW_ENDED"])
  expect(
    added.every(
      (r) =>
        r.user_id === actor &&
        r.entity_id === personView.user_id &&
        r.created_at &&
        r.metadata.role === "STUDENT" &&
        r.metadata.institution_id === id(100),
    ),
  ).toBe(true)
  expect(JSON.stringify(added)).not.toContain(stored.value)
  await page.context().addCookies([stored])
  expect((await page.request.get(identity)).status()).toBe(403)
  expect((await clear(page)).status()).toBe(200)
  await owner(page)
  expect((await readHistory()).length).toBe(before.length + 2)
})

test("preview-switcher select an actual learner, restore focus and exit a read-only view with the keyboard at phone width", async ({
  page,
  login,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login("super-admin", platform)
  const choose = button(page, "Preview a role")
  await expect(choose).toBeEnabled()
  await choose.press("Enter")
  const dialog = page.getByRole("dialog", { name: "Preview a role" })
  await expect(dialog).toBeVisible()
  await expect(field(dialog, "Role")).toBeFocused()
  await field(dialog, "Role").press("Escape")
  await expect(dialog).toHaveCount(0)
  await expect(choose).toBeFocused()
  let resume
  const blocker = new Promise((resolve) => {
    resume = resolve
  })
  await page.route(
    "**" + choices,
    async (route) => {
      await blocker
      await route.fulfill({ status: 503, json: { error: "Temporarily unavailable" } })
    },
    { times: 1 },
  )
  try {
    await choose.click()
    await expect(dialog.getByText("Loading organizations…")).toBeVisible()
    await expect(button(dialog, "Start preview")).toBeDisabled()
  } finally {
    resume()
  }
  await expect(dialog.getByRole("alert")).toContainText("Unable to load organizations")
  await button(dialog, "Try again").click()
  const role = field(dialog, "Role")
  const organization = field(dialog, "Organization")
  const institution = field(dialog, "Institution")
  const account = field(dialog, "Account")
  const search = field(dialog, "Search by name")
  const startPreview = button(dialog, "Start preview")
  await role.selectOption("STUDENT")
  await organization.selectOption(id(1))
  await institution.selectOption(id(100))
  await search.fill("No named account")
  await expect(dialog.getByText("No matching accounts.")).toBeVisible()
  await expect(startPreview).toBeDisabled()
  await search.fill((await profile("student")).name)
  await account.selectOption(await person("student"))
  await expect(startPreview).toBeEnabled()
  await organization.selectOption(id(2))
  await expect(startPreview).toBeDisabled()
  await expect(institution).toHaveValue("")
  await institution.selectOption(id(200))
  await expect(account.locator('option[value="' + (await person("student")) + '"]')).toHaveCount(0)
  await account.selectOption(await person("student-au"))
  await role.selectOption("FACULTY")
  await expect(startPreview).toBeDisabled()
  await expect(institution).toHaveValue(id(200))
  await expect(account).toHaveValue("")
  await role.selectOption("STUDENT")
  await expect(institution).toHaveValue(id(200))
  await expect(account).toHaveValue("")
  await account.selectOption(await person("student-au"))
  await page.route("**" + start, (route) => route.fulfill({ status: 404, json: { error: "Unavailable" } }), {
    times: 1,
  })
  await startPreview.click()
  await expect(dialog.getByRole("alert")).toContainText("Check that the selection is current")
  await expect(page).toHaveURL(platform)
  await startPreview.press("Enter")
  await expect(page).toHaveURL(landing)
  await expect(page.getByRole("heading", { name: "Student preview" })).toBeVisible()
  await expect(page.getByText("[Synthetic v1] Sydney example campus", { exact: true })).toBeVisible()
  await expect(page.getByText((await profile("student-au")).name, { exact: true })).toBeVisible()
  await expect(page.getByText("Timetable", { exact: true })).toBeVisible()
  await expect(page.getByText("Fees & Billing", { exact: true })).toHaveCount(0)
  await expect(page.getByText("Analytics", { exact: true })).toHaveCount(0)
  await expect(page.getByText(/read-only/i).first()).toBeVisible()
  await expect(page.getByRole("link", { name: "Students", exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true)
  await page.reload()
  await expect(page.getByRole("heading", { name: "Student preview" })).toBeVisible()
  await page.route("**" + start, (route) => route.abort("failed"), { times: 1 })
  await button(page, "Exit preview").click()
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Could not confirm exit")
  await expect(page).toHaveURL(landing)
  await button(page, "Exit preview").press("Enter")
  await expect(page).toHaveURL(platform)
  await owner(page)
})

test("preview-role-bindings match every supported lower role, invalidate outdated access and leave direct users unaffected", async ({
  page,
  login,
}) => {
  await login("super-admin", platform)
  for (const [alias, role] of [
    ["guardian", "PARENT"],
    ["faculty", "FACULTY"],
    ["hod", "HOD"],
    ["program-head", "PROGRAM_HEAD"],
    ["admin", "INSTITUTION_ADMIN"],
    ["org-admin", "ORG_ADMIN"],
  ]) {
    const p = await profile(alias)
    const choice = { ...(role === "ORG_ADMIN" ? org : site), role, user_id: p.id }
    await show(page, choice)
    const active = await obtain(page, identity)
    expect(active).toMatchObject({
      id: p.id,
      role,
      name: p.name,
      institution_id: p.institution_id,
      organization_id: p.organization_id,
      is_impersonating: true,
    })
    await page.goto(landing)
    await expect(button(page, "Exit preview")).toBeVisible()
    expect((await page.request.get("/api/assistant/threads")).status()).toBe(403)
    expect((await page.request.post("/api/assistant/chat", { data: {} })).status()).toBe(403)
    expect((await page.request.post("/api/assistant/thread", { data: {} })).status()).toBe(403)
    expect((await clear(page)).status()).toBe(200)
    await owner(page)
  }
  const candidate = {
    ...site,
    id: id(4492),
    name: "Preview account",
    email: "preview-test@accounts.invalid",
    role: "FACULTY",
    is_active: true,
  }
  const db = fixtures()
  await rows(db.from("users").insert(candidate))
  const select = { ...site, role: "FACULTY", user_id: candidate.id }
  for (const correction of [
    { is_active: false },
    { role: "STUDENT" },
    { organization_id: id(2), institution_id: id(200) },
  ]) {
    await show(page, select)
    await page.goto(landing)
    await expect(page.getByText(candidate.name, { exact: true })).toBeVisible()
    await rows(db.from("users").update(correction).eq("id", candidate.id))
    expect((await page.request.get(identity)).status()).toBe(403)
    expect((await page.request.get("/api/assistant/threads")).status()).toBe(403)
    await page.reload()
    await expect(page.getByRole("heading", { name: "Preview unavailable" })).toBeVisible()
    await expect(page.getByText(candidate.name, { exact: true })).toHaveCount(0)
    await rows(db.from("users").update(candidate).eq("id", candidate.id))
    expect((await page.request.get(identity)).status()).toBe(403)
    await button(page, "Exit preview").click()
    await expect(page).toHaveURL(platform)
    await owner(page)
  }
})

test("preview-shortcuts open scoped organization, administrator and institution views from the directory without a selected student", async ({
  page,
  login,
}) => {
  await login("super-admin", platform + "/organizations")
  const institution = "[Synthetic v1] India example campus"
  const organization = "[Synthetic v1] India organization"
  for (const [route, label, record, role] of [
    ["organizations", "Preview organization", organization, "ORG_ADMIN"],
    ["institutions", "Preview institution", institution, "INSTITUTION_ADMIN"],
    ["org-admins", "Preview access", (await profile("org-admin")).name, "ORG_ADMIN"],
  ]) {
    await page.goto(platform + "/" + route)
    const row = page.getByRole("row").filter({ hasText: record })
    await button(row, label).click()
    await expect(page).toHaveURL(landing)
    const effective = await obtain(page, identity)
    expect(effective).toMatchObject({
      role,
      organization_id: id(1),
      is_impersonating: true,
      is_timetable_builder: false,
    })
    if (route === "org-admins") expect(effective.id).toBe(await person("org-admin"))
    if (role === "INSTITUTION_ADMIN") {
      expect(effective.institution_id).toBe(id(100))
      await expect(page.getByText(institution, { exact: true })).toBeVisible()
      await expect(page.getByText("Students", { exact: true })).toBeVisible()
    } else {
      expect(effective.institution_id).toBeNull()
      await expect(page.getByText(organization, { exact: true })).toBeVisible()
      await expect(page.getByText(institution, { exact: true })).toBeVisible()
      await expect(page.getByText("[Synthetic v1] Sydney example campus", { exact: true })).toHaveCount(0)
    }
    await button(page, "Exit preview").click()
    await expect(page).toHaveURL(platform)
    await owner(page)
  }
})

test("preview-expiry hide a stale preview at the browser deadline or on a missed identity check until explicit exit", async ({
  page,
  login,
}) => {
  await page.clock.install()
  await login("super-admin", platform)
  const student = await target()
  const name = (await profile("student")).name
  const exit = button(page, "Exit preview")
  const display = page.getByRole("heading", { name: "Student preview" })
  const stale = page.getByRole("heading", { name: "Preview unavailable" })
  for (const timed of [false, true]) {
    await show(page, student)
    await page.goto(landing)
    await expect(display).toBeVisible()
    await expect(exit).toBeEnabled()
    await expect(page.getByText(name, { exact: true })).toBeVisible()
    // This advances the browser only. The database separately enforces
    // its own actual expiry in supabase/tests/role_preview.sql.
    if (timed) {
      await page.clock.fastForward(13 * 60000)
      await expect(display).toBeVisible()
      await page.clock.fastForward(121000)
    } else {
      await page.route("**" + identity, (route) => route.fulfill({ status: 503, json: { error: "Unavailable" } }))
      await page.clock.fastForward(31000)
    }
    await expect(stale).toBeVisible()
    await expect(display).toHaveCount(0)
    await expect(page.getByText(name, { exact: true })).toHaveCount(0)
    await expect(page.getByRole("region", { name: "Dashboard menu" })).toHaveCount(0)
    expect((await page.request.get("/api/administration")).status()).toBe(403)
    if (!timed) await page.unroute("**" + identity)
    await exit.click()
    await expect(page).toHaveURL(platform)
    await owner(page)
  }
})
