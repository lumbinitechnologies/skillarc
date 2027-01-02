import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  stepCountIs,
  type UIMessage,
} from "ai"
import { assistantModel, assistantConfigured } from "@/lib/assistant/model"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"

import { getCurrentUserContext } from "@/lib/user-context"
import { previewFailure, rejectPreview } from "@/modules/administration/preview-access"
import { toAssistantPrincipal } from "@/lib/assistant/principal"
import { createAssistantTools } from "@/lib/assistant/tools"
import {
  createOrVerifyThread,
  deleteStoredUserTurn,
  findStoredTurn,
  hasStoredUserTurn,
  persistMessage,
  persistSources,
  persistToolRuns,
} from "@/lib/assistant/persistence"
import type { AssistantUIMessage, SourceCitation } from "@/lib/assistant/types"
import { actorHasFeature } from "@/lib/institution-feature"
import { rateLimit } from "@/lib/assistant/rate-limit"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const requestSchema = z.object({
  threadId: z.string().uuid().optional(),
  clientTurnId: z.string().uuid(),
  messages: z.array(z.unknown()).min(1).max(40),
})

const responseErrorText = () => "Arca could not complete that response. Please try again."

const assistantSystem = `You are Arca, SkillArc's read-only dashboard copilot.

Rules:
- Answer only from dashboard data returned by tools and the workflow registry. No web knowledge.
- ALWAYS call a tool before saying data is unavailable. Use the narrowest tool first; fall back to get_dashboard_context for broad questions.
- Use get_workflow_instructions for "how do I" questions. Use get_navigation_context for link questions.
- Never claim you changed, published, or deleted anything. You are read-only.
- Do not expose other users' private data or system internals.
- Format answers with headings, bullets, and tables. Be concise.`

function latestUserMessage(value: unknown): AssistantUIMessage | null {
  if (!value || typeof value !== "object") return null
  const message = value as Partial<UIMessage>
  if (message.role !== "user" || typeof message.id !== "string" || !Array.isArray(message.parts)) return null
  const parts = message.parts.filter((part): part is { type: "text"; text: string } => {
    if (!part || typeof part !== "object") return false
    const candidate = part as { type?: unknown; text?: unknown }
    return candidate.type === "text" && typeof candidate.text === "string"
  })
  if (!parts.length) return null
  return { id: message.id, role: "user", parts } as AssistantUIMessage
}

function textFromMessage(message: AssistantUIMessage): string {
  return message.parts
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("")
}

function storedMessageResponse(message: AssistantUIMessage): Response {
  const stream = createUIMessageStream<AssistantUIMessage>({
    execute: ({ writer }) => {
      writer.write({ type: "start", messageId: message.id })
      const text = message.parts
        .filter((part): part is { type: "text"; text: string } => part.type === "text")
        .map((part) => part.text)
        .join("")
      const textId = `${message.id}-text`
      writer.write({ type: "text-start", id: textId })
      if (text) writer.write({ type: "text-delta", id: textId, delta: text })
      writer.write({ type: "text-end", id: textId })
      writer.write({ type: "finish", finishReason: "stop", messageMetadata: undefined })
    },
  })
  return createUIMessageStreamResponse({ stream })
}

