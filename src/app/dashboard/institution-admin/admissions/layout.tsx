import { actorHasFeature } from "@/lib/institution-feature"
import { getCurrentUserContext } from "@/lib/user-context"

export default async function AdmissionsLayout({ children }: { children: React.ReactNode }) {
  const actor = await getCurrentUserContext()
  if (!actor || !["SUPER_ADMIN", "ORG_ADMIN", "INSTITUTION_ADMIN"].includes(actor.role) || !(await actorHasFeature(actor, "admissions_workflow"))) {
    return <p role="status" className="p-6">Admissions is unavailable for this institution.</p>
  }
  return children
}
