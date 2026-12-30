import { test, expect, signIn } from "./roles.mjs"
import { fixtures, rows } from "./local.mjs"
import { fixtureId as id } from "../scripts/fixtures/academic.mjs"

const service = "/api/ai/chat"
const student = "/dashboard/student/placements"
const action = (page, name) => page.getByRole("button", { name, exact: true })
const task = (client, task, prompt = "Synthetic interview practice") => client.post(service, { data: { task, prompt } })
const failNext = async request => {
  const response = await request.post("http://127.0.0.1:38524/simulation/fail-next", {
    headers: { authorization: "Bearer " + process.env.SKILLARC_SIMULATION_KEY }, data: { kind: "practice" },
  })
  expect(response.status()).toBe(202)
}

test("placements-practice-access check the task, active role and feature for each request", async ({ request, login, page, browser }) => {
  expect((await task(request, "interview_question")).status()).toBe(401)
  await login("student", student)
  const direct = page.request
  for (const data of [
    { prompt: "Evaluate my application" },
    { task: "interview_question", prompt: "" },
    { task: "interview_question", prompt: "a".repeat(16001) },
    { task: "interview_question", prompt: "Test", role: "SUPER_ADMIN" },
    { task: "unknown", prompt: "Test" },
  ]) expect((await direct.post(service, { data })).status()).toBe(400)
  for (const kind of ["communication_feedback", "placement_analytics", "team_suggestion"]) {
    expect((await task(direct, kind)).status()).toBe(403)
  }
  const parent = await browser.newPage()
  try {
    await signIn(parent, "guardian")
    expect((await task(parent.request, "interview_question")).status()).toBe(403)
  } finally { await parent.close() }
  const db = fixtures()
  const { features } = await rows(db.from("organizations").select("features").eq("id", id(1)).single())
  const set = features => rows(db.from("organizations").update({ features }).eq("id", id(1)))
  await set(features.filter(value => value !== "placements"))
  try {
    expect((await task(direct, "interview_question")).status()).toBe(403)
    expect((await task(direct, "interview_answer_evaluation")).status()).toBe(403)
  } finally { await set(features) }
  const result = await task(direct, "interview_answer_evaluation")
  expect(result.status()).toBe(200)
  expect(result.headers()["cache-control"]).toContain("no-store")
  const reply = await result.json()
  expect(reply).toMatchObject({ task: "interview_answer_evaluation", simulated: true, data: { score: 6.5 } })
  expect(reply.text).not.toMatch(/Strong Hire|LPA|8\/10|Synthetic interview practice/i)
})

