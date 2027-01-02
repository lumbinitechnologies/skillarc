import "server-only"

import { createHmac, randomInt } from "node:crypto"
import { z } from "zod"
import { sendApplicantCode } from "@/lib/auth-email"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"

const referenceFormat = /^APP-[0-9]{4}-(?:[0-9]{4}|[0-9A-F]{32})$/

export const verificationInput = z.strictObject({
  action: z.enum(["request", "verify"]),
  reference: z.string().trim().max(64).toUpperCase(),
  purpose: z.enum(["track", "accept", "decline"]),
  offerId: z.guid().optional(),
  code: z.string().max(8).optional(),
  signature: z.string().max(400000).optional(),
  agreed: z.boolean().optional(),
}).refine(({ purpose, offerId }) => purpose === "track" ? !offerId : Boolean(offerId))

type Input = z.infer<typeof verificationInput>

// Store only a keyed proof. Bind it to the exact reference, decision and offer
// so a tracking email cannot be reused as consent.
function parameters(input: Input, code: string, key: string) {
  const { reference, purpose, offerId } = input
  const proof = createHmac("sha256", key)
    .update(JSON.stringify([reference, purpose, offerId ?? null, code]))
    .digest("hex")
  return { p_reference: reference, p_purpose: purpose, p_offer_id: offerId ?? null, p_proof: proof }
}

export async function requestCode(input: Input, key: string) {
  if (!referenceFormat.test(input.reference)) return
  const code = String(randomInt(10000000, 100000000))
  const { data: to, error } = await createSupabaseAdminClient()
    .rpc("issue_applicant_code", parameters(input, code, key))
  if (error) throw new Error("Code request failed")
  if (to && z.email().safeParse(to).success) await sendApplicantCode(to, input.purpose, code)
}

export function validSignature(signature?: string) {
  const prefix = "data:image/png;base64,"
  if (!signature?.startsWith(prefix)) return false
  const body = signature.slice(prefix.length)
  const bytes = Buffer.from(body, "base64")
  return bytes.length > 45 && bytes.toString("base64") === body &&
    bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
    bytes.subarray(12, 16).toString("ascii") === "IHDR" &&
    bytes.subarray(-8, -4).toString("ascii") === "IEND"
}

export async function verifyCode(input: Input, key: string) {
  if (!input.code || !/^\d{8}$/.test(input.code) || !referenceFormat.test(input.reference)) return null
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin.rpc("verify_applicant_code", {
    ...parameters(input, input.code, key),
    p_signature: input.purpose === "accept" ? input.signature : null,
  })
  if (error) throw new Error("Verification failed")
  if (input.purpose === "track" && data?.application?.offer) {
    const { agreement_file, ...offer } = data.application.offer
    const path = agreement_file?.path
    if (typeof path === "string" && typeof data.id === "string" &&
      path.startsWith(`agreements/${data.id}/`) &&
      /^[a-f0-9-]{36}\.pdf$/.test(path.slice(`agreements/${data.id}/`.length))) {
      const signed = await admin.storage.from("student-documents").createSignedUrl(path, 600, {
        download: "student-agreement.pdf",
      })
      if (signed.error || !signed.data?.signedUrl) throw new Error("Agreement unavailable")
      offer.agreement_download = signed.data.signedUrl
    }
    data.application.offer = offer
  }
  return data
}
