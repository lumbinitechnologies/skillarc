import { createServerClient } from "@supabase/ssr"
import { NextResponse, type NextRequest } from "next/server"
import { measureServer } from "@/lib/perf"
import { previewAccess, previewCookie, previewPage } from "@/modules/administration/preview"
import { isPrelaunchEnabled, isPrelaunchPublicRequest, prelaunchMessage } from "@/lib/prelaunch"

function cleanIdentityHeaders(request: NextRequest) {
  const forwardedHeaders = new Headers(request.headers)
  for (const name of ["x-user-id", "x-user-email", "x-user-role", "x-user-institution-id"]) {
    forwardedHeaders.delete(name)
  }
  return forwardedHeaders
}

export function isStudentPortalSetup(method: string, pathname: string) {
  return method === "POST" && pathname === "/api/students/portal-setup"
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  if (isPrelaunchEnabled()) {
    if (isPrelaunchPublicRequest(request.method, pathname, request.nextUrl.searchParams.getAll("url"))) {
      return NextResponse.next({ request: { headers: cleanIdentityHeaders(request) } })
    }

    const headers = { "Cache-Control": "no-store" }
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: { code: "PRELAUNCH_CLOSED", message: prelaunchMessage } },
        { status: 503, headers },
      )
    }

    return new NextResponse(
      request.method === "HEAD" ? null : `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>SkillArc prelaunch</title><main><h1>SkillArc prelaunch</h1><p>${prelaunchMessage}</p><a href="/">Visit the SkillArc homepage</a></main></html>`,
      { status: 503, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } },
    )
  }

  const preview = request.cookies.has(previewCookie)
  const previewDenied = () => NextResponse.json({ error: "Exit the role preview first." }, {
    status: 403, headers: { "Cache-Control": "private, no-store" },
  })
  if (preview && request.headers.has("next-action")) return previewDenied()

  const publicAsset = /^\/(?:_next\/(?:static|image)(?:\/|$)|favicon\.ico$)/.test(pathname) ||
    (!/^\/(?:api|dashboard)(?:\/|$)/.test(pathname) && /\.(?:svg|png|jpg|jpeg|gif|webp)$/.test(pathname))
  if (publicAsset && (request.method === "GET" || request.method === "HEAD")) {
    return NextResponse.next({ request: { headers: cleanIdentityHeaders(request) } })
  }

  let response = NextResponse.next({ request: { headers: cleanIdentityHeaders(request) } })

  const isPublicApiRoute =
    // Only an acknowledged avatar by its complete address is publicly readable.
    (pathname === "/api/account/avatar" && request.method === "GET" && request.nextUrl.searchParams.has("image")) ||
    pathname === "/api/assistant/public" ||
    pathname.startsWith("/api/admissions/public-") ||
    pathname === "/api/auth/forgot-password"

  const isPublicMarketingRoute =
    pathname === "/" ||
    pathname === "/platform" ||
    pathname === "/solutions" ||
    pathname === "/features" ||
    pathname === "/about" ||
    pathname === "/resources" ||
    pathname === "/apply" ||
    pathname.startsWith("/apply/") ||
    pathname === "/auth/callback" ||
    pathname === "/auth/callback-finish" ||
    pathname === "/auth/set-password" ||
    pathname === "/auth/reset-password"

  // Mobile handlers verify their own Bearer token; they do not use web cookies.
  if (pathname === "/api/mobile/v1" || pathname.startsWith("/api/mobile/v1/")) {
    return response
  }

  // The existing knowledge worker authenticates its own cron bearer token.
  if (pathname === "/api/internal/knowledge/worker" && ["GET", "POST"].includes(request.method)) {
    return preview ? previewDenied() : response
  }

  if (isPublicApiRoute || isPublicMarketingRoute) {
    if (preview && !["GET", "HEAD"].includes(request.method)) return previewDenied()
    return response
  }

  const allCookies = request.cookies.getAll()
  const hasAuthCookie = allCookies.some(
    (cookie) =>
      cookie.name.startsWith("sb-") &&
      (cookie.name.includes("auth-token") || cookie.name.includes("access-token"))
  )

  const isAuthFormRoute =
    pathname === "/login" ||
    pathname === "/signup" ||
    pathname === "/auth/login" ||
    pathname === "/auth/signup" ||
    pathname === "/auth/forgot-password"

  if (isAuthFormRoute && !hasAuthCookie) {
    return response
  }

  if (!hasAuthCookie) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
    return NextResponse.redirect(new URL("/auth/login", request.url))
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          response = NextResponse.next({ request: { headers: cleanIdentityHeaders(request) } })
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const {
    data: { user },
  } = await measureServer("proxy.auth.get-user", () => supabase.auth.getUser())

  // Inactive students cannot necessarily read their profile through RLS. The
  // setup handler independently verifies this session, the student identity,
  // and the current single-use invitation proof before enabling the account.
  if (isStudentPortalSetup(request.method, pathname)) {
    if (preview) return previewDenied()
    return user ? response : NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  // A still-valid Auth cookie is not proof of a current campus account.
  // Evaluate the actual signed-in user before any impersonated view or
  // handler with a privileged database client can return protected data.
  if (user && pathname !== "/auth/inactive") {
    const { data: account, error } = await supabase.from("users").select("is_active,role")
      .eq("id", user.id).maybeSingle()
    if (error || !account?.is_active) {
      if (pathname.startsWith("/api/")) {
        return NextResponse.json({ error: "Account unavailable" }, { status: 403 })
      }
      return NextResponse.redirect(new URL("/auth/inactive", request.url))
    }
    if (preview && account.role !== "SUPER_ADMIN") {
      response.cookies.delete(previewCookie)
    } else if (preview) {
      const access = previewAccess(pathname, request.method, request.headers.has("next-action"))
      if (access === "deny") return previewDenied()
      if (access === "redirect") {
        const next = NextResponse.redirect(new URL(previewPage, request.url))
        for (const item of response.cookies.getAll()) next.cookies.set(item)
        next.headers.set("Cache-Control","private, no-store")
        return next
      }
      response.headers.set("Cache-Control","private, no-store")
    }
  }

  if (pathname.startsWith("/api/")) {
    return user ? response : NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  if (!user && !isAuthFormRoute) {
    return NextResponse.redirect(new URL("/auth/login", request.url))
  }

  if (user && isAuthFormRoute) {
    return NextResponse.redirect(new URL("/dashboard", request.url))
  }

  return response
}
