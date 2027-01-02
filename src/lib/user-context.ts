import { cache } from "react"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { cookies } from "next/headers"
import { ROLES } from "@/constants/roles"
import { previewCookie, type Preview } from "@/modules/administration/preview"

export type UserContext = {
  id: string
  role: string
  institution_id: string | null
  organization_id: string | null
  department_id?: string | null
  org_type: "school" | "college"
  name: string
  email: string
  created_at?: string
  phone: string | null
  profile_image_url?: string | null
  is_active: boolean
  is_timetable_builder: boolean
  isImpersonating: boolean
  preview?: Preview
  originalProfile: {
    id: string
    role: string
    name: string
    email: string
    profile_image_url?: string | null
    organization_id: string | null
    institution_id: string | null
    department_id?: string | null
  }
  isSuperAdmin: boolean
}

export const getCurrentUserContext = cache(async (): Promise<UserContext | null> => {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser()

  if (userError || !user?.id) {
    return null
  }
  const userId = user.id

  const admin = createSupabaseAdminClient()
  const [profileRes, userPermRes] = await Promise.all([
    admin
      .from("users")
      .select(
        "id, role, name, email, phone, organization_id, institution_id, department_id, is_active, profile_image_url, created_at",
      )
      .eq("id", userId)
      .maybeSingle(),
    admin
      .from("user_permissions")
      .select("id, permissions!inner(name)")
      .eq("user_id", userId)
      .eq("permissions.name", "timetable_builder")
      .maybeSingle(),
  ])

  const actualProfile = profileRes.data
  if (profileRes.error || !actualProfile) {
    return null
  }

  // org_type depends on the profile's organization_id, so this runs after the profile fetch
  const effectiveOrgId = actualProfile.organization_id
  const orgRes = effectiveOrgId
    ? await admin.from("organizations").select("org_type").eq("id", effectiveOrgId).maybeSingle()
    : { data: null }

  const isTimetableBuilder = Boolean(userPermRes.data?.id)
  const orgType: "school" | "college" = (orgRes.data?.org_type as "school" | "college") ?? "college"
  const originalProfile = {
    id: actualProfile.id,
    role: actualProfile.role,
    name: actualProfile.name ?? "",
    email: actualProfile.email ?? "",
    profile_image_url: actualProfile.profile_image_url ?? null,
    organization_id: actualProfile.organization_id,
    institution_id: actualProfile.institution_id,
    department_id: actualProfile.department_id,
  }
  const selection = (await cookies()).get(previewCookie)
  if (actualProfile.role === ROLES.SUPER_ADMIN && selection) {
    // Ordinary sessions do not need the privileged preview module.
    const { readPreview } = await import("@/modules/administration/preview-access")
    const preview = await readPreview(supabase, userId, selection.value).catch(() => null)
    if (!preview) return null
    return {
      id: preview.user_id ?? userId,
      role: preview.role,
      institution_id: preview.institution_id ?? null,
      organization_id: preview.organization_id,
      department_id: preview.department_id,
      org_type: preview.org_type ?? "college",
      name: preview.name ?? "",
      email: "",
      phone: null,
      profile_image_url: null,
      is_active: true,
      is_timetable_builder: preview.is_timetable_builder,
      isImpersonating: true,
      originalProfile,
      isSuperAdmin: true,
      preview,
    }
  }

  return {
    id: userId,
    role: actualProfile.role,
    institution_id: actualProfile.institution_id,
    organization_id: actualProfile.organization_id,
    department_id: actualProfile.department_id,
    org_type: orgType,
    name: actualProfile.name ?? "",
    email: actualProfile.email ?? "",
    created_at: actualProfile.created_at,
    phone: actualProfile.phone ?? null,
    profile_image_url: actualProfile.profile_image_url ?? null,
    is_active: actualProfile.is_active ?? true,
    is_timetable_builder: isTimetableBuilder,
    isImpersonating: false,
    originalProfile,
    isSuperAdmin: actualProfile.role === ROLES.SUPER_ADMIN,
  }
})
