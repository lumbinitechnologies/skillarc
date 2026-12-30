import { z } from "zod"
import { getCurrentUserContext } from "@/lib/user-context"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { localSimulationEnabled, simulateLocal } from "@/lib/local-simulation"
import { rateLimit } from "@/lib/assistant/rate-limit"
import { assistantTaskSchema, runAssistantTask, typedTaskResult } from "@/lib/assistant/tasks"

const input = z.strictObject({ task: assistantTaskSchema, prompt: z.string().trim().min(1).max(16000) })
const headers = { "Cache-Control": "private, no-store" }
const fail = (status: number, error: string) => Response.json({ error }, { status, headers })
const unavailable = () => fail(403, "This practice task is unavailable.")

// The placement adapter has no access to dashboard tools or stored threads.
// Check the account and enabled campus again on every turn.
export async function POST(request: Request) {
  const actor = await getCurrentUserContext()
  if (!actor) return fail(401, "Sign in to continue.")
  if (!actor.is_active || actor.isImpersonating || request.headers.get("sec-fetch-site") === "cross-site") return unavailable()
  if (!request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > 100000) return fail(400, "Check the request.")
  const result = input.safeParse(await request.json().catch(() => null))
  if (!result.success) return fail(400, "Check your practice task and text length.")
  const { task, prompt } = result.data
  if (task === "team_suggestion" || (task === "communication_feedback" && actor.role !== "SUPER_ADMIN") ||
      (task === "placement_analytics" && actor.role === "STUDENT")) return unavailable()
  try {
    const client = await createSupabaseServerClient()
    const { data: role, error } = await client.rpc("career_practice_role")
    if (error) throw new Error()
    if (!role || role !== actor.role) return unavailable()

    if (localSimulationEnabled()) {
      const index = Number(/^Exercise ([1-8])\b/.exec(prompt)?.[1] ?? 1)
      const value = await simulateLocal("practice", { task, index })
      return Response.json({ ...typedTaskResult(task, value), simulated: true }, { headers })
    }

    // Keep provider use separate from the general chat configuration.
    if (process.env.SKILLARC_PLACEMENT_AI_ENABLED !== "true") return fail(503, "Practice provider unavailable.")
    const limit = await rateLimit("practice:" + actor.id)
    if (!limit.allowed) return Response.json({ error: "Please wait before trying again." }, {
      status: 429, headers: { ...headers, "Retry-After": String(limit.retryAfterSeconds) },
    })
    const reply = await runAssistantTask(task, prompt)
    return Response.json(reply, { headers })
  } catch {
    return fail(503, "The practice service is unavailable. Try again.")
  }
}
