import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { test, expect, signIn } from "./roles.mjs"
import { asUser, fixtures, rows } from "./local.mjs"
import { fixtureId as id } from "../scripts/fixtures/academic.mjs"
import { person } from "./course.mjs"
import { followSetup, messages } from "./mail.mjs"

const route = "/api/administration"
const home = "/dashboard/org-admin"
const globalHome = "/dashboard/super-admin"
const orgs = globalHome + "/organizations"
const admins = globalHome + "/org-admins"
const campusPage = globalHome + "/institutions"
const org = id(1),
  campus = id(100),
  other = id(200)
const mail = (name) => "registry-" + name + "@skillarc-fixtures.invalid"
const send = (page, data) => page.request.post(route, { data: { request: randomUUID(), ...data } })
const invalid = (page, change, status) =>
  send(page, change).then((response) => expect(response.status()).toBe(status))
const result = async (response, expected = 200) => {
  expect(response.status()).toBe(expected)
  expect(response.headers()["cache-control"]).toContain("no-store")
  const body = await response.json()
  expect(JSON.stringify(body)).not.toMatch(/action_link|actionLink|password|access_token|refresh_token/i)
  return body
}
const board = async (page) => result(await page.request.get(route))
const button = (page, name) => page.getByRole("button", { name, exact: true })
const panel = (page, name) => page.getByRole("dialog", { name, exact: true })
const office = (page, name) => page.getByRole("article", { name, exact: true })
const record = (table, key) => rows(fixtures().from(table).select("*").eq("id", key).single())
const users = (email) =>
  rows(
    fixtures().from("users").select("id,name,role,is_active,institution_id,organization_id").eq("email", email),
  )
const checkCount = (table, name) => rows(fixtures().from(table).select("id").eq("name", name))
const member = (site, email, name) => ({ action: "invite", role: "INSTITUTION_ADMIN", campus: site, email, name })
const newCampus = (organization, name, domain) => ({ action: "campus", organization, name, domain })
const organization = (name, changes = {}) => ({
  action: "organization",
  name,
  org_type: "college",
  features: ["report_cards"],
  ...changes,
})
const enter = async (browser, alias, destination) => {
  const page = await browser.newPage()
  try {
    await signIn(page, alias, destination)
    return page
  } catch (error) {
    await page.close()
    throw error
  }
}
const setup = async (page, email, destination) => {
  const [letter] = await messages(email)
  expect(!!letter).toBeTruthy()
  await followSetup(page, letter, "invite")
  await page.getByPlaceholder("Create a password").fill(process.env.WEB_TEST_PASSWORD)
  await page.getByPlaceholder("Re-enter your password").fill(process.env.WEB_TEST_PASSWORD)
  await button(page, "Set password and continue").click()
  await expect(page).toHaveURL(destination)
  await expect(page.getByRole("button", { name: /Log out/ }).first()).toBeVisible()
}

test("admin-interrupted-identity-recovery review and recover only the original actor's bound invitation without sending mail", async ({ page, login, browser }) => {
  const db = fixtures()
  const actor = await person("org-admin")
  const request = randomUUID()
  const email = mail("interrupted-identity")
  const name = "Synthetic interrupted administrator"
  await login("org-admin", home)
  const reservation = await rows(db.rpc("change_directory", {
    p_actor: actor, p: { ...member(campus, email, name), request },
  }))
  expect(reservation).toMatchObject({ status: 100, email, binding: expect.any(String) })
  const created = await db.auth.admin.generateLink({
    type: "invite", email, options: { data: { directory_reservation: reservation.binding } },
  })
  expect(created.error).toBeNull()
  const identity = created.data.user.id
  expect(await users(email)).toEqual([])
  expect(await messages(email)).toHaveLength(0)

  // The disposable runner generates its project name dynamically. Select only
  // its database on the dedicated test port and age exactly this reservation.
  const containers = execFileSync("docker", ["ps", "--filter", "publish=58522", "--format", "{{.Names}}"], { encoding: "utf8" }).trim().split("\n")
  expect(containers).toHaveLength(1)
  expect(containers[0]).toMatch(/^supabase_db_skillarc-web-[0-9a-f]{8}-[0-9a-f]{3}$/)
  expect(actor).toMatch(/^[0-9a-f-]{36}$/i)
  expect(request).toMatch(/^[0-9a-f-]{36}$/i)
  execFileSync("docker", ["exec", "-i", containers[0], "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1"], {
    input: `DO $$ DECLARE changed integer; BEGIN
      UPDATE skillarc_private.directory_invites SET reserved_at=clock_timestamp()-interval '6 minutes'
      WHERE actor='${actor}'::uuid AND request_id='${request}'::uuid AND status='RESERVED' AND target_id IS NULL;
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF changed <> 1 THEN RAISE EXCEPTION 'Expected one synthetic reservation'; END IF;
    END $$;`,
  })

  const recovery = route + "/recovery"
  const outsider = await enter(browser, "super-admin", admins)
  try {
    const foreign = await result(await outsider.request.get(recovery))
    expect(foreign.some((item) => item.request === request)).toBe(false)
    expect((await outsider.request.post(recovery, { data: { request } })).status()).toBe(403)
    expect(await users(email)).toEqual([])
    const peerEmail = mail("recovery-peer")
    const peerAuth = await db.auth.admin.createUser({ email: peerEmail, password: process.env.WEB_TEST_PASSWORD, email_confirm: true })
    expect(peerAuth.error).toBeNull()
    const peerId = peerAuth.data.user.id
    let peer
    try {
      await rows(db.from("users").insert({ id: peerId, email: peerEmail, name: "Synthetic recovery peer", role: "ORG_ADMIN", organization_id: org, is_active: true }))
      peer = await browser.newPage()
      await peer.goto("/auth/login")
      await peer.getByPlaceholder("institutional.email@edu.com").fill(peerEmail)
      await peer.getByPlaceholder("Enter your password").fill(process.env.WEB_TEST_PASSWORD)
      await button(peer, "Sign in").click()
      await expect(peer).toHaveURL(home)
      const peerPending = await result(await peer.request.get(recovery))
      expect(peerPending.some((entry) => entry.request === request)).toBe(false)
      expect((await peer.request.post(recovery, { data: { request } })).status()).toBe(403)
      expect(await users(email)).toEqual([])
    } finally {
      if (peer) await peer.close()
      const removed = await db.from("users").delete().eq("id", peerId)
      const removedAuth = await db.auth.admin.deleteUser(peerId)
      expect(removed.error).toBeNull()
      expect(removedAuth.error).toBeNull()
    }
    const pending = await result(await page.request.get(recovery))
    expect(pending).toContainEqual(expect.objectContaining({ request, email, name, role: "INSTITUTION_ADMIN" }))
    await button(page, "Check interrupted invitations").click()
    // Scope the control to its text container.
    const item = page.locator("div").filter({ hasText: email }).filter({ has: button(page, "Review recovery") }).last()
    await expect(item).toContainText(name)
    await button(item, "Review recovery").click()
    const dialog = panel(page, "Recover administrator invitation?")
    await expect(dialog).toContainText("No email will be sent")
    const response = page.waitForResponse((value) => value.url().endsWith(recovery) && value.request().method() === "POST")
    await button(dialog, "Recover administrator").click()
    expect(await result(await response)).toMatchObject({ id: identity, delivery: "failed", status: 202 })
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText(/Administrator recovered\. No email was sent/)).toBeVisible()
    await expect(item).toHaveCount(0)
    const recovered = office(page, "[Synthetic v1] India example campus").getByRole("listitem").filter({ hasText: email })
    await expect(recovered).toBeVisible()
    await expect(button(recovered, "Resend invitation")).toBeEnabled()
    const saved = await users(email)
    expect(saved).toEqual([expect.objectContaining({ id: identity, name, role: "INSTITUTION_ADMIN", is_active: true, institution_id: campus, organization_id: org })])
    expect(await messages(email)).toHaveLength(0)
    expect((await result(await page.request.get(recovery))).some((item) => item.request === request)).toBe(false)
    expect((await page.request.post(recovery, { data: { request } })).status()).toBe(409)
    expect(await users(email)).toEqual(saved)
    const history = await rows(db.from("audit_logs").select("action,user_id,metadata").eq("entity_id", identity).eq("action", "ADMINISTRATOR_INVITED"))
    expect(history).toEqual([expect.objectContaining({ user_id: actor, metadata: expect.objectContaining({ recovered: true, institution_id: campus }) })])
  } finally {
    await outsider.close()
  }
})

