import { after, NextRequest, NextResponse } from "next/server"
import { randomInt } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { checkRateLimit } from "@/lib/rate-limit"
import { requestCode, validSignature, verificationInput, verifyCode } from "@/modules/admissions/applicant-verification"

const reply = (status: number, body: object) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } })

export function GET() {
  return reply(405, { error: "Use the application tracker to request an email code." })
}

export async function POST(request: NextRequest) {
  const invalid = () => reply(400, { error: "Check the reference and verification details." })
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json" ||
      Number(request.headers.get("content-length")) > 410000) return invalid()
  const parsed = verificationInput.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return invalid()
  const input = parsed.data
  const unavailable = () => reply(503, { error: "Verification is unavailable. Try again later or contact admissions." })
  const secret = process.env.APPLICATION_VERIFICATION_SECRET
  if (!secret || Buffer.byteLength(secret.trim()) < 32 ||
      !(process.env.RESEND_API_KEY || process.env.RESEND_KEY)) return unavailable()
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown"
  const limit = await checkRateLimit(ip, { prefix: "skillarc:applicant", maxRequests: 30, windowSeconds: 60 })
  if (!limit.allowed) return reply(429, { error: "Too many attempts. Wait one minute and try again." })

  if (input.action === "request") {
    // Acknowledge before lookup and delivery. Unknown, duplicate, closed and
    // throttled references have the same public response.
    after(async () => {
      try {
        await requestCode(input, secret)
      } catch {
        console.error("Unable to complete an applicant verification delivery")
      }
    })
    return reply(202, { message: "If the details match, a code will arrive at the registered email address." })
  }
  if (input.purpose === "accept" && (!input.agreed || !validSignature(input.signature))) {
    return reply(400, { error: "Provide your signature and confirm the agreement before accepting." })
  }
  const earliest = Date.now() + randomInt(220, 281)
  try {
    const result = await verifyCode(input, secret)
    if (!result) {
      await delay(Math.max(0, earliest - Date.now()))
      return reply(403, { error: "The code or reference could not be verified. Check both, or request a fresh code after one minute." })
    }
    if (result.unavailable) return reply(409, { error: "There are no remaining places. Contact admissions before proceeding." })
    if (input.purpose === "track") return reply(200, { application: result.application })
    return reply(200, { status: result.status, receipt: result.acceptance_reference })
  } catch {
    return unavailable()
  }
}
