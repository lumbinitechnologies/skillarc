export function notificationSimulationAvailable() {
  if (process.env.SKILLARC_NOTIFICATION_SIMULATION !== "1") return false
  try {
    const loopback = ["127.0.0.1", "localhost", "[::1]"]
    return [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_APP_URL]
      .every(url => loopback.includes(new URL(url ?? "").hostname))
  } catch {
    return false
  }
}
