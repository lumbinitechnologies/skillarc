import "server-only"

import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import type { ALL_ORG_FEATURES } from "@/lib/organization-features"
import type { UserContext } from "@/lib/user-context"

type Feature = (typeof ALL_ORG_FEATURES)[number]

// Authorization uses the current institution and feature rows. A cached menu
// can be visible briefly after a change and is never proof of access.
export async function hasInstitutionFeature(institution: string, feature: Feature, organization?: string) {
  const query = createSupabaseAdminClient().from("institutions")
    .select("id,organizations!inner(features)")
    .eq("id", institution)
    .contains("organizations.features", [feature])
  if (organization) query.eq("organization_id", organization)
  const { data, error } = await query.maybeSingle()
  return !error && Boolean(data)
}

export function actorHasFeature(actor: UserContext, feature: Feature) {
  if (!actor.is_active || actor.isImpersonating || !actor.institution_id || !actor.organization_id) return false
  return hasInstitutionFeature(actor.institution_id, feature, actor.organization_id)
}
