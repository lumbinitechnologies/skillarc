import { redirect } from "next/navigation"
import { cookies } from "next/headers"
import { getCurrentDashboardSession } from "@/lib/dashboard-session"
import { previewCookie } from "@/modules/administration/preview"
import RolePreview from "@/modules/administration/role-preview"

export default async function Page() {
  if (!(await cookies()).has(previewCookie)) redirect("/dashboard")
  const session = await getCurrentDashboardSession()
  if (session && !session.isImpersonating) redirect("/dashboard")
  return <RolePreview preview={session?.preview ?? null} features={session?.features ?? []} />
}