test("organization-admin-cross-institution-management create and update two owned campuses, verify independent records and reject reassignment", async ({
  page,
  login,
  browser,
}) => {
  await login("org-admin", home)
  const name = "Campus registration north",
    second = "Campus registration south"
  const editor = panel(page, "Create institution")
  const launch = button(page, "Create institution")
  await launch.press("Enter")
  await expect(editor).toBeVisible()
  await editor.getByLabel("Institution name").fill("  ")
  await editor.getByLabel("Domain").fill("bad domain")
  await expect(button(editor, "Save institution")).toBeDisabled()
  await editor.getByLabel("Institution name").fill(name)
  await expect(button(editor, "Save institution")).toBeDisabled()
  await editor.getByLabel("Domain").fill("North.Skillarc-Fixtures.Invalid")
  await button(editor, "Save institution").click()
  await expect(editor).toHaveCount(0)
  await expect(office(page, name)).toContainText("north.skillarc-fixtures.invalid")
  const [first] = await checkCount("institutions", name)
  expect(await record("institutions", first.id)).toMatchObject({
    name,
    domain: "north.skillarc-fixtures.invalid",
    organization_id: org,
    revision: 1,
  })
  const otherCampus = await result(
    await send(page, newCampus(org, second, "south.skillarc-fixtures.invalid")),
    201,
  )
  const north = name + " studio",
    south = second + " studio"
  await page.reload()
  for (const [old, label] of [
    [name, north],
    [second, south],
  ]) {
    await button(office(page, old), "Edit institution").click()
    const dialog = panel(page, "Edit institution")
    await dialog.getByLabel("Institution name").fill(label)
    await button(dialog, "Save changes").click()
    await expect(dialog).toHaveCount(0)
    await expect(office(page, label)).toBeVisible()
  }
  const [a, b] = await Promise.all([record("institutions", first.id), record("institutions", otherCampus.id)])
  expect(a).toMatchObject({ name: north, organization_id: org, revision: 2 })
  expect(b).toMatchObject({ name: south, organization_id: org, revision: 2 })
  const global = await enter(browser, "super-admin", campusPage)
  try {
    for (const label of [north, south]) {
      const row = global.getByRole("row").filter({ hasText: label })
      await expect(row).toContainText("India organization")
    }
    const foreign = await record("institutions", other)
    await invalid(page, { ...newCampus(org, "Move", "override.invalid"), id: other, version: 1 }, 404)
    await invalid(page, { ...newCampus(id(2), "Move", "override.invalid"), id: first.id, version: 2 }, 403)
    await invalid(page, newCampus(id(2), "Outside", "outside.invalid"), 403)
    await invalid(page, { ...newCampus(org, "Stale", "stale.invalid"), id: first.id, version: 1 }, 409)
    await invalid(
      page,
      { ...newCampus(org, "Incorrect", "https://invalid.example"), id: first.id, version: 2 },
      400,
    )
    await invalid(page, newCampus(org, "Reused", "NORTH.skillarc-fixtures.invalid"), 409)
    expect(await record("institutions", other)).toEqual(foreign)
    expect(await record("institutions", first.id)).toEqual(a)
    expect(await record("institutions", otherCampus.id)).toEqual(b)
    expect((await board(page)).campuses.every((c) => c.organization_id === org)).toBe(true)
  } finally {
    await global.close()
  }
})

