import { randomUUID } from "node:crypto"
import sharp from "sharp"
import { test, expect, signIn } from "./roles.mjs"
import { person } from "./course.mjs"
import { fixtures, asUser, rows } from "./local.mjs"
import { fixtureId as id } from "../scripts/fixtures/academic.mjs"

const home = "/dashboard/account"
const profile = home + "/profile",
  settings = home + "/settings"
const account = "/api/account/profile",
  prefs = "/api/account/settings",
  picture = "/api/account/avatar"
const button = (page, name) => page.getByRole("button", { name, exact: true })
const field = (page, name) => page.getByLabel(name, { exact: true })
const get = (page, path = account) => page.request.get(path)
async function successful(response) {
  expect(response.status()).toBe(200)
  expect(response.headers()["cache-control"]).toContain("no-store")
  const json = await response.json()
  expect(JSON.stringify(json)).not.toMatch(/access_token|refresh_token|raw_user_meta_data|service_role/)
  return json
}
async function current(page, path = account) {
  return successful(await get(page, path))
}
const edit = (page, path, data) => page.request.put(path, { data })
const details = ({ revision, name, phone, pronouns, bio, links }) => ({
  revision,
  name,
  phone,
  pronouns,
  bio,
  links,
})
const preferences = ({ revision, display_name, sortable_name, language, timezone }) => ({
  revision,
  display_name,
  sortable_name,
  language,
  timezone,
})
const write = (page, source, changes = {}, request = randomUUID()) =>
  edit(page, account, { ...details(source), ...changes, request })
const configure = (page, source, changes = {}, request = randomUUID()) =>
  edit(page, prefs, { ...preferences(source), ...changes, request })
const record = async (user) =>
  rows(
    fixtures()
      .from("users")
      .select("id,role,email,organization_id,institution_id,department_id,name,phone,profile_image_url,is_active")
      .eq("id", user)
      .single(),
  )
const graph = async (user) =>
  Promise.all([
    record(user),
    ...["user_account_settings", "user_profile_details"].map((table) =>
      rows(fixtures().from(table).select("*").eq("user_id", user)),
    ),
  ])
async function send(page, version, file, request = randomUUID()) {
  return page.request.post(picture, {
    multipart: { file, acknowledge_public: "true", revision: String(version), request },
  })
}
async function preset(page, version, preset = "p1", request = randomUUID()) {
  return page.request.post(picture, { data: { preset, acknowledge_public: true, revision: version, request } })
}
async function remove(page, version, request = randomUUID()) {
  return page.request.delete(picture, { data: { revision: version, request } })
}
async function portrait(color = "#df7537") {
  const buffer = await sharp({ create: { width: 115, height: 82, channels: 3, background: color } })
    .withMetadata({ exif: { IFD0: { Artist: "Synthetic original metadata" } } })
    .png()
    .toBuffer()
  return { name: "campus.png", mimeType: "image/png", buffer }
}

async function localOnly(page) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:|localhost:)/, (route) => route.abort("blockedbyclient"))
  return page
}
test.beforeEach(async ({ page }) => {
  await localOnly(page)
})

