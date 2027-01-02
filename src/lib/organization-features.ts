export const ORGANIZATION_FEATURE_CACHE_SECONDS = 60

export const ALL_ORG_FEATURES = [
  "plagiarism",
  "billing",
  "placements",
  "video_call",
  "ai_evaluation",
  "report_cards",
  "intake_cohorts",
  "interventions",
  "multi_week_timetable",
  "admissions_workflow",
  "direct_onboarding",
] as const

const dashboardFeatures: Record<string, (typeof ALL_ORG_FEATURES)[number]> = {
  Admissions: "admissions_workflow",
  "Billing Desk": "billing",
  "Fees & Billing": "billing",
  Placements: "placements",
  "Career Guidance": "placements",
  "Report Card": "report_cards",
  Gradebook: "report_cards",
  Grades: "report_cards",
  "Intake Cohorts": "intake_cohorts",
  Interventions: "interventions",
}

export function canShowDashboardItem(name: string, features?: readonly string[]) {
  const feature = dashboardFeatures[name]
  return !feature || features?.includes(feature) === true
}

export function normalizeOrganizationFeatures(features: unknown): string[] {
  if (!Array.isArray(features)) return []
  return features.filter((feature): feature is string => typeof feature === "string")
}

export function resolveDashboardFeatures(
  organizationId: string | null | undefined,
  organizationFeatures: string[] | null | undefined,
) {
  return organizationId ? organizationFeatures ?? [] : [...ALL_ORG_FEATURES]
}
