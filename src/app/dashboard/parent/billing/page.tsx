import { getParentContext } from "@/lib/parent-context"
import { readBilling } from "@/modules/billing/server"
import ParentBillingClient from "./billing-client"

export const dynamic = "force-dynamic"

export default async function ParentBillingPage() {
  const result = await readBilling("PARENT")
  if ("error" in result) return <p role="alert" className="p-6">{result.error}</p>
  const { children } = await getParentContext()
  const students = children.filter(child => child.institutionId === result.campus).map(child => ({
    id: child.id, name: child.name, plans: result.plans.filter(p => p.studentId === child.id),
  }))
  return <ParentBillingClient students={students} />
}
