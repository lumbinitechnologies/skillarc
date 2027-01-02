import { readBilling } from "@/modules/billing/server"
import BillingDesk from "@/modules/billing/components/BillingDesk"

export default async function BillingPage() {
  const result = await readBilling("INSTITUTION_ADMIN")
  if ("error" in result) return <p role="alert" className="p-6">{result.error}</p>
  return <BillingDesk plans={result.plans} campus={result.campus} today={result.today} />
}