test("admin-campus-concurrency bind retries to one institution and reject stale changes, unknown fields and unowned tenants", async ({
  page,
  login,
  browser,
}) => {
  await login("org-admin", home)
  const value = newCampus(org, "Campus concurrent change", "race-campus.invalid")
  const request = randomUUID()
  const answers = await Promise.all([send(page, { ...value, request }), send(page, { ...value, request })])
  const created = await result(answers[0], 201)
  expect(await result(answers[1], 201)).toEqual(created)
  expect(await checkCount("institutions", value.name)).toEqual([{ id: created.id }])
  await invalid(page, { ...value, request, name: "Conflicting request" }, 409)
  await invalid(page, { ...value, academic_time_zone: "UTC" }, 400)
  await invalid(page, { action: "delete", id: created.id }, 400)
  const same = await enter(browser, "org-admin", home)
  try {
    const mutate = (actor, tag) => send(actor, { ...value, id: created.id, name: value.name + tag, version: 1 })
    const race = await Promise.all([mutate(page, " one"), mutate(same, " two")])
    expect(race.map((outcome) => outcome.status()).sort()).toEqual([200, 409])
    const saved = await record("institutions", created.id)
    expect(saved).toMatchObject({ revision: 2, name: value.name + (race[0].ok() ? " one" : " two") })
    const direct = await asUser("org-admin")
    const moved = await direct
      .from("institutions")
      .update({ organization_id: id(2) })
      .eq("id", created.id)
      .select("id")
    expect(moved.data ?? []).toEqual([])
    expect(await record("institutions", created.id)).toEqual(saved)
    const logs = await rows(
      fixtures().from("audit_logs").select("user_id,action,entity_type").eq("entity_id", created.id),
    )
    expect(logs.map((entry) => entry.action).sort()).toEqual(["INSTITUTION_CREATED", "INSTITUTION_UPDATED"])
    const account = await person("org-admin")
    expect(logs.every((entry) => entry.user_id === account && entry.entity_type === "INSTITUTION")).toBe(true)
  } finally {
    await same.close()
  }
})
test("organization-admin-administrator-changes invite an institution administrator, exercise current access and revoke it without erasing history", async ({
  page,
  login,
  browser,
}) => {
  const name = "Synthetic city officer",
    email = mail("officer")
  const expected = "[Synthetic v1] India example campus"
  const now = await person("org-admin")
  await login("org-admin", home)
  const site = office(page, expected)
  await button(site, "Invite administrator").click()
  const form = panel(page, "Invite institution administrator")
  await expect(form).toContainText(expected)
  await expect(form.locator('input[type="password"]')).toHaveCount(0)
  await form.getByLabel("Full name").fill(name)
  await form.getByLabel("Email address").fill("invalid")
  await expect(button(form, "Send invitation")).toBeDisabled()
  await form.getByLabel("Email address").fill(email)
  await button(form, "Send invitation").click()
  await expect(form).toHaveCount(0)
  await expect(site).toContainText(email)
  const list = await users(email)
  expect(list).toHaveLength(1)
  const [officer] = list
  expect(officer).toMatchObject({
    name,
    is_active: true,
    role: "INSTITUTION_ADMIN",
    institution_id: campus,
    organization_id: org,
  })
  expect(await messages(email)).toHaveLength(1)
  await invalid(page, member(campus, email, name), 409)
  expect(await messages(email)).toHaveLength(1)
  const active = await browser.newPage(),
    fresh = await browser.newPage()
  try {
    await setup(active, email, "/dashboard/institution-admin")
    expect((await active.request.get("/api/dashboard/events")).status()).toBe(200)
    expect((await active.request.get(route)).status()).toBe(403)
    const entry = site.getByRole("listitem").filter({ hasText: email })
    await button(entry, "Revoke access").click()
    const prompt = panel(page, "Revoke administrator access")
    await expect(prompt).toContainText(email)
    await button(prompt, "Keep access").click()
    expect(await users(email)).toEqual(list)
    await button(entry, "Revoke access").click()
    await expect(button(prompt, "Confirm revocation")).toBeDisabled()
    await prompt.getByLabel("Reason").fill("Synthetic handover finished")
    await button(prompt, "Confirm revocation").click()
    await expect(prompt).toHaveCount(0)
    await expect(entry).toContainText("Revoked")
    await page.reload()
    await expect(entry).toContainText("Revoked")
    await expect(button(entry, "Resend invitation")).toHaveCount(0)
    expect(await users(email)).toEqual([{ ...officer, is_active: false }])
    expect((await active.request.get("/api/dashboard/events")).status()).toBe(403)
    await active.reload()
    await expect(active).toHaveURL("/auth/inactive")
    await fresh.goto("/auth/login")
    await fresh.getByPlaceholder("institutional.email@edu.com").fill(email)
    await fresh.getByPlaceholder("Enter your password").fill(process.env.WEB_TEST_PASSWORD)
    await button(fresh, "Sign in").click()
    await expect(fresh).toHaveURL("/auth/inactive")
    await invalid(page, member(campus, email, name), 409)
    expect(await messages(email)).toHaveLength(1)
    const history = await rows(
      fixtures()
        .from("audit_logs")
        .select("action,user_id,entity_id,created_at,metadata")
        .eq("entity_id", officer.id),
    )
    const accepted = history.find((entry) => entry.action === "ADMINISTRATOR_INVITED")
    const revoked = history.find((entry) => entry.action === "ADMINISTRATOR_REVOKED")
    expect(accepted).toMatchObject({ user_id: now, entity_id: officer.id, created_at: expect.any(String) })
    expect(revoked).toMatchObject({
      user_id: now,
      entity_id: officer.id,
      created_at: expect.any(String),
      metadata: {
        from_active: true,
        to_active: false,
        institution_id: campus,
        reason: "Synthetic handover finished",
      },
    })
    expect((await fixtures().auth.admin.getUserById(officer.id)).data.user?.id).toBe(officer.id)
  } finally {
    await active.close()
    await fresh.close()
  }
})

