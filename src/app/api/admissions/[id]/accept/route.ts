import { NextResponse } from "next/server"

// Retain a clear response for older clients. All responses now require a fresh
// code for this reference, decision and offer through the application tracker.
export function POST() {
  return NextResponse.json(
    { error: "Verify your registered email and respond through the application tracker." },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  )
}