test("placements-preparation keep hypothetical values separate from applications and recover from an interruption", async ({ page, login, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await login("student", student)
  const data = async () => (await page.request.get("/api/dashboard/placements")).json()
  const before = await data()
  await action(page, "Preparation plan").click()
  const fields = page.getByRole("spinbutton")
  await expect(fields).toHaveCount(4)
  for (const [i, value] of ["8", "1", "75", "4"].entries()) {
    await expect(fields.nth(i)).toHaveValue("")
    await fields.nth(i).fill(value)
  }
  await action(page, "Build plan").click()
  await expect(page.getByText("Practice score of 60 out of 90")).toBeVisible()
  await failNext(request)
  const ask = action(page, "Explain this example")
  await ask.click()
  await expect(page.getByText("Guidance unavailable. Try again.")).toBeVisible()
  await expect(page.getByText("Practice score of 60 out of 90")).toBeVisible()
  await ask.click()
  await expect(page.getByText(/Simulated practice guidance/)).toBeVisible()
  await expect(page.getByText(/hiring probability|debarment|mandatory|LPA/i)).toHaveCount(0)
  await fields.nth(0).fill("12")
  await expect(ask).toHaveCount(0)
  await action(page, "Build plan").click()
  await expect(fields.nth(0)).toBeFocused()
  await action(page, "Reset").click()
  await expect(fields.first()).toHaveValue("")
  expect(await data()).toEqual(before)
  await page.reload()
  await action(page, "Preparation plan").click()
  await expect(fields.first()).toHaveValue("")
})

test("placements-interview complete a simulated typed interview, keep the answer after failure and use the actual score", async ({ page, login, request }) => {
  await login("student", student)
  await action(page, "AI Mock Interview").click()
  await expect(page.getByRole("checkbox", { name: /Voice Readout/ })).not.toBeChecked()
  await page.getByLabel("Target role").selectOption("data_scientist")
  const launch = action(page, "Start practice interview")
  await failNext(request)
  await launch.click()
  await expect(page.getByRole("alert").filter({ hasText: "Question unavailable" })).toBeVisible()
  await expect(page.getByText(/Question 1 of 3/)).toHaveCount(0)
  await launch.click()
  for (let i = 1; i <= 3; i++) {
    await expect(page.getByText("Question " + i + " of 3", { exact: true })).toBeVisible()
    await expect(page.getByText(/Simulated exercise/)).toBeVisible()
    const answer = page.getByLabel("Your answer")
    const submit = action(page, "Review answer")
    await expect(submit).toBeDisabled()
    await answer.fill("Synthetic answer " + i)
    if (i === 1) {
      await action(page, "Show hint").click()
      await expect(page.getByText(/Explain the trade-off/)).toBeVisible()
      await action(page, "Add code or notes").click()
      await page.getByLabel("Code or notes").fill("Synthetic note")
      await failNext(request)
      await submit.click()
      await expect(page.getByRole("alert").filter({ hasText: "Feedback unavailable" })).toBeVisible()
      await expect(answer).toHaveValue("Synthetic answer 1")
      await expect(page.getByLabel("Code or notes")).toHaveValue("Synthetic note")
      await expect(page.getByText(/Score: 8/)).toHaveCount(0)
    }
    await submit.click()
    await expect(page.getByText("Practice score 6.5/10", { exact: true })).toBeVisible()
    if (i < 3) await action(page, "Next question").click()
  }
  const report = action(page, "Review session")
  await failNext(request)
  await report.click()
  await expect(page.getByRole("alert").filter({ hasText: "Summary unavailable" })).toBeVisible()
  await expect(page.getByText(/Strong Hire|Session completed/i)).toHaveCount(0)
  await report.click()
  await expect(page.getByText("Session completed", { exact: true })).toBeVisible()
  await expect(page.getByText(/65%/).first()).toBeVisible()
  await expect(page.getByText(/Simulated interview summary/)).toBeVisible()
  await action(page, "Review question 1").click()
  await expect(page.getByText(/Synthetic answer 1/)).toBeVisible()
  await action(page, "Start another session").click()
  await expect(page.getByText(/Recent practice/)).toBeVisible()
  await expect(page.getByText(/Strong Hire|Leaning Hire|Gemini Live/i)).toHaveCount(0)
  await page.reload()
  await action(page, "AI Mock Interview").click()
  await expect(launch).toBeVisible()
  await expect(page.getByText(/Synthetic answer 1/)).toHaveCount(0)
})

test("placements-staff-guidance use only aggregate figures and explicit practice text without inferred emotion", async ({ page, login }) => {
  await login("super-admin", "/dashboard/super-admin/placements")
  const requests = []
  page.on("request", req => {
    if (new URL(req.url()).pathname === service && req.method() === "POST") requests.push(req.postDataJSON())
  })
  await action(page, "Explain these counts").click()
  await expect(page.getByText(/Simulated summary of counts/)).toBeVisible()
  expect(requests[0].task).toBe("placement_analytics")
  expect(requests[0].prompt).not.toMatch(/Synthetic|student_id|[a-f0-9]{8}-|@|resume|résumé/i)
  await action(page, "Communication Coach").click()
  await page.getByLabel("Practice answer").fill("Um I planned and I tested.")
  await action(page, "Evaluate Communication").click()
  await expect(page.getByText("Words 6 · Distinct words 5 · Possible fillers 1")).toBeVisible()
  await expect(page.getByText(/anxious|emotion detected|words per minute/i)).toHaveCount(0)
  await action(page, "Request feedback").click()
  await expect(page.getByText(/Simulated communication tips/)).toBeVisible()
  expect(requests[1].task).toBe("communication_feedback")
  await action(page, "Reset").click()
  await expect(page.getByText(/Simulated communication tips/)).toHaveCount(0)
})

test("placements-self-review practise locally with keyboard controls and release a simulated camera on leaving setup", async ({ page, login }) => {
  await page.addInitScript(() => {
    const check = { active: 0, camera: 0, microphone: 0 }
    window.practiceDevices = check
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: async settings => {
        if (settings.audio) {
          check.microphone++
          throw new Error("Simulated refusal")
        }
        if (!settings.video) throw new Error("Unexpected media request")
        const preview = new MediaStream()
        check.camera++
        check.active++
        Object.defineProperty(preview, "getTracks", { value: () => [{ stop() { check.active-- } }] })
        return preview
      },
    } })
  })
  const requests = []
  page.on("request", request => {
    if (new URL(request.url()).pathname === service) requests.push(request.method())
  })
  await login("faculty", "/dashboard/faculty/placements")
  await action(page, "AI Mock Interview").click()
  const offline = page.getByRole("checkbox", { name: /local question bank/ })
  await offline.check()
  const devices = () => page.evaluate(() => window.practiceDevices)
  expect(await devices()).toEqual({ active: 0, camera: 0, microphone: 0 })
  await action(page, "Check microphone").click()
  await expect(page.getByRole("alert").filter({ hasText: "Device unavailable" })).toBeVisible()
  await action(page, "Check camera").click()
  await expect(action(page, "Stop camera")).toBeVisible()
  expect(await devices()).toEqual({ active: 1, camera: 1, microphone: 1 })
  await action(page, "Start practice interview").press("Enter")
  await expect(page.getByRole("heading", { name: "Your response" })).toBeFocused()
  expect(await devices()).toEqual({ active: 0, camera: 1, microphone: 1 })
  for (let number = 1; number <= 3; number++) {
    await expect(page.getByText("Question " + number + " of 3")).toBeVisible()
    await page.getByLabel("Your answer").fill("Private rehearsal " + number)
    await action(page, "Review answer").press("Enter")
    await expect(page.getByText("Review your reasoning")).toBeVisible()
    await expect(page.getByText(/Practice score|hiring recommendation/i)).toHaveCount(0)
    await action(page, number === 3 ? "Review session" : "Next question").click()
  }
  await action(page, "Review question 3").click()
  await expect(page.getByText("Private rehearsal 3")).toBeVisible()
  await action(page, "Start another session").click()
  await action(page, "Clear practice history").click()
  await expect(page.getByText(/Recent practice/)).toHaveCount(0)
  await action(page, "Check camera").click()
  await expect(action(page, "Stop camera")).toBeVisible()
  await action(page, "Drives").click()
  await expect.poll(devices).toEqual({ active: 0, camera: 2, microphone: 1 })
  expect(requests).toEqual([])
})