test("admin-revocation-race serialize administrator changes and keep other organizations, teaching and learner accounts intact", async ({
  page,
  login,
  browser,
}) => {
  await login("org-admin", home)
  const name = "Controlled office",
    email = mail("race")
  const request = randomUUID()
  const change = { ...member(campus, email, name), request }
  const responses = await Promise.all([send(page, change), send(page, change)])
  const answer = await result(responses[0], 201)
  expect(await result(responses[1], 201)).toEqual(answer)
  const [target] = await users(email)
  expect(target.id).toBe(answer.id)
  expect(await messages(email)).toHaveLength(1)
  await invalid(page, { ...change, name: "Conflicting name" }, 409)
  const before = await record("users", target.id)
  const revoke = { action: "revoke", id: target.id, version: 1, reason: "Synthetic review complete" }
  await invalid(page, { ...revoke, version: 2 }, 409)
  await invalid(page, { ...revoke, reason: "  " }, 400)
  const outsider = await enter(browser, "admin-au", "/dashboard/institution-admin")
  const officeUser = await enter(browser, "admin", "/dashboard/institution-admin")
  try {
    await invalid(outsider, revoke, 403)
    await invalid(officeUser, revoke, 403)
    await invalid(officeUser, member(campus, mail("peer"), "Unsupported"), 403)
    const peer = await officeUser.request.put("/api/faculty/" + target.id, {
      data: { name: "Unsupported rename", role: "FACULTY", revision: 1 },
    })
    expect(peer.status()).toBe(404)
    expect(await record("users", target.id)).toEqual(before)
  } finally {
    await outsider.close()
    await officeUser.close()
  }
  for (const alias of ["student", "faculty", "guardian", "admin-au", "org-admin", "super-admin"]) {
    const id = await person(alias)
    const previous = await record("users", id)
    await invalid(page, { ...revoke, id }, 404)
    expect(await record("users", id)).toEqual(previous)
  }
  const race = await Promise.all([send(page, revoke), send(page, revoke)])
  expect(race.map((value) => value.status()).sort()).toEqual([200, 409])
  const after = await record("users", target.id)
  expect(after).toMatchObject({ is_active: false, role: "INSTITUTION_ADMIN", institution_id: campus })
  await invalid(page, { action: "resend", id: target.id, version: 2 }, 409)
  expect(await record("users", target.id)).toEqual(after)
  expect(await messages(email)).toHaveLength(1)
  const actions = await rows(fixtures().from("audit_logs").select("action").eq("entity_id", target.id))
  expect(actions.filter((action) => action.action === "ADMINISTRATOR_REVOKED")).toHaveLength(1)
})