test("account-role-matrix restore personal data across every role without changing campus membership or the account identity", async ({
  browser,
  request,
}) => {
  for (const path of [account, prefs, picture]) expect((await request.get(path)).status()).toBe(401)
  const subject = await person("student")
  for (const alias of [
    "student",
    "guardian",
    "faculty",
    "program-head",
    "hod",
    "admin",
    "org-admin",
    "super-admin",
  ]) {
    const page = await localOnly(await browser.newPage())
    try {
      await signIn(page, alias)
      const user = await person(alias)
      const prior = await record(user)
      const original = await current(page)
      const saved = await current(page, prefs)
      expect(original).toMatchObject({ id: user, name: prior.name, role: prior.role, email: prior.email })
      expect(saved.full_name).toBe(prior.name)
      expect(typeof original.revision).toBe("number")
      expect(typeof saved.revision).toBe("number")
      const newName = "Member " + alias
      const bio = "Learning together with " + alias
      const profileChange = {
        name: newName,
        phone: "+91 00000 00000",
        bio,
        pronouns: "they/them",
        links: [{ label: "Portfolio", url: "https://portfolio.example.invalid/work" }],
      }
      const response = await successful(await write(page, original, profileChange))
      expect(response.revision).toBe(original.revision + 1)
      const approved = await current(page)
      expect(approved).toMatchObject({ ...profileChange, id: user, email: prior.email, role: prior.role })
      const state = await current(page, prefs)
      expect(state.full_name).toBe(newName)
      const choices = {
        display_name: "Display " + alias,
        sortable_name: "Member, " + alias,
        language: "en-GB",
        timezone: "Australia/Sydney",
      }
      await successful(await configure(page, state, choices))
      const updated = await current(page, prefs)
      expect(updated).toMatchObject({
        ...choices,
        full_name: newName,
        email: prior.email,
        revision: state.revision + 1,
      })
      expect(await record(user)).toEqual({ ...prior, name: newName, phone: profileChange.phone })
      const direct = await asUser(alias)
      const foreign = user === subject ? await person("student-au") : subject
      for (const table of ["user_profile_details", "user_account_settings"]) {
        expect(await rows(direct.from(table).select("user_id").eq("user_id", user))).toHaveLength(1)
        expect(await rows(direct.from(table).select("user_id").eq("user_id", foreign))).toEqual([])
      }
      const integrity = await graph(user)
      expect((await write(page, approved, { user_id: foreign, name: "Other" })).status()).toBe(400)
      expect((await configure(page, updated, { email: "contact@other.invalid" })).status()).toBe(400)
      expect(await graph(user)).toEqual(integrity)
      await successful(await write(page, { ...original, revision: approved.revision }))
      await successful(await configure(page, { ...saved, revision: updated.revision }))
      expect(await record(user)).toEqual(prior)
      expect((await current(page, prefs)).display_name).toBe(saved.display_name)
    } finally {
      await page.close()
    }
  }
})

test("account-protected-fields reject unowned identifiers, malformed profile links, oversized changes and invalid preferences atomically", async ({
  page,
  login,
}) => {
  await login("empty", profile)
  const user = await person("empty")
  const peer = await person("student")
  const before = await current(page)
  const preferencesBefore = await current(page, prefs)
  const previous = await graph(user),
    other = await graph(peer)
  const attack = { label: "Test", url: "ftp://example.invalid/text" }
  const link = { label: "Guide", url: "https://example.invalid/syllabus" }
  for (const invalid of [
    { user_id: peer },
    { id: peer },
    { role: "SUPER_ADMIN" },
    { email: "invalid@elsewhere.invalid" },
    { institution_id: id(200) },
    { is_active: false },
    { profile_image_url: "https://example.invalid/manual" },
    { name: "   " },
    { name: "a".repeat(121) },
    { phone: "not a number" },
    { bio: "t".repeat(501) },
    { pronouns: "m".repeat(51) },
    { links: [attack] },
    { links: [{ ...link, url: "https://sample:private@documents.invalid/" }] },
    { links: [{ ...link, label: " " }] },
    { links: Array.from({ length: 11 }, () => link) },
    { revision: -1 },
  ]) {
    const denied = await write(page, before, { name: "Must not persist", ...invalid })
    expect(denied.status()).toBe(400)
    expect(await denied.text()).not.toContain("Must not persist")
  }
  for (const invalid of [
    { full_name: "Replacement" },
    { display_name: " " },
    { display_name: "a".repeat(121) },
    { user_id: peer },
    { email: "bad@example.invalid" },
    { language: "xx-XX" },
    { timezone: "no/city" },
    { role: "FACULTY" },
    { sortable_name: "z".repeat(121) },
  ])
    expect((await configure(page, preferencesBefore, invalid)).status()).toBe(400)
  for (const path of [account, prefs]) {
    expect(
      (await page.request.put(path, { data: "{", headers: { "Content-Type": "application/json" } })).status(),
    ).toBe(400)
    expect(
      (await page.request.put(path, { data: "text", headers: { "Content-Type": "text/plain" } })).status(),
    ).toBe(415)
    expect((await page.request.put(path, { data: { bio: "T".repeat(40000) } })).status()).toBe(413)
    expect(
      (await page.request.put(path, { data: {}, headers: { "sec-fetch-site": "cross-site" } })).status(),
    ).toBe(403)
  }
  expect(await graph(user)).toEqual(previous)
  expect(await graph(peer)).toEqual(other)
  expect(await current(page)).toEqual(before)
  expect(await current(page, prefs)).toEqual(preferencesBefore)
})

