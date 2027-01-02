import { readBilling } from "@/modules/billing/server"
import Statement from "@/modules/billing/components/Statement"

export default async function StudentBillingPage() {
  const result = await readBilling("STUDENT")
  if ("error" in result) return <p role="alert" className="p-6">{result.error}</p>
  return <Statement plans={result.plans} />
}
