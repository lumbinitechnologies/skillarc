import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { hasInstitutionFeature } from "@/lib/institution-feature"
import { applicationSlotResult, cancelApplicationSlot, cleanupApplicationSlots, createApplicationSlot } from "@/modules/admissions/application-files"

const ticket = z.object({ id: z.uuid(), secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    if (body?.action === "result") {
      const parsed = ticket.safeParse(body)
      if (!parsed.success) return NextResponse.json({ error: "Invalid upload." }, { status: 400 })
      const status = await applicationSlotResult(parsed.data.id, parsed.data.secret)
      return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } })
    }
    if (!z.uuid().safeParse(body?.institution_id).success || !(await hasInstitutionFeature(body.institution_id, "admissions_workflow"))) {
      return NextResponse.json({ error: "Admissions unavailable." }, { status: 400 })
    }
    await cleanupApplicationSlots()
    const slot = await createApplicationSlot(body.institution_id, body.files)
    return NextResponse.json(slot, { status: 201, headers: { "Cache-Control": "no-store" } })
  } catch {
    return NextResponse.json({ error: "Unable to prepare attachments. Check the files and try again." }, { status: 400 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const parsed = ticket.safeParse(await request.json())
    if (!parsed.success) return NextResponse.json({ error: "Invalid upload." }, { status: 400 })
    const cancelled = await cancelApplicationSlot(parsed.data.id, parsed.data.secret)
    return NextResponse.json({ cancelled }, { headers: { "Cache-Control": "no-store" } })
  } catch {
    return NextResponse.json({ error: "Unable to cancel upload." }, { status: 500 })
  }
}