test("account-save-race retry a lost response without duplicating updates and refuse concurrent profile and preference changes", async ({
  login,
  page,
  browser,
}) => {
  await login("unassigned", profile)
  const other = await localOnly(await browser.newPage())
  try {
    await signIn(other, "unassigned", settings)
    for (const [path, fn, key] of [
      [account, write, "bio"],
      [prefs, configure, "display_name"],
    ]) {
      const before = await current(page, path)
      const rid = randomUUID()
      const pair = await Promise.all([
        fn(page, before, { [key]: "Revision one" }, rid),
        fn(other, before, { [key]: "Revision one" }, rid),
      ])
      const saved = await successful(pair[0])
      expect(await successful(pair[1])).toEqual(saved)
      expect((await fn(page, before, { [key]: "Other attempt" }, rid)).status()).toBe(409)
      expect((await fn(page, before, { [key]: "Stale attempt" })).status()).toBe(409)
      const one = await current(other, path)
      expect(one.revision).toBe(before.revision + 1)
      expect(one[key]).toBe("Revision one")
      const attempts = await Promise.all([
        fn(page, one, { [key]: "First writer" }),
        fn(other, one, { [key]: "Second writer" }),
      ])
      expect(attempts.map((v) => v.status()).sort()).toEqual([200, 409])
      const winner = await current(page, path)
      expect(winner.revision).toBe(one.revision + 1)
      expect(winner[key]).toBe(attempts[0].ok() ? "First writer" : "Second writer")
      await successful(await fn(page, { ...before, revision: winner.revision }))
      expect((await current(other, path))[key]).toBe(before[key])
    }
  } finally {
    await other.close()
  }
})
test("account-profile-editor keep inputs after failed changes, validate links and refresh only after resolving a conflict", async ({
  page,
  login,
  browser,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.route(
    "**" + account,
    (r) => r.fulfill({ status: 503, json: { error: "Profile is unavailable." } }),
    { times: 1 },
  )
  await login("empty", profile)
  await expect(page.getByRole("alert").filter({ hasText: "Profile is unavailable." })).toBeVisible()
  await expect(button(page, "Save Changes")).toHaveCount(0)
  await button(page, "Try again").press("Enter")
  const name = field(page, "Full name"),
    bio = field(page, "About me")
  const initial = await current(page)
  await expect(field(page, "Email address")).toBeDisabled()
  await expect(name).toHaveValue(initial.name)
  const mobile = await localOnly(await browser.newPage())
  try {
    await signIn(mobile, "empty", profile)
    const draft = field(mobile, "About me")
    await draft.fill("Changes from another browser")
    await field(page, "Pronouns").fill("they/them")
    await field(page, "Phone").fill("+91 0000 0000")
    await bio.fill("A short personal introduction.")
    await button(page, "Add link").press("Enter")
    const url = field(page, "Link 1 address")
    await field(page, "Link 1 label").fill("My work")
    await url.fill("http://sample.invalid")
    await expect(field(page, "Link 1 label")).toHaveValue("My work")
    await expect(url).toHaveValue("http://sample.invalid")
    const save = button(page, "Save Changes")
    await save.click()
    await expect(page.getByRole("alert").filter({ hasText: "HTTPS" })).toBeVisible()
    await expect(url).toBeFocused()
    expect(await current(page)).toEqual(initial)
    await url.fill("https://portfolio.example.invalid")
    await page.route("**" + account, (r) => r.fulfill({ status: 503, json: { error: "Try later." } }), {
      times: 1,
    })
    await save.click()
    await expect(page.getByRole("alert").filter({ hasText: "Try later." })).toBeVisible()
    await expect(bio).toHaveValue("A short personal introduction.")
    expect(await current(page)).toEqual(initial)
    await save.press("Enter")
    await expect(page.getByRole("status").filter({ hasText: "Profile saved." })).toBeVisible()
    const latest = await current(mobile)
    expect(latest).toMatchObject({
      pronouns: "they/them",
      phone: "+91 0000 0000",
      bio: "A short personal introduction.",
      links: [{ label: "My work", url: "https://portfolio.example.invalid" }],
    })
    await button(mobile, "Save Changes").click()
    await expect(mobile.getByRole("alert").filter({ hasText: /changed/i })).toBeVisible()
    await expect(draft).toHaveValue("Changes from another browser")
    expect(await current(page)).toEqual(latest)
    await button(mobile, "Load saved version").click()
    await expect(draft).toHaveValue(latest.bio)
    await page.reload()
    await expect(url).toHaveValue("https://portfolio.example.invalid")
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    await button(page, "Remove link 1").click()
    await expect(url).toHaveCount(0)
    await expect(button(page, "Add link")).toBeFocused()
    await button(page, "Add link").press("Enter")
    await expect(field(page, "Link 1 label")).toBeFocused()
    await button(page, "Remove link 1").press("Enter")
    await expect(button(page, "Add link")).toBeFocused()
    await save.click()
    await expect(page.getByRole("status").filter({ hasText: "Profile saved." })).toBeVisible()
    const removed = await current(mobile)
    expect(removed.links).toEqual([])
    await successful(await write(page, { ...initial, revision: removed.revision }))
  } finally {
    await mobile.close()
  }
})
test("account-settings-recovery show the personal preferences after a failed read and retry an uncertain save without a second write", async ({
  page,
  login,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route("**" + prefs, (r) => r.abort("failed"), { times: 1 })
  await login("unassigned", settings)
  await expect(page.getByRole("alert").filter({ hasText: "Could not load" })).toBeVisible()
  await button(page, "Try again").press("Enter")
  await expect(field(page, "Full name")).toBeDisabled()
  const before = await current(page, prefs)
  const display = field(page, "Display name")
  await expect(display).toHaveValue(before.display_name)
  await display.fill("Saved after interruption")
  await field(page, "Sortable name").fill("Example, Faculty")
  await field(page, "Language").selectOption("hi-IN")
  await field(page, "Time zone").selectOption("Asia/Kolkata")
  const save = button(page, "Save changes")
  await page.route(
    "**" + prefs,
    async (route) => {
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      await route.abort("failed")
    },
    { times: 1 },
  )
  await save.click()
  await expect(page.getByRole("alert").filter({ hasText: "Could not confirm" })).toBeVisible()
  await expect(display).toHaveValue("Saved after interruption")
  const first = await current(page, prefs)
  expect(first).toMatchObject({
    display_name: "Saved after interruption",
    sortable_name: "Example, Faculty",
    timezone: "Asia/Kolkata",
    language: "hi-IN",
    revision: before.revision + 1,
  })
  await save.press("Enter")
  await expect(page.getByRole("status").filter({ hasText: "Settings saved." })).toBeVisible()
  expect(await current(page, prefs)).toEqual(first)
  await page.reload()
  await expect(field(page, "Time zone")).toHaveValue("Asia/Kolkata")
  await expect(field(page, "Language")).toHaveValue("hi-IN")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await successful(await configure(page, { ...before, revision: first.revision }))
})
test("account-picture-visibility publish only the acknowledged current rendition, protect the original and forbid other people from changing it", async ({
  page,
  browser,
  login,
  request,
}) => {
  await login("student", profile)
  const base = await current(page)
  const actor = await person("student")
  const file = await portrait()
  const rid = randomUUID()
  const denied = await page.request.post(picture, {
    multipart: { file, request: randomUUID(), revision: String(base.picture_revision) },
  })
  expect(denied.status()).toBe(400)
  expect(
    (
      await page.request.post(picture, {
        data: { preset: "p1", revision: base.picture_revision, request: randomUUID() },
      })
    ).status(),
  ).toBe(400)
  expect(await current(page)).toEqual(base)
  const response = await successful(await send(page, base.picture_revision, file, rid))
  expect(response.picture_revision).toBe(base.picture_revision + 1)
  const image = response.profile_image_url
  expect(image).toMatch(/^\/api\/account\/avatar\?/)
  const retry = await successful(await send(page, base.picture_revision, file, rid))
  expect(retry).toEqual(response)
  expect((await preset(page, base.picture_revision, "p3", rid)).status()).toBe(409)
  expect((await get(page, image)).headers()["cache-control"]).toContain("no-store")
  expect(image).not.toContain(actor)
  expect(image).toMatch(/^\/api\/account\/avatar\?image=[a-f0-9-]{36}$/)
  expect((await request.get(image)).status()).toBe(200)
  expect((await request.get("http://127.0.0.1:38523" + image)).status()).toBe(503)
  for (const path of [
    image + "&image=" + randomUUID(),
    picture + "?image=" + actor,
    picture + "?image=" + randomUUID(),
    image + "&owner=" + actor,
  ])
    expect((await request.get(path)).status()).toBe(404)
  for (const method of ["POST", "DELETE", "PATCH"])
    expect((await request.fetch(image, { method, data: {} })).status()).toBe(401)
  const content = await get(page, image)
  expect(content.status()).toBe(200)
  expect(content.headers()["content-type"]).toBe("image/webp")
  expect(content.headers()["x-content-type-options"]).toBe("nosniff")
  const bytes = await content.body()
  const meta = await sharp(bytes).metadata()
  expect(meta.format).toBe("webp")
  expect(meta.width).toBe(meta.height)
  expect(meta.width).toBeLessThanOrEqual(512)
  expect(meta.exif).toBeUndefined()
  expect(bytes.toString()).not.toContain("Synthetic original metadata")
  expect((await current(page)).profile_image_url).toBe(image)
  for (const alias of ["guardian", "admin", "student-au", "unlinked"]) {
    const viewer = await localOnly(await browser.newPage())
    try {
      await signIn(viewer, alias)
      const receipt = await get(viewer, image)
      expect(receipt.status()).toBe(200)
      expect((await receipt.body()).equals(bytes)).toBe(true)
      const before = await current(viewer)
      for (const method of ["DELETE", "POST"]) {
        const result = await viewer.request.fetch(picture, {
          method,
          data: {
            revision: before.picture_revision,
            request: randomUUID(),
            user_id: actor,
            preset: "p3",
            acknowledge_public: true,
          },
        })
        expect(result.status()).toBe(400)
      }
      expect(await current(viewer)).toEqual(before)
      expect((await current(page)).profile_image_url).toBe(image)
    } finally {
      await viewer.close()
    }
  }
  const client = await asUser("student")
  const address = new URL(image, "http://127.0.0.1:38521").searchParams.get("image")
  const direct = await client.rpc("read_account_picture", { p_image: address })
  expect(direct.error?.code).toBe("42501")
  const raw = await client
    .from("users")
    .update({ profile_image_url: "https://profile.example.invalid" })
    .eq("id", actor)
  expect(raw.error?.code).toBe("42501")
  expect((await record(actor)).profile_image_url).toBe(image)
  expect((await remove(page, base.picture_revision)).status()).toBe(409)
  expect((await current(page)).profile_image_url).toBe(image)
  const placed = await successful(await preset(page, response.picture_revision, "p2"))
  expect(placed.profile_image_url).not.toBe(image)
  expect((await get(page, image)).status()).toBe(404)
  expect((await request.get(image)).status()).toBe(404)
  expect((await get(page, placed.profile_image_url)).status()).toBe(200)
  const removed = await successful(await remove(page, placed.picture_revision))
  expect(removed).toMatchObject({ picture_revision: placed.picture_revision + 1, profile_image_url: null })
  expect((await get(page, placed.profile_image_url)).status()).toBe(404)
  expect((await request.get(placed.profile_image_url)).status()).toBe(404)
  expect((await record(actor)).profile_image_url).toBeNull()
  await page.reload()
  await expect(page.getByText("No picture selected.", { exact: true })).toBeVisible()
})

test("account-picture-validation reject mismatched bytes, oversized images, remote sources and competing updates without replacing a valid picture", async ({
  login,
  page,
  browser,
}) => {
  await login("unassigned", profile)
  const base = await current(page)
  const saved = await successful(await preset(page, base.picture_revision, "p8"))
  const revision = saved.picture_revision
  const file = await portrait()
  for (const [bad, code] of [
    [{ ...file, buffer: Buffer.alloc(0) }, 400],
    [{ ...file, name: "example.jpg" }, 415],
    [{ ...file, mimeType: "image/jpeg" }, 415],
    [{ ...file, buffer: file.buffer.subarray(0, 15) }, 415],
    [{ ...file, buffer: Buffer.alloc(5 * 1024 * 1024 + 1) }, 413],
    [{ ...file, buffer: Buffer.from("not a raster image") }, 415],
    [{ name: "photo.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") }, 415],
  ])
    expect((await send(page, revision, bad)).status()).toBe(code)
  for (const invalid of [
    { preset: "p42" },
    { avatar_url: "https://avatar.example.invalid/image.jpg" },
    { preset: "p1", user_id: await person("faculty") },
  ])
    expect(
      (
        await page.request.post(picture, {
          data: { revision, request: randomUUID(), acknowledge_public: true, ...invalid },
        })
      ).status(),
    ).toBe(400)
  expect((await current(page)).profile_image_url).toBe(saved.profile_image_url)
  expect((await get(page, saved.profile_image_url)).status()).toBe(200)
  const second = await localOnly(await browser.newPage())
  try {
    await signIn(second, "unassigned", profile)
    const result = await Promise.all([send(second, revision, file), preset(page, revision, "p7")])
    expect(result.map((r) => r.status()).sort()).toEqual([200, 409])
    const actual = await successful(result.find((r) => r.ok()))
    expect((await current(second)).profile_image_url).toBe(actual.profile_image_url)
    expect((await get(page, saved.profile_image_url)).status()).toBe(404)
    await successful(await remove(page, actual.picture_revision))
  } finally {
    await second.close()
  }
})
test("account-picture-editor crop and confirm a local image, cancel a replacement and verify immediate removal in another session", async ({
  page,
  login,
  browser,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const outside = []
  await page.route("https://**", async (route) => {
    outside.push(new URL(route.request().url()).hostname)
    await route.abort()
  })
  await login("empty", profile)
  const file = field(page, "Upload a picture")
  const preview = page.getByRole("img", { name: "Current profile picture" })
  const prior = await current(page)
  const consent = page.getByRole("checkbox", {
    name: "I understand that anyone with the link can see this picture.",
  })
  await expect(file).toBeDisabled()
  await expect(button(page, "Choose Avatar Preset")).toBeDisabled()
  await consent.check()
  await file.setInputFiles({ name: "invalid.png", mimeType: "image/png", buffer: Buffer.from("Invalid") })
  await expect(page.getByRole("alert").filter({ hasText: /valid image/i })).toBeVisible()
  const image = await portrait()
  await file.setInputFiles(image)
  const crop = page.getByRole("dialog", { name: "Crop profile picture" })
  await expect(crop).toBeVisible()
  const scale = page.getByRole("slider", { name: "Zoom" })
  const before = await scale.inputValue()
  await scale.press("ArrowRight")
  await expect(scale).not.toHaveValue(before)
  await button(crop, "Rotate clockwise").click()
  await button(crop, "Move left").click()
  await button(crop, "Reset").click()
  await expect(scale).toHaveValue(before)
  await crop.press("Escape")
  await expect(crop).toHaveCount(0)
  expect((await current(page)).picture_revision).toBe(prior.picture_revision)
  await file.setInputFiles(image)
  await expect(crop).toBeVisible()
  await button(crop, "Apply & Save Photo").click()
  await expect(page.getByRole("status").filter({ hasText: "Profile picture updated." })).toBeVisible()
  const upload = await current(page)
  await expect(preview).toHaveAttribute("src", upload.profile_image_url)
  await expect.poll(() => preview.evaluate((el) => el.complete && el.naturalWidth > 0)).toBe(true)
  const peer = await localOnly(await browser.newPage())
  try {
    await signIn(peer, "empty", profile)
    const copy = peer.getByRole("img", { name: "Current profile picture" })
    await expect(copy).toHaveAttribute("src", upload.profile_image_url)
    await expect(consent).not.toBeChecked()
    await consent.check()
    await button(page, "Choose Avatar Preset").click()
    await expect(page.getByRole("button", { name: /^Use picture / })).toHaveCount(12)
    await page.route(
      "**" + picture,
      (route) => route.fulfill({ status: 503, json: { error: "Upload unavailable." } }),
      { times: 1 },
    )
    const choice = page.getByRole("button", { name: /^Use picture / }).first()
    await choice.click()
    await expect(page.getByRole("alert").filter({ hasText: "Upload unavailable." })).toBeVisible()
    await expect(preview).toHaveAttribute("src", upload.profile_image_url)
    expect(await current(page)).toEqual(upload)
    await choice.click()
    await expect(preview).not.toHaveAttribute("src", upload.profile_image_url)
    const selected = await current(page)
    await expect(preview).toHaveAttribute("src", selected.profile_image_url)
    expect((await get(peer, upload.profile_image_url)).status()).toBe(404)
    await button(peer, "Remove picture").click()
    await button(peer, "Confirm removal").click()
    await expect(peer.getByRole("alert").filter({ hasText: /changed/i })).toBeVisible()
    expect(await current(peer)).toEqual(selected)
    await peer.reload()
    await expect(copy).toHaveAttribute("src", selected.profile_image_url)
    await button(page, "Remove picture").click()
    await button(page, "Keep picture").click()
    expect(await current(page)).toEqual(selected)
    await button(page, "Remove picture").click()
    await button(page, "Confirm removal").click()
    await expect(page.getByText("No picture selected.", { exact: true })).toBeVisible()
    await peer.reload()
    await expect(peer.getByText("No picture selected.", { exact: true })).toBeVisible()
    expect((await get(peer, selected.profile_image_url)).status()).toBe(404)
    expect(outside).toEqual([])
  } finally {
    await peer.close()
  }
})
test("account-rejected-writes never acknowledge a protected field, invalid preference or remote picture and preserve the previous record", async ({
  login,
  page,
}) => {
  await login("student-unconfigured", profile)
  const user = await person("student-unconfigured")
  const previous = await graph(user)
  const initial = await (await get(page)).json()
  const options = await (await get(page, prefs)).json()
  const responses = [
    await write(page, initial, { name: "Unconfirmed", role: "FACULTY" }),
    await configure(page, options, { timezone: "invalid/zone" }),
    await page.request.post(picture, {
      data: {
        avatar_url: "https://portrait.invalid/example.png",
        revision: initial.picture_revision,
        request: randomUUID(),
      },
    }),
  ]
  expect.soft(responses.map((response) => response.status())).toEqual([400, 400, 400])
  const after = await graph(user)
  expect(after).toEqual(previous)
})

test("account-interleaved-edits keep the latest picture when an earlier profile response arrives after it", async ({
  page,
  login,
}) => {
  await login("unassigned", profile)
  const original = await current(page)
  expect(original.profile_image_url).toBeNull()
  await expect(field(page, "About me")).toHaveValue(original.bio)
  const holdingPicture = Promise.withResolvers()
  const holdingProfile = Promise.withResolvers()
  const writeImage = Promise.withResolvers()
  const finishProfile = Promise.withResolvers()
  await page.route(
    "**" + picture,
    async (route) => {
      holdingPicture.resolve()
      await writeImage.promise
      await route.continue()
    },
    { times: 1 },
  )
  await page.route(
    "**" + account,
    async (route) => {
      if (route.request().method() !== "PUT") return route.continue()
      const response = await route.fetch()
      holdingProfile.resolve(response.status())
      await finishProfile.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  const portrait = page.getByRole("img", { name: "Current profile picture" })
  const input = field(page, "About me")
  const saved = button(page, "Save Changes")
  try {
    await input.fill("An introduction and a new photo")
    await page.getByRole("checkbox", { name: /anyone with the link/ }).check()
    await button(page, "Choose Avatar Preset").click()
    await button(page, "Use picture 1").click()
    await holdingPicture.promise
    await saved.click()
    expect(await holdingProfile.promise).toBe(200)
    writeImage.resolve()
    await expect(portrait).toBeVisible()
    const latest = await current(page)
    expect(latest.bio).toBe("An introduction and a new photo")
    expect(latest.picture_revision).toBe(original.picture_revision + 1)
    await expect(portrait).toHaveAttribute("src", latest.profile_image_url)
    finishProfile.resolve()
    await expect(page.getByRole("status").filter({ hasText: "Profile saved." })).toBeVisible()
    await expect(saved).toBeEnabled()
    await expect(input).toHaveValue(latest.bio)
    await expect(portrait).toHaveAttribute("src", latest.profile_image_url, { timeout: 2500 })
    await page.reload()
    await expect(portrait).toHaveAttribute("src", latest.profile_image_url)
    await expect(input).toHaveValue(latest.bio)
  } finally {
    writeImage.resolve()
    finishProfile.resolve()
    const latest = await current(page)
    if (latest.profile_image_url) await successful(await remove(page, latest.picture_revision))
    if (latest.bio !== original.bio)
      await successful(await write(page, { ...original, revision: latest.revision }))
  }
})
