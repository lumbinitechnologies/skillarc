/* eslint-disable @typescript-eslint/no-explicit-any */

import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import type { UserContext } from "@/lib/user-context"
import type {
  DashboardEvent,
  EventsDashboardData,
  PlacementDashboardData,
} from "@/lib/dashboard-read-model-types"
import { measureServer } from "@/lib/perf"

// Organization admins may span campuses. Use their own session so policies
// constrain every relation, including nested applications and registrations.
async function portalClient(context: UserContext) {
  if (context.role === "ORG_ADMIN") {
    if (!context.organization_id || context.isImpersonating) throw new Error("Organization session required")
    return createSupabaseServerClient()
  }
  if (context.role !== "SUPER_ADMIN" && !context.institution_id) throw new Error("Campus session required")
  return createSupabaseAdminClient()
}

export function loadPlacementDashboardData(context: UserContext) {
  return measureServer("dashboard.placements.server-loader", async (): Promise<PlacementDashboardData | null> => {
    if (!context.is_active || context.isImpersonating) return null
    const client = await createSupabaseServerClient()
    const { data, error } = await client.rpc("career_board")
    if (error) throw new Error("Placement records unavailable")
    if (!data || data.role !== context.role) return null
    return data as PlacementDashboardData
  })
}

function formatTime24To12(time24: string) {
  if (!time24) return "12:00 PM"
  const [hourText, minute = "00"] = time24.split(":")
  const hour = Number(hourText)
  return `${String(hour % 12 || 12).padStart(2, "0")}:${minute} ${hour >= 12 ? "PM" : "AM"}`
}

function mapEvent(row: any): DashboardEvent {
  const today = new Date().toISOString().split("T")[0]
  let description = row.description || ""
  let department = ""
  let tags: string[] = ["Academic"]
  let organizer = "Staff Coordinator"
  let organizerRole = "Faculty"
  let staffPhone = ""
  let studentCoordinator = ""
  let studentPhone = ""
  let coverImage = row.image_url || null
  let galleryImages = Array.isArray(row.gallery_images) ? row.gallery_images : []

  try {
    const parsed = typeof row.description === "string" ? JSON.parse(row.description) : null
    if (parsed && typeof parsed === "object" && "description" in parsed) {
      description = parsed.description || ""
      department = parsed.department || ""
      tags = parsed.tags || tags
      organizer = parsed.organizer || organizer
      organizerRole = parsed.organizerRole || organizerRole
      staffPhone = parsed.staff_coord_phone || ""
      studentCoordinator = parsed.student_coord || ""
      studentPhone = parsed.student_coord_phone || ""
      coverImage ||= parsed.image_url || null
      if (!galleryImages.length && Array.isArray(parsed.gallery_images)) galleryImages = parsed.gallery_images
    }
  } catch {
    // Keep the database description when it is plain text.
  }

  const rawDate = row.event_date || row.start_time || row.date
  const dateParts = rawDate ? String(rawDate).split("T") : []
  const registeredUsers = Array.isArray(row.event_registrations)
    ? row.event_registrations.map((registration: { user_id: string }) => registration.user_id)
    : []

  return {
    id: row.id,
    name: row.title || "Untitled Event",
    department,
    date: dateParts[0] || today,
    time: dateParts[1] ? formatTime24To12(dateParts[1].slice(0, 5)) : "12:00 PM",
    location: row.venue || row.location || "Campus Hall",
    description,
    capacity: 100,
    filled: registeredUsers.length,
    organizer,
    organizerRole,
    staff_coord_phone: staffPhone,
    student_coord: studentCoordinator,
    student_coord_phone: studentPhone,
    tags,
    registeredUsers,
    image_url: coverImage,
    gallery_images: galleryImages,
  }
}

async function loadEventsRows(admin: ReturnType<typeof createSupabaseAdminClient>, institutionId: string | null) {
  // Single query — image_url / gallery_images are nullable columns, no need for fallbacks.
  let query = admin.from("events").select(`
    id, title, description, event_date, venue, created_by, image_url, gallery_images,
    event_registrations(user_id)
  `)
  if (institutionId) query = query.eq("institution_id", institutionId)
  const { data, error } = await query.order("event_date", { ascending: true })
  if (error) throw new Error(error.message)
  return (data ?? [])
}

async function loadEventsDashboardDataImpl(context: UserContext): Promise<EventsDashboardData> {
  const admin = await portalClient(context)
  const departmentsQuery = admin.from("departments").select("id, name").order("name", { ascending: true })
  const institutionId = context.role === "ORG_ADMIN" ? null : context.institution_id
  if (institutionId) departmentsQuery.eq("institution_id", institutionId)

  const [campuses, departmentsResult, events] = await Promise.all([
    context.role === "ORG_ADMIN"
      ? admin.from("institutions").select("id, name").eq("organization_id", context.organization_id).order("name")
      : Promise.resolve({ data: undefined, error: null }),
    departmentsQuery,
    loadEventsRows(admin, institutionId),
  ])

  if (campuses.error) throw new Error(campuses.error.message)
  if (departmentsResult.error) throw new Error(departmentsResult.error.message)

  return {
    campuses: campuses.data,
    departments: (departmentsResult.data ?? []) as Array<{ id: string; name: string }>,
    events: events.map(mapEvent),
  }
}

export function loadEventsDashboardData(context: UserContext): Promise<EventsDashboardData> {
  return measureServer("dashboard.events.server-loader", () => loadEventsDashboardDataImpl(context))
}