test("admin-authority-denials require active direct management, refuse raw role changes and preserve existing identities", async ({
  page,
  login,
  browser,
  request,
}) => {
  expect((await request.get(route)).status()).toBe(401)
  await login("org-admin", home)
  const viewer = await board(page)
  expect(viewer.role).toBe("ORG_ADMIN")
  expect(viewer.administrators.every((u) => u.role === "INSTITUTION_ADMIN" && u.organization_id === org)).toBe(
    true,
  )
  const keys = await Promise.all(["faculty", "admin", "admin-au", "org-admin", "student"].map(person))
  const stored = () => rows(fixtures().from("users").select("*").in("id", keys).order("id"))
  const before = await stored()
  await invalid(page, member(other, mail("denied"), "Foreign officer"), 404)
  await invalid(
    page,
    { action: "invite", role: "ORG_ADMIN", organization: org, email: mail("denied"), name: "Wrong level" },
    403,
  )
  await invalid(
    page,
    { action: "invite", role: "SUPER_ADMIN", organization: org, email: mail("denied"), name: "Wrong level" },
    400,
  )
  await invalid(page, organization("Not allowed"), 403)
  await invalid(
    page,
    member(campus, before.find((user) => user.role === "STUDENT").email, "Existing student"),
    409,
  )
  await invalid(
    page,
    member(campus, before.find((user) => user.institution_id === other).email, "Other institution"),
    409,
  )
  const existing = await person("faculty")
  for (const alias of ["org-admin", "admin"]) {
    const direct = await asUser(alias)
    const change = await direct
      .from("users")
      .update({ role: "INSTITUTION_ADMIN" })
      .eq("id", existing)
      .select("id")
    expect(change.data ?? []).toEqual([])
  }
  for (const [alias, path] of [
    ["student", "student"],
    ["faculty", "faculty"],
    ["hod", "hod"],
    ["program-head", "program-head"],
    ["guardian", "parent"],
    ["admin", "institution-admin"],
  ]) {
    const outsider = await enter(browser, alias, "/dashboard/" + path)
    try {
      expect((await outsider.request.get(route)).status()).toBe(403)
      await invalid(outsider, organization("Not allowed"), 403)
      await invalid(outsider, newCampus(org, "Not allowed", "no.invalid"), 403)
      await invalid(outsider, member(campus, mail("denied"), "Not allowed"), 403)
    } finally {
      await outsider.close()
    }
  }
  expect(await users(mail("denied"))).toEqual([])
  expect(await messages(mail("denied"))).toHaveLength(0)
  expect(await stored()).toEqual(before)
  expect(await checkCount("institutions", "Not allowed")).toEqual([])
})
test("super-admin-organization-edits publish an organization and campus, change an available module and preserve tenant boundaries", async ({
  page,
  login,
  browser,
}) => {
  await login("super-admin", orgs)
  const name = "Institution network test",
    campusName = "Institution network studio"
  await button(page, "Create organization").click()
  const dialog = panel(page, "Create organization")
  await dialog.getByLabel("Organization name").fill(name)
  const type = dialog.getByLabel("Organization type")
  await type.selectOption("school")
  await expect(dialog.getByRole("checkbox", { name: "Placements Portal" })).toHaveCount(0)
  await type.selectOption("college")
  await dialog.getByRole("checkbox", { name: "Placements Portal", exact: true }).check()
  await button(dialog, "Save organization").click()
  await expect(dialog).toHaveCount(0)
  const [created] = await checkCount("organizations", name)
  const initial = await record("organizations", created.id)
  expect(initial).toMatchObject({
    org_type: "college",
    features: expect.arrayContaining(["placements"]),
    revision: 1,
  })
  await page.reload()
  const entry = page.getByRole("row").filter({ hasText: name })
  await button(entry, "Edit organization").click()
  const editor = panel(page, "Edit organization")
  const field = editor.getByLabel("Organization name")
  await field.fill(name + " revised")
  await editor.getByRole("checkbox", { name: "Placements Portal", exact: true }).uncheck()
  await editor.getByRole("checkbox", { name: "Billing & Statements", exact: true }).check()
  await button(editor, "Save changes").click()
  await expect(editor).toHaveCount(0)
  const saved = await record("organizations", created.id)
  expect(saved).toMatchObject({
    name: name + " revised",
    revision: 2,
    features: expect.arrayContaining(["billing"]),
  })
  expect(saved.features).not.toContain("placements")
  await expect(entry).toContainText(name + " revised")
  const unowned = await enter(browser, "org-admin", home)
  try {
    const stale = { ...organization(name), id: created.id, version: 1 }
    await invalid(page, stale, 409)
    await invalid(page, organization("  " + name.toUpperCase() + " REVISED "), 409)
    await invalid(page, organization("Invalid feature", { features: ["not-in-catalog"] }), 400)
    await invalid(page, organization("Invalid school", { org_type: "school", features: ["placements"] }), 400)
    await invalid(unowned, { ...stale, version: 2 }, 403)
    await invalid(unowned, newCampus(created.id, campusName, "studio.invalid"), 403)
    expect(await record("organizations", created.id)).toEqual(saved)
    expect(await checkCount("institutions", campusName)).toEqual([])
    await page.goto(campusPage)
    await button(page, "Create institution").click()
    const institution = panel(page, "Create institution")
    await institution.getByLabel("Organization", { exact: true }).selectOption(created.id)
    await institution.getByLabel("Institution name").fill(campusName)
    await institution.getByLabel("Domain").fill("studio.invalid")
    await button(institution, "Save institution").click()
    await expect(institution).toHaveCount(0)
    await page.reload()
    const row = page.getByRole("row").filter({ hasText: campusName })
    await expect(row).toContainText(name + " revised")
    const [site] = await checkCount("institutions", campusName)
    expect(await record("institutions", site.id)).toMatchObject({
      organization_id: created.id,
      domain: "studio.invalid",
    })
    await button(row, "Edit institution").click()
    const edit = panel(page, "Edit institution")
    await edit.getByLabel("Institution name").fill(campusName + " east")
    await button(edit, "Save changes").click()
    await expect(edit).toHaveCount(0)
    expect(await record("institutions", site.id)).toMatchObject({
      name: campusName + " east",
      organization_id: created.id,
      revision: 2,
    })
    await unowned.reload()
    await expect(unowned.getByText(campusName + " east")).toHaveCount(0)
    expect((await board(unowned)).campuses.some((entry) => entry.id === site.id)).toBe(false)
  } finally {
    await unowned.close()
  }
})

test("admin-organization-invitation use mailbox setup for a new organization administrator and revoke only the assigned role", async ({
  login,
  page,
  browser,
}) => {
  await login("super-admin", admins)
  const name = "Synthetic executive",
    email = mail("executive")
  const created = await result(await send(page, organization("Executive office")), 201)
  const site = await result(
    await send(page, newCampus(created.id, "Executive campus", "executive-campus.invalid")),
    201,
  )
  await page.reload()
  await button(page, "Invite organization administrator").click()
  const form = panel(page, "Invite organization administrator")
  await form.getByLabel("Full name").fill(name)
  await form.getByLabel("Email address").fill(email)
  await form.getByLabel("Organization", { exact: true }).selectOption(created.id)
  await expect(form.locator('input[type="password"]')).toHaveCount(0)
  await button(form, "Send invitation").click()
  await expect(form).toHaveCount(0)
  const row = page.getByRole("row").filter({ hasText: email })
  await expect(row).toContainText("Executive office")
  const [user] = await users(email)
  expect(user).toMatchObject({
    name,
    role: "ORG_ADMIN",
    organization_id: created.id,
    is_active: true,
    institution_id: null,
  })
  const account = await browser.newPage()
  try {
    await setup(account, email, home)
    await expect(office(account, "Executive campus")).toBeVisible()
    await expect(account.getByText(/India example campus/)).toHaveCount(0)
    for (const [version, enabled] of [
      [0, false],
      [1, true],
      [2, false],
    ]) {
      const features = enabled ? ["report_cards", "placements"] : ["report_cards"]
      if (version) {
        await result(await send(page, organization("Executive office", { id: created.id, version, features })))
        await account.reload()
      }
      const nav = account.getByRole("navigation")
      await expect(nav.getByRole("link", { name: "Events", exact: true })).toBeVisible()
      await expect(nav.getByRole("link", { name: "Placements", exact: true })).toHaveCount(enabled ? 1 : 0)
      const available = await result(await account.request.get("/api/org-features"))
      expect(available.features.sort()).toEqual([...features].sort())
      const dashboard = await account.request.get("/api/dashboard/placements")
      expect(dashboard.status()).toBe(enabled ? 200 : 403)
      if (enabled) expect((await dashboard.json()).campuses.map((c) => c.id)).toEqual([site.id])
    }
    const scoped = await board(account)
    expect(scoped.campuses.map((c) => c.id)).toEqual([site.id])
    await invalid(account, { action: "revoke", id: user.id, version: 1, reason: "Self" }, 404)
    await invalid(account, member(campus, mail("no"), "Outside"), 404)
    await invalid(
      account,
      { action: "organization", name: "Unsupported", org_type: "college", features: [] },
      403,
    )
    await expect(button(row, "Reset password")).toHaveCount(0)
    await button(row, "Revoke access").click()
    const prompt = panel(page, "Revoke administrator access")
    await prompt.getByLabel("Reason").fill("Synthetic review finished")
    await button(prompt, "Confirm revocation").click()
    await expect(prompt).toHaveCount(0)
    await expect(row).toContainText("Revoked")
    expect((await account.request.get(route)).status()).toBe(403)
    await account.reload()
    await expect(account).toHaveURL("/auth/inactive")
    expect(await users(email)).toEqual([{ ...user, is_active: false }])
    expect((await record("institutions", site.id)).organization_id).toBe(created.id)
    expect(await users(mail("no"))).toEqual([])
  } finally {
    await account.close()
  }
})

