export function notificationDestination(link: unknown): string | null {
  if (typeof link !== "string" || !link.startsWith("/dashboard") || link.includes("\\") || /[\u0000-\u001f]/.test(link)) return null
  try {
    const parsed = new URL(link, "http://localhost")
    return parsed.origin === "http://localhost" && !parsed.pathname.includes("%") && /^\/dashboard(?:\/|$)/.test(parsed.pathname) ? parsed.pathname + parsed.search + parsed.hash : null
  } catch { return null }
}
