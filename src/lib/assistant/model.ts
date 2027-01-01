import { createGroq, groq } from "@ai-sdk/groq"

// Test transport is deliberately fixed to the disposable website runner.
// Any partial or contradictory simulator configuration must never fall back
// to a real provider.
function simulationKey(): string | null {
  const flag = process.env.SKILLARC_ASSISTANT_SIMULATION
  const key = process.env.SKILLARC_SIMULATION_KEY
  if (!flag && !key) return null
  if (flag !== "1" || !key?.startsWith("fixture_") || process.env.GROQ_API_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:58521" ||
      process.env.NEXT_PUBLIC_APP_URL !== "http://127.0.0.1:38521") {
    throw new Error("Invalid assistant simulation configuration")
  }
  return key
}

export function assistantConfigured(): boolean {
  try { return Boolean(simulationKey() || process.env.GROQ_API_KEY) } catch { return false }
}

export function assistantModel() {
  const key = simulationKey()
  const provider = key ? createGroq({ baseURL: "http://127.0.0.1:38524/assistant/v1", apiKey: key }) : groq
  return provider(process.env.GROQ_MODEL || "openai/gpt-oss-120b")
}