test("admin-organization-retry preserve a lost creation response, reject conflicting submissions and keep historical features", async ({
  page,
  login,
  browser,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login("super-admin", orgs)
  const name = "North library education"
  const launch = button(page, "Create organization")
  await launch.press("Enter")
  const form = panel(page, "Create organization")
  await form.getByLabel("Organization name").fill(name)
  const submit = button(form, "Save organization")
  let saved
  await page.route(
    "**" + route,
    async (intercept) => {
      if (intercept.request().method() !== "POST") return intercept.continue()
      saved = (await intercept.fetch()).status()
      await intercept.abort("failed")
    },
    { times: 1 },
  )
  await submit.press("Enter")
  await expect(form.getByRole("alert")).toContainText("Unable to confirm")
  expect(saved).toBe(201)
  const first = await checkCount("organizations", name)
  expect(first).toHaveLength(1)
  await submit.press("Enter")
  await expect(form).toHaveCount(0)
  expect(await checkCount("organizations", name)).toEqual(first)
  const db = fixtures(),
    legacy = id(1955)
  await rows(
    db.from("organizations").insert({
      id: legacy,
      name: "Historical offer",
      org_type: "college",
      features: ["report_cards", "historic_extension"],
    }),
  )
  const another = await enter(browser, "super-admin", orgs)
  try {
    const edit = { id: legacy, version: 1 }
    const answers = await Promise.all([
      send(page, organization("First rename", edit)),
      send(another, organization("Second rename", edit)),
    ])
    expect(answers.map((r) => r.status()).sort()).toEqual([200, 409])
    const current = await record("organizations", legacy)
    expect(current.name).toBe(answers[0].ok() ? "First rename" : "Second rename")
    expect(current.features.sort()).toEqual(["historic_extension", "report_cards"])
    await invalid(page, { action: "delete", id: legacy }, 400)
    expect((await record("organizations", legacy)).name).toBe(current.name)
    const audit = await rows(db.from("audit_logs").select("action").eq("entity_id", legacy))
    expect(audit.map((e) => e.action)).toEqual(["ORGANIZATION_UPDATED"])
  } finally {
    await another.close()
  }
})
test("admin-invitation-recovery keep a saved membership after failed delivery and retry an invitation without changing the account", async ({
  page,
  login,
  browser,
}) => {
  const email = mail("outage")
  await login("org-admin", home)
  const form = member(campus, email, "Synthetic delivery recovery")
  const created = await result(await send(page, form), 202)
  expect(created.delivery).toBe("failed")
  const saved = await users(email)
  expect(saved).toHaveLength(1)
  expect(await messages(email)).toHaveLength(0)
  await page.reload()
  const card = office(page, "[Synthetic v1] India example campus")
  const entry = card.getByRole("listitem").filter({ hasText: email })
  await expect(entry).toContainText("Delivery failed")
  await button(entry, "Resend invitation").click()
  const prompt = panel(page, "Resend invitation")
  await expect(prompt).toContainText(email)
  await button(prompt, "Confirm resend").click()
  await expect(prompt).toHaveCount(0)
  await expect.poll(async () => (await messages(email)).length).toBe(1)
  await expect(entry).toContainText("Invitation sent")
  await page.reload()
  await expect(entry).toContainText("Invitation sent")
  expect(await users(email)).toEqual(saved)
  const current = (await board(page)).administrators.find((a) => a.id === created.id)
  await invalid(page, { action: "resend", id: created.id, version: current.revision }, 429)
  expect(await messages(email)).toHaveLength(1)
  expect(await users(email)).toEqual(saved)
  const recipient = await browser.newPage()
  try {
    await followSetup(recipient, (await messages(email))[0], "recovery")
    const secret = process.env.WEB_TEST_PASSWORD
    await recipient.getByPlaceholder("Enter a new password", { exact: true }).fill(secret)
    await recipient.getByPlaceholder("Re-enter your new password").fill(secret)
    await button(recipient, "Update password").click()
    await expect(recipient).toHaveURL("/dashboard/institution-admin")
    expect((await recipient.request.get("/api/dashboard/events")).status()).toBe(200)
    await page.reload()
    await expect(entry).toContainText("Signed in")
    await expect(button(entry, "Resend invitation")).toHaveCount(0)
    await invalid(page, { action: "resend", id: created.id, version: current.revision }, 409)
    expect(await messages(email)).toHaveLength(1)
    expect(await users(email)).toEqual(saved)
  } finally {
    await recipient.close()
  }
})
test("admin-directory-boundaries keep administrators out of faculty edits and forbid direct role writes", async ({
  page,
  login,
}) => {
  await login("admin", "/dashboard/institution-admin")
  const other = await person("register-other-admin")
  const previous = await record("users", other)
  const response = await page.request.put("/api/faculty/" + other, {
    data: { name: "Not in faculty", role: "FACULTY", revision: 1 },
  })
  expect.soft(response.status()).toBe(404)
  expect(await record("users", other)).toEqual(previous)
  const instructor = await person("unassigned")
  const teacher = await record("users", instructor)
  for (const alias of ["org-admin", "admin"]) {
    const client = await asUser(alias)
    const direct = await client.from("users").update({ role: teacher.role }).eq("id", instructor).select("id")
    expect.soft(direct.data ?? []).toEqual([])
    expect((await record("users", instructor)).role).toBe(teacher.role)
  }
})

test("admin-module-navigation link to authorized campus events and placements and keep feature responses private", async ({
  page,
  login,
  browser,
}) => {
  await login("super-admin", globalHome)
  const owner = await enter(browser, "org-admin", home)
  try {
    for (const [current, start] of [
      [page, globalHome],
      [owner, home],
    ]) {
      const response = await current.request.get("/api/org-features")
      expect.soft(response.headers()["cache-control"] ?? "").toContain("no-store")
      expect((await response.json()).features).toContain("placements")
      for (const name of ["Events", "Placements"]) {
        const entry = current.getByRole("navigation").getByRole("link", { name, exact: true })
        await expect(entry).toHaveAttribute("href", start + "/" + name.toLowerCase())
        await entry.click()
        await expect(current).toHaveURL(start + "/" + name.toLowerCase())
        if (name === "Events") {
          await expect(current.getByRole("heading", { name: "India synthetic open day" })).toBeVisible()
        } else {
          await current.getByRole("button", { name: /^(Placement )?Drives$/i }).click()
          await expect(current.getByText(/India synthetic internship/)).toBeVisible()
        }
      }
    }
  } finally {
    await owner.close()
  }
})

test("public-invitation-boundary guide visitors to a trusted invitation without accepting a self-selected role", async ({
  page,
  request,
}) => {
  await page.goto("/auth/login")
  const link = page.getByRole("link", { name: "Request access", exact: true })
  await link.press("Enter")
  await expect(page).toHaveURL("/auth/signup")
  await expect(page.getByRole("combobox")).toHaveCount(0)
  await expect(page.locator('input[type="password"]')).toHaveCount(0)
  await expect(page.getByRole("heading", { name: "Request an invitation" })).toBeVisible()
  await expect(page.getByText(/institution administrator/i).first()).toBeVisible()
  const email = mail("visitor")
  expect((await request.post(route, { data: member(campus, email, "Unverified") })).status()).toBe(401)
  expect(await users(email)).toEqual([])
  expect(await messages(email)).toHaveLength(0)
  await page.getByRole("link", { name: "Return to sign in" }).click()
  await expect(page).toHaveURL("/auth/login")
})

test("admin-directory-filters verify search, organization scope, clock and record counts, empty states and a rejected refresh", async ({
  page,
  login,
}) => {
  await login("super-admin", campusPage)
  const owner = page.getByLabel("Filter by organization")
  const kind = page.getByLabel("Filter by type")
  await owner.selectOption(org)
  const india = page.getByRole("row").filter({ hasText: "India example campus" })
  await expect(india).toBeVisible()
  await expect(page.getByRole("row").filter({ hasText: "Sydney example campus" })).toHaveCount(0)
  const counted = await fixtures()
    .from("users")
    .select("id", { count: "exact", head: true })
    .eq("institution_id", campus)
    .eq("organization_id", org)
  expect(counted.error).toBeNull()
  await expect(india.getByRole("cell").nth(2)).toHaveText(String(counted.count))
  await india.getByText("Institution details", { exact: true }).click()
  await expect(india).toContainText("Asia/Kolkata")
  await expect(india.getByRole("link", { name: "Application portal" })).toHaveAttribute(
    "href",
    "/apply/" + campus,
  )
  await kind.selectOption("school")
  await expect(page.getByText("No matching records")).toBeVisible()
  await button(page, "Clear filters").click()
  await expect(page.getByRole("row").filter({ hasText: "Sydney example campus" })).toBeVisible()
  const url = "**" + route
  await page.route(url, (intercept) => intercept.fulfill({ status: 503, json: {} }), { times: 1 })
  await button(page, "Refresh directory").click()
  await expect(page.getByRole("alert").filter({ hasText: "could not be refreshed" })).toBeVisible()
  await expect(button(india, "Edit institution")).toBeDisabled()
  await button(page, "Refresh directory").click()
  await expect(button(india, "Edit institution")).toBeEnabled()
  await page.goto(admins)
  await page.getByLabel("Filter by organization").selectOption(org)
  await expect(page.getByRole("row").filter({ hasText: "[Synthetic] org-admin" })).toBeVisible()
  await page.getByLabel("Filter by access").selectOption("revoked")
  await expect(page.getByRole("row").filter({ hasText: "[Synthetic] org-admin" })).toHaveCount(0)
  await button(page, "Clear filters").click()
  await expect(page.getByRole("row").filter({ hasText: "[Synthetic] org-admin" })).toBeVisible()
})

test("admin-directory-stale preserve a newer update and recover from a stale form with keyboard focus intact", async ({
  page,
  login,
  browser,
}) => {
  await login("org-admin", home)
  const name = "Directory conflict studio"
  const change = newCampus(org, name, "conflict-studio.invalid")
  const site = await result(await send(page, change), 201)
  await page.reload()
  const launch = button(office(page, name), "Edit institution")
  await launch.press("Enter")
  const form = panel(page, "Edit institution")
  const field = form.getByLabel("Institution name")
  await expect(field).toBeFocused()
  await field.press("Escape")
  await expect(launch).toBeFocused()
  await launch.press("Enter")
  await field.fill(name + " unapplied")
  const peer = await enter(browser, "org-admin", home)
  try {
    await result(await send(peer, { ...change, name: name + " updated", id: site.id, version: 1 }))
    await button(form, "Save changes").click()
    await expect(form.getByRole("alert")).toContainText("changed")
    await expect(field).toHaveValue(name + " unapplied")
    expect((await record("institutions", site.id)).name).toBe(name + " updated")
    await button(form, "Cancel").press("Enter")
    await button(page, "Refresh directory").click()
    await expect(office(page, name + " updated")).toBeVisible()
    await expect(office(page, name + " unapplied")).toHaveCount(0)
    expect((await record("institutions", site.id)).revision).toBe(2)
  } finally {
    await peer.close()
  }
})
test("admin-profile-revision preserve an administrator's own edited name and reject an outdated revocation", async ({
  page,
  login,
  browser,
}) => {
  await login("org-admin", home)
  const email = mail("profile")
  const saved = await result(await send(page, member(campus, email, "Registry member")), 201)
  const reader = await browser.newPage()
  try {
    await setup(reader, email, "/dashboard/institution-admin")
    const profile = await reader.request.get("/api/account/profile")
    expect(profile.status()).toBe(200)
    const own = await profile.json()
    expect(own.name).toBe("Registry member")
    const next = "Registry member revised"
    const response = await reader.request.put("/api/account/profile", {
      data: { name: next, phone: own.phone, bio: own.bio, pronouns: own.pronouns, links: own.links,
        request: randomUUID(), revision: own.revision },
    })
    expect(response.status()).toBe(200)
    await page.reload()
    const row = office(page, "[Synthetic v1] India example campus")
      .getByRole("listitem")
      .filter({ hasText: email })
    await expect(row).toContainText(next)
    expect(await record("users", saved.id)).toMatchObject({
      name: next,
      role: "INSTITUTION_ADMIN",
      organization_id: org,
      institution_id: campus,
      is_active: true,
    })
    const revoke = { action: "revoke", id: saved.id, version: 1, reason: "Complete the test" }
    await invalid(page, revoke, 409)
    const officer = (await board(page)).administrators.find((member) => member.id === saved.id)
    expect(officer).toMatchObject({ revision: 2, name: next, is_active: true })
    await result(await send(page, { ...revoke, version: officer.revision }))
    expect((await reader.request.get("/api/account/profile")).status()).toBe(403)
    expect(await record("users", saved.id)).toMatchObject({ name: next, is_active: false })
  } finally {
    await reader.close()
  }
})


test("institution-staff-suspension suspend and restore an assigned faculty profile through the directory", async ({ page, login, browser }) => {
  const db = fixtures()
  const email = "faculty@skillarc-fixtures.invalid"
  const profile = () => rows(db.from("users").select("id,is_active,membership_revision").eq("email", email).single())
  const original = await profile()
  const assigned = () => rows(db.from("faculty_subjects").select("id").eq("faculty_id", original.id).order("id"))
  const retained = await assigned()
  const originalName = (await record("users", original.id)).name
  let restoreName = false
  expect(retained.length).toBeGreaterThan(0)
  const teacher = await browser.newPage()
  const recordPath = "/api/faculty/" + original.id
  try {
    await signIn(teacher, "faculty")
    expect((await teacher.request.get("/api/account/profile")).status()).toBe(200)
    await login("admin", "/dashboard/institution-admin/faculty")
    await page.getByPlaceholder("Search by name or email…").fill(email)
    const suspend = page.locator('[title="Suspend"]:visible')
    await expect(suspend).toHaveCount(1)
    await suspend.click()
    await page.getByRole("dialog").getByRole("button", { name: "Suspend", exact: true }).click()
    await expect.poll(profile).toMatchObject({ is_active: false, membership_revision: original.membership_revision + 1 })
    expect((await teacher.request.get("/api/account/profile")).status()).toBe(403)
    expect(await assigned()).toEqual(retained)
    await page.reload()
    await page.getByPlaceholder("Search by name or email…").fill(email)
    const restore = page.locator('[title="Restore access"]:visible')
    await expect(restore).toHaveCount(1)
    expect((await page.request.patch(recordPath, { data: { revision: original.membership_revision } })).status()).toBe(409)
    await restore.click()
    await page.getByRole("dialog").getByRole("button", { name: "Restore", exact: true }).click()
    await expect.poll(profile).toMatchObject({ is_active: true, membership_revision: original.membership_revision + 2 })
    expect((await teacher.request.get("/api/account/profile")).status()).toBe(200)
    expect(await assigned()).toEqual(retained)
    const actions = await rows(db.from("audit_logs").select("action").eq("entity_id", original.id)
      .in("action", ["staff_suspended", "staff_restored"]).order("created_at"))
    expect(actions).toEqual([{ action: "staff_suspended" }, { action: "staff_restored" }])
    await page.reload()
    await page.getByPlaceholder("Search by name or email…").fill(email)
    await page.locator('[title="Edit"]:visible').click()
    const editor = page.getByRole("dialog")
    await editor.getByLabel("Full Name").fill("Unsaved local edit")
    const current = await profile()
    const competing = await page.request.put(recordPath, { data: { revision: current.membership_revision, name: "Concurrent staff edit" } })
    expect(competing.status()).toBe(200)
    restoreName = true
    await editor.getByRole("button", { name: "Save Changes" }).click()
    await expect(editor.getByRole("alert")).toContainText("changed while you were editing")
    await expect(editor.getByLabel("Full Name")).toHaveValue("Unsaved local edit")
    await expect(editor.getByRole("button", { name: "Reload profile" })).toBeVisible()
    expect((await record("users", original.id)).name).toBe("Concurrent staff edit")

  } finally {
    const stored = await profile()
    if (restoreName) {
      expect((await page.request.put(recordPath, { data: { revision: stored.membership_revision, name: originalName } })).status()).toBe(200)
    }
    if (!stored.is_active) {
      expect((await page.request.patch(recordPath, { data: { revision: stored.membership_revision } })).status()).toBe(200)
    }
    await teacher.close()
  }
})
