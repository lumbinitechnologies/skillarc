import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"
import { resolveAppOrigin } from "@/lib/invite-user"
import { markStudentPortalActive } from "@/lib/portal-access"

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const origin = resolveAppOrigin(request.headers)
  const code = searchParams.get("code")
  const tokenHash = searchParams.get("token_hash")
  const type = searchParams.get("type")
  const defaultNext = type === "recovery" ? "/auth/reset-password" : "/auth/set-password"
  const requested = searchParams.get("next")
  const destination = requested === "/auth/reset-password" || requested === "/auth/set-password" ? requested : null
  const next = destination || defaultNext
  const inviteEmail = searchParams.get("inviteEmail")
  const portalSetup = searchParams.get("portal_setup")

  // Build query parameter for the final destination
  const callbackQuery = inviteEmail ? `?inviteEmail=${encodeURIComponent(inviteEmail)}` : ""

  const cookieStore = await cookies()
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll()
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {
            // Ignore if called from Server Component
          }
        },
      },
    }
  )

  const finalizeRedirect = async (session: { user?: { id?: string; email?: string | null } } | null) => {
    if (!session?.user?.email) {
      return NextResponse.redirect(
        `${origin}/auth/login?error=${encodeURIComponent("Failed to establish invite session.")}`
      )
    }

    const sessionEmail = session.user.email
    if (inviteEmail && sessionEmail.toLowerCase() !== inviteEmail.toLowerCase()) {
      await supabase.auth.signOut({ scope: "local" })
      return NextResponse.redirect(
        `${origin}/auth/login?error=${encodeURIComponent("Signed in account does not match the invited email.")}`
      )
    }

    if (portalSetup) {
      try {
        if (!session.user.id || (await markStudentPortalActive(session.user.id, portalSetup))?.status !== "ACTIVE") {
          throw new Error("Portal setup could not be completed")
        }
      } catch {
        await supabase.auth.signOut({ scope: "local" })
        return NextResponse.redirect(`${origin}/auth/login?error=${encodeURIComponent("Portal setup link is invalid or expired. Request a new invitation.")}`)
      }
    }

    return NextResponse.redirect(`${origin}${next}${callbackQuery}`)
  }

  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code)

    if (!error && data?.session) {
      return finalizeRedirect(data.session)
    }

    return NextResponse.redirect(
      `${origin}/auth/login?error=${encodeURIComponent(error?.message || "Failed to verify session link.")}`
    )
  }

  if (tokenHash && type) {
    const { data, error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: type,
    })

    if (!error && data?.session) {
      return finalizeRedirect(data.session)
    }

    return NextResponse.redirect(
      `${origin}/auth/login?error=${encodeURIComponent(error?.message || "Failed to verify invite token.")}`
    )
  }

  const finishUrl = new URL("/auth/callback-finish", origin)
  // Fragment-based links expose their purpose only in the browser.
  if (destination) finishUrl.searchParams.set("next", destination)
  if (type) finishUrl.searchParams.set("type", type)
  if (inviteEmail) finishUrl.searchParams.set("inviteEmail", inviteEmail)
  if (portalSetup) finishUrl.searchParams.set("portal_setup", portalSetup)
  return NextResponse.redirect(finishUrl.toString())
}