export async function POST(request: NextRequest) {
  const profile = await getCurrentUserContext()
  if (!profile) return previewFailure()
  if (profile.isImpersonating) return rejectPreview()
  if (!profile.is_active) return NextResponse.json({ error: "This account is not eligible for the assistant." }, { status: 403 })
  if (!assistantConfigured()) return NextResponse.json({ error: "The assistant is not configured." }, { status: 503 })

  const contentLength = Number(request.headers.get("content-length") ?? 0)
  if (contentLength > 128_000) return NextResponse.json({ error: "Assistant request is too large." }, { status: 413 })

  const limit = await rateLimit(`user:${profile.id}:institution:${profile.institution_id ?? "none"}`)
  if (!limit.allowed) {
    return NextResponse.json({ error: "Too many assistant requests. Please try again shortly." }, { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } })
  }

  const rawBody = await request.json().catch(() => null)
  if (rawBody && JSON.stringify(rawBody).length > 128_000) return NextResponse.json({ error: "Assistant request is too large." }, { status: 413 })
  const parsed = requestSchema.safeParse(rawBody)
  if (!parsed.success) return NextResponse.json({ error: "Invalid assistant request." }, { status: 400 })

  const latest = latestUserMessage(parsed.data.messages.at(-1))
  if (!latest) return NextResponse.json({ error: "The latest message must be a user text message." }, { status: 400 })
  const question = textFromMessage(latest).trim()
  if (!question || question.length > 4000) return NextResponse.json({ error: "The latest question must be between 1 and 4000 characters." }, { status: 400 })

  let principal
  try {
    principal = {
      ...toAssistantPrincipal(profile),
      features: (await Promise.all(["admissions_workflow", "placements"].map(async (feature) =>
        await actorHasFeature(profile, feature as "admissions_workflow" | "placements") ? feature : null,
      ))).filter((feature): feature is string => feature !== null),
    }
  } catch {
    return NextResponse.json({ error: "This account is not eligible for the assistant." }, { status: 403 })
  }

  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID()
  const startedAt = Date.now()

  try {
    const { client, threadId, history } = await createOrVerifyThread(principal, parsed.data.threadId)
    const existing = await findStoredTurn(client, threadId, parsed.data.clientTurnId)
    if (existing) return storedMessageResponse(existing)
    if (await hasStoredUserTurn(client, threadId, parsed.data.clientTurnId)) {
      return NextResponse.json({ error: "This assistant turn is already being processed. Please retry shortly." }, { status: 409 })
    }

    const userMessage: AssistantUIMessage = { id: latest.id, role: "user", parts: latest.parts }
    await persistMessage(client, threadId, userMessage, parsed.data.clientTurnId)
    const toolNames = new Set<string>()

    const stream = createUIMessageStream<AssistantUIMessage>({
      originalMessages: [...history, userMessage],
      execute: async ({ writer }) => {
        const tools = createAssistantTools(principal, writer, (toolName) => toolNames.add(toolName))
        const result = streamText({
          model: assistantModel(),
          system: `${assistantSystem}\n\nEffective role: ${principal.role}. Effective institution scope: ${principal.institutionId ?? "none"}.`,
          messages: await convertToModelMessages([...history, userMessage], { tools }),
          tools,
          stopWhen: stepCountIs(6),
          maxRetries: 1,
          timeout: { totalMs: 90000 },
          abortSignal: request.signal,
        })
        writer.merge(result.toUIMessageStream({ sendSources: false, onError: responseErrorText }))
      },
      onError: responseErrorText,
      onEnd: async ({ responseMessage, isAborted, finishReason }) => {
        const hasVisibleContent = Boolean(responseMessage?.parts.some((part) =>
          (part.type === "text" && part.text.trim().length > 0) ||
          part.type === "data-sources" ||
          part.type === "data-workflow" ||
          part.type === "data-navigation",
        ))
        console.info("[assistant] completed", JSON.stringify({
          requestId,
          threadId,
          role: principal.role,
          model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
          finishReason: finishReason ?? "unknown",
          aborted: isAborted,
          latencyMs: Date.now() - startedAt,
          tools: [...toolNames],
        }))
        if (!isAborted && finishReason !== "error" && responseMessage && hasVisibleContent) {
          try {
            await persistMessage(client, threadId, responseMessage, parsed.data.clientTurnId)
            const sources = responseMessage.parts.flatMap((part) => part.type === "data-sources" ? part.data as SourceCitation[] : [])
            await persistSources(client, responseMessage.id, sources)
            await persistToolRuns(client, threadId, responseMessage.id, [...toolNames])
          } catch (error) {
            console.error("Assistant response persistence failed", error instanceof Error ? error.message : "unknown")
          }
        } else {
          try {
            await deleteStoredUserTurn(client, threadId, userMessage.id, parsed.data.clientTurnId)
          } catch (error) {
            console.error("Assistant idempotency cleanup failed", error instanceof Error ? error.message : "unknown")
          }
        }
      },
    })
    return createUIMessageStreamResponse({
      stream,
      headers: { "X-Arca-Thread-Id": threadId, "X-Request-Id": requestId },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Assistant request failed"
    console.error("Assistant request failed", message)
    return NextResponse.json({ error: "The assistant is not configured for this deployment." }, { status: 503 })
  }
}
