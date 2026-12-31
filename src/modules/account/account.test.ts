import assert from "node:assert/strict"
import test from "node:test"
import { profileFields, preferenceFields, pictureChoice, pictureQuery, savedProfile } from "./account"
import { fileFormat } from "@/lib/raster-format"
import { cropFrame, initialCrop } from "./crop-frame"
import { isPortrait } from "./picture-address"
import { presetDrawing, presets } from "./presets"

const request = "d9910000-0000-4000-8000-000000000001"
const change = { revision: 0, request }
const basic = { ...change, bio: "", name: " Test ", phone: "", links: [], pronouns: "" }

test("personal submissions accept only editable fields and complete links", () => {
  assert.deepEqual(profileFields.parse(basic), { ...basic, name: "Test", phone: null })
  for (const prop of ["id", "role", "email", "user_id", "is_active", "profile_image_url", "organization_id"]) {
    assert.ok(!profileFields.safeParse({ ...basic, [prop]: request }).success)
  }
  for (const url of [
    "javascript:void(0)",
    "data:text,ok",
    "http://example.invalid",
    "https://who:secret@example.invalid",
    "https://host.invalid\\text",
    "https://host.invalid/path with blanks",
    "https://\nname",
  ]) {
    assert.ok(!profileFields.safeParse({ ...basic, links: [{ label: "Example", url }] }).success)
  }
  assert.ok(
    profileFields.safeParse({
      ...basic,
      links: [{ label: "Examples", url: "https://host.invalid/course?q=year%201#notes" }],
      phone: "+91 00000 00000",
      bio: "a".repeat(500),
    }).success,
  )
  const valid = { ...change, display_name: "Display", sortable_name: "", language: "en-US", timezone: "UTC" }
  assert.ok(preferenceFields.safeParse(valid).success)
  for (const invalid of [
    { language: "other" },
    { timezone: "XYZ" },
    { revision: 1.2 },
    { request: "" },
    { full_name: "Changed" },
  ]) {
    assert.ok(!preferenceFields.safeParse({ ...valid, ...invalid }).success)
  }
})

test("only trusted raster containers and fixed presets", () => {
  const file = { name: "photo.png", type: "image/png" }
  const bytes = Buffer.from("89504e470d0a1a0a", "hex")
  assert.equal(fileFormat(file, bytes), "png")
  assert.equal(fileFormat(file, Buffer.from("<svg>")), null)
  assert.equal(fileFormat({ ...file, name: "test.jpg" }, bytes), null)
  assert.equal(fileFormat({ ...file, type: "image/gif" }, bytes), null)
  assert.equal(presets.length, 12)
  for (const preset of presets) {
    assert.ok(pictureChoice.safeParse({ ...change, preset, acknowledge_public: true }).success)
    assert.ok(!pictureChoice.safeParse({ ...change, preset }).success)
    assert.doesNotMatch(presetDrawing(preset), /<script|href=|onload|<image/)
  }
  assert.throws(() => presetDrawing("p13"))
  assert.throws(() => presetDrawing("https://external.invalid/image"))
})

test("picture addresses and the read contract never match arbitrary hosts or account fields", () => {
  const path = "/api/account/avatar?image=" + request
  assert.ok(isPortrait(path))
  assert.ok(pictureQuery.safeParse({ image: request }).success)
  assert.ok(!pictureQuery.safeParse({ image: request, owner: request }).success)
  for (const value of [
    "https://untrusted.invalid" + path,
    "//example.invalid" + path,
    path + "&list=true",
    "/api/account/avatar?owner=" + request,
    null,
  ]) {
    assert.ok(!isPortrait(value))
  }
})

test("square framing clamps out-of-bounds movement and keeps rotated pictures covered", () => {
  const state = cropFrame(1024, 512, { ...initialCrop, x: 600, y: 500 })
  assert.equal(state.x, 256)
  assert.equal(state.y, 0)
  const turned = cropFrame(1024, 512, { ...state, turn: -1, x: -600, y: -500 })
  assert.equal(turned.turn, 3)
  assert.equal(turned.y, -256)
  assert.equal(Math.abs(turned.x), 0)
  assert.equal(cropFrame(600, 600, { ...initialCrop, zoom: 0 }).zoom, 1)
  assert.equal(cropFrame(500, 700, { ...initialCrop, zoom: 90 }).zoom, 4)
})

test("the latest picture and confirmed profile travel independently", () => {
  const original = {
    ...profileFields.parse(basic),
    id: request,
    email: "person@example.invalid",
    role: "FACULTY",
    picture_revision: 1,
    profile_image_url: "/api/account/avatar?image=" + request,
    previous_picture: false,
  }
  const updated = { ...original, bio: "New introduction", revision: 1 }
  const removed = { ...original, picture_revision: 2, profile_image_url: null }
  assert.deepEqual(savedProfile(removed, updated), { ...updated, picture_revision: 2, profile_image_url: null })
  assert.equal(savedProfile(original, removed), removed)
  assert.equal(savedProfile({ ...removed, id: "other" }, updated), updated)
})
