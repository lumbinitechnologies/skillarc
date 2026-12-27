import type { SupabaseClient } from "@supabase/supabase-js"
import { ROLES } from "@/constants/roles"
import { MobileAuthError, requireMobilePrincipal } from "@/lib/mobile-auth"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { allPages, batches, PAGE_SIZE, readAcademicScope, requireStudent, result } from "./student/academic-scope"

function denied(): never {
  throw new MobileAuthError(403, "COURSE_CONTENT_DENIED", "Course content is not available for this account")
}

async function facultySections(db: SupabaseClient, faculty: string, institution: string, course: string) {
  const assignments = await allPages<{ id: string; section_id: string }>(after => {
    const query = db.from("faculty_subjects").select("id,section_id").eq("faculty_id", faculty)
      .eq("institution_id", institution).eq("subject_id", course).not("section_id", "is", null)
      .order("id").limit(PAGE_SIZE)
    return after ? query.gt("id", after) : query
  })
  const ids = [...new Set(assignments.map(row => row.section_id))]
  const verified: string[] = []
  for (const group of batches(ids)) {
    const sections = await allPages<{ id: string }>(after => {
      const query = db.from("sections").select("id").eq("institution_id", institution)
        .in("id", group).order("id").limit(PAGE_SIZE)
      return after ? query.gt("id", after) : query
    })
    verified.push(...sections.map(section => section.id))
  }
  return verified
}

type ContentRow = { id: string; title: string | null; description: string | null }

async function readPosts(
  db: SupabaseClient,
  table: "assignments" | "subject_announcements",
  course: string,
  sections: string[],
) {
  const posts = new Map<string, ContentRow>()
  for (const group of batches(sections)) {
    const rows = await allPages<ContentRow>(after => {
      let query = db.from(table).select("id,title,description").eq("subject_id", course)
        .overlaps("section_ids", group).order("id").limit(PAGE_SIZE)
      if (table === "assignments") query = query.in("type", ["Material", "material", "Syllabus"])
      return after ? query.gt("id", after) : query
    })
    for (const { id, title, description } of rows) posts.set(id, { id, title, description })
  }
  return [...posts.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export async function getCourseContent(request: Request, { params }: { params: Promise<{ courseId: string }> }) {
  const requestId = crypto.randomUUID()
  const headers = { "Cache-Control": "private, no-store", "X-Request-Id": requestId }
  try {
    const principal = await requireMobilePrincipal(request, { distinguishAuthOutage: true })
    const { id, role, institution_id: institution, organization_id: organization } = principal
    if (role !== ROLES.STUDENT && role !== ROLES.FACULTY) {
      throw new MobileAuthError(403, "ROLE_NOT_SUPPORTED", "Student or faculty role required")
    }
    if (!institution || !organization) denied()

    const { courseId } = await params
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(courseId)) denied()
    const course = courseId.toLowerCase()
    const db = createSupabaseAdminClient()

    let sections: string[]
    if (role === ROLES.STUDENT) {
      const scope = await readAcademicScope(db, requireStudent(principal), new Date(), { allowSectionFallback: false })
      sections = [...new Set(scope.relationships.flatMap(({ subject_id, section_id }) =>
        subject_id === course && section_id ? [section_id] : []))]
    } else {
      const campus = result(await db.from("institutions").select("id").eq("id", institution)
        .eq("organization_id", organization).maybeSingle())
      if (!campus) denied()
      sections = await facultySections(db, id, institution, course)
    }
    if (!sections.length) denied()
    const subject = result(await db.from("subjects").select("id").eq("id", course)
      .eq("institution_id", institution).maybeSingle())
    if (!subject) denied()

    // Existing authoring flows post these rows directly. The explicit audience
    // is required even for faculty. Project text fields only, without file data.
    const [resources, announcements] = await Promise.all([
      readPosts(db, "assignments", course, sections),
      readPosts(db, "subject_announcements", course, sections),
    ])
    return Response.json({ data: { course_id: course, resources, announcements }, request_id: requestId }, { headers })
  } catch (error) {
    const known = error instanceof MobileAuthError ? error
      : { status: 503, code: "SERVICE_UNAVAILABLE", message: "Course content is temporarily unavailable" }
    return Response.json(
      { error: { code: known.code, message: known.message }, request_id: requestId },
      { headers, status: known.status },
    )
  }
}
