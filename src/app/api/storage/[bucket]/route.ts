import { z } from "zod"
import { uploadCareerDocument } from "@/lib/career-document"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { maxCourseFileBytes, validCourseBytes } from "@/lib/course-file"
import { canManageAcademicSubject } from "@/lib/assignment-authorization"
import { NextRequest, NextResponse } from "next/server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { getCurrentUserContext, type UserContext } from "@/lib/user-context"
import { normalizePrivateStoragePath, type PrivateStorageBucket } from "@/lib/private-storage"
import {
  canReadAssignmentFile as canReadAssignmentFileForActor,
  facultyHasAssignmentSectionAccess,
  studentHasAssignmentAccess,
} from "@/lib/private-storage-access"

const PRIVATE_BUCKETS = new Set<PrivateStorageBucket>(["assignments", "resumes"])

type AssignmentFileRow = {
  id: string
  subject_id: string | null
  faculty_id: string | null
  section_ids: string[] | null
}

function privateNotFound() {
  return NextResponse.json({ error: "File not found" }, {
    status: 404,
    headers: { "Cache-Control": "private, no-store" },
  })
}

function assignmentReferences(path: string) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const encodedPath = path.split("/").map(encodeURIComponent).join("/")
  const values = new Set([`storage://assignments/${path}`])
  if (supabaseUrl) {
    const base = supabaseUrl.replace(/\/$/, "")
    values.add(`${base}/storage/v1/object/public/assignments/${encodedPath}`)
    values.add(`${base}/storage/v1/object/public/assignments/${path}`)
  }
  return [...values]
}

async function resolveStudentAssignmentSections(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  studentId: string,
  institutionId: string,
  assignment: AssignmentFileRow,
): Promise<string[] | null> {
  if (!assignment.subject_id) return null
  const [{ data: student, error: studentError }, { data: studentUser, error: userError }] = await Promise.all([
    admin.from("students")
      .select("institution_id,program_id,section_id")
      .eq("id", studentId)
      .maybeSingle(),
    admin.from("users")
      .select("role,is_active")
      .eq("id", studentId)
      .maybeSingle(),
  ])
  if (studentError) throw studentError
  if (userError) throw userError
  if (!student || student.institution_id !== institutionId || studentUser?.role !== "STUDENT" || studentUser.is_active !== true) return null

  const today = new Date().toISOString().slice(0, 10)
  const { data: enrolments, error: enrolmentError } = await admin
    .from("enrolments")
    .select("id,status,started_at,ended_at,section_id")
    .eq("student_id", studentId)
    .eq("institution_id", institutionId)
  if (enrolmentError) throw enrolmentError

  if ((enrolments?.length ?? 0) > 0) {
    const enrolmentIds = (enrolments ?? []).map((enrolment) => enrolment.id)
    const { data: units, error: unitError } = enrolmentIds.length > 0 ? await admin
      .from("enrolment_units")
      .select("enrolment_id,subject_id,status,planned_start,planned_end")
      .in("enrolment_id", enrolmentIds)
      .eq("subject_id", assignment.subject_id)
      : { data: [], error: null }
    if (unitError) throw unitError
    const unitRows = units ?? []
    const allowed = studentHasAssignmentAccess({
      studentInstitutionId: student.institution_id,
      assignmentInstitutionId: institutionId,
      studentSectionId: student.section_id,
      hasSectionCourseRelationship: false,
      assignmentSectionIds: assignment.section_ids,
      subjectId: assignment.subject_id,
      today,
      enrolments: enrolments ?? [],
      units: unitRows,
    })
    if (!allowed) return null

    const activeEnrolments = (enrolments ?? []).filter((enrolment) =>
      ["ENROLLED", "ACTIVE"].includes(enrolment.status) &&
      enrolment.started_at <= today && (!enrolment.ended_at || enrolment.ended_at >= today) &&
      (!assignment.section_ids?.length || Boolean(enrolment.section_id && assignment.section_ids.includes(enrolment.section_id))) &&
      unitRows.some((unit) => unit.enrolment_id === enrolment.id && unit.subject_id === assignment.subject_id &&
        unit.status === "ACTIVE" && unit.planned_start <= today && unit.planned_end >= today)
    )
    const sectionIds = [...new Set(activeEnrolments.map((enrolment) => enrolment.section_id).filter((id): id is string => Boolean(id)))]
    if (sectionIds.length === 0) return []
    const { data: validSections, error: sectionError } = await admin
      .from("sections")
      .select("id")
      .in("id", sectionIds)
      .eq("institution_id", institutionId)
    if (sectionError) throw sectionError
    return (validSections ?? []).map((section) => section.id)
  }

  if (!student.section_id) return null
  const { data: section, error: sectionError } = await admin
    .from("sections")
    .select("institution_id,program_id")
    .eq("id", student.section_id)
    .maybeSingle()
  if (sectionError) throw sectionError
  if (!section || section.institution_id !== student.institution_id ||
    (student.program_id && section.program_id !== student.program_id)) return null

  const [facultyRelationship, timetableRelationship, assignmentRelationship] = await Promise.all([
    admin.from("faculty_subjects")
      .select("id")
      .eq("subject_id", assignment.subject_id)
      .eq("institution_id", institutionId)
      .eq("section_id", student.section_id)
      .limit(1),
    admin.from("timetable_slots")
      .select("id")
      .eq("subject_id", assignment.subject_id)
      .eq("institution_id", institutionId)
      .eq("section_id", student.section_id)
      .limit(1),
    admin.from("assignments")
      .select("id")
      .eq("subject_id", assignment.subject_id)
      .contains("section_ids", [student.section_id])
      .limit(1),
  ])
  for (const result of [facultyRelationship, timetableRelationship, assignmentRelationship]) {
    if (result.error) throw result.error
  }
  const hasSectionCourseRelationship = Boolean(
    facultyRelationship.data?.length || timetableRelationship.data?.length || assignmentRelationship.data?.length,
  )
  const allowed = studentHasAssignmentAccess({
    studentInstitutionId: student.institution_id,
    assignmentInstitutionId: institutionId,
    studentSectionId: student.section_id,
    hasSectionCourseRelationship,
    assignmentSectionIds: assignment.section_ids,
    subjectId: assignment.subject_id,
    today,
    enrolments: [],
    units: [],
  })
  return allowed ? [student.section_id] : null
}

async function canReadAssignmentFile(
  actor: UserContext,
  path: string,
  admin: ReturnType<typeof createSupabaseAdminClient>,
): Promise<boolean> {
  const session = await createSupabaseServerClient()
  const references = assignmentReferences(path)
  const assignmentQueries = references.map((reference) =>
    session.from("assignments").select("id,subject_id,faculty_id,section_ids").contains("files", [reference])
  )
  const submissionQueries = references.map((reference) =>
    session.from("submissions").select("assignment_id,student_id").eq("file_url", reference)
  )
  const [assignmentResults, submissionResults] = await Promise.all([
    Promise.all(assignmentQueries),
    Promise.all(submissionQueries),
  ])
  for (const result of [...assignmentResults, ...submissionResults]) if (result.error) throw result.error

  const assignments = new Map<string, AssignmentFileRow>()
  for (const result of assignmentResults) {
    for (const assignment of result.data ?? []) assignments.set(assignment.id, assignment)
  }
  const submissionRows = submissionResults.flatMap((result) => result.data ?? [])
  const firstPathSegment = path.split("/")[0]
  const studentOwnerId = firstPathSegment.startsWith("faculty-") ? null : firstPathSegment
  if (studentOwnerId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(studentOwnerId)) {
    return false
  }
  if (studentOwnerId && !submissionRows.some((submission) => submission.student_id === studentOwnerId)) {
    for (const reference of references) {
      const { data, error } = await session.rpc("submitted_file_versions",{p_reference:reference})
      if (error) throw error
      for (const row of data ?? []) {
        if (row.student_id === studentOwnerId) submissionRows.push(row)
      }
    }
    if (!submissionRows.length) return false
  }
  if (actor.role === "STUDENT" && studentOwnerId && actor.id !== studentOwnerId) return false
  if (studentOwnerId) assignments.clear()
  const assignmentIds = studentOwnerId
    ? [...new Set(submissionRows.filter(row => row.student_id === studentOwnerId).map(row => row.assignment_id).filter(Boolean))]
    : []
  if (assignmentIds.length > 0) {
    const { data, error } = await admin
      .from("assignments")
      .select("id,subject_id,faculty_id,section_ids")
      .in("id", assignmentIds)
    if (error) throw error
    for (const assignment of data ?? []) assignments.set(assignment.id, assignment)
  }
  if (assignments.size === 0) return false

  for (const assignment of assignments.values()) {
    if (!assignment.subject_id || (!studentOwnerId && firstPathSegment !== "faculty-" + assignment.faculty_id)) continue
    const { data: subject, error: subjectError } = await admin
      .from("subjects")
      .select("institution_id")
      .eq("id", assignment.subject_id)
      .maybeSingle()
    if (subjectError) throw subjectError
    const institutionId = subject?.institution_id
    if (!institutionId) continue

    const { data: institution, error: institutionError } = await admin
      .from("institutions")
      .select("organization_id")
      .eq("id", institutionId)
      .maybeSingle()
    if (institutionError) throw institutionError

    if ((actor.role === "PROGRAM_HEAD" || actor.role === "HOD") &&
        (actor.isImpersonating || !(await canManageAcademicSubject(actor.id, assignment.subject_id, assignment.section_ids ?? [])))) continue
    let facultyHasSubject = false
    if (actor.role === "FACULTY" && actor.institution_id === institutionId) {
      const { data: relationships, error } = await admin
        .from("faculty_subjects")
        .select("section_id")
        .eq("faculty_id", actor.id)
        .eq("subject_id", assignment.subject_id)
        .eq("institution_id", institutionId)
      if (error) throw error
      const facultySectionIds = (relationships ?? []).map((relationship) => relationship.section_id)
      if (studentOwnerId) {
        const studentSections = await resolveStudentAssignmentSections(admin, studentOwnerId, institutionId, assignment)
        facultyHasSubject = facultyHasAssignmentSectionAccess(facultySectionIds, assignment.section_ids, studentSections)
      } else {
        const requestedFacultyId = firstPathSegment.startsWith("faculty-")
          ? firstPathSegment.slice("faculty-".length)
          : null
        facultyHasSubject = requestedFacultyId === assignment.faculty_id &&
          facultyHasAssignmentSectionAccess(facultySectionIds, assignment.section_ids)
      }
    }

    let studentHasCourse = false
    if (actor.role === "STUDENT" && actor.institution_id === institutionId) {
      studentHasCourse = (await resolveStudentAssignmentSections(admin, actor.id, institutionId, assignment)) !== null
    }
    let parentHasLinkedCourse = false
    if (actor.role === "PARENT" && actor.institution_id === institutionId) {
      let relationQuery = admin
        .from("parent_student_relations")
        .select("student_id")
        .eq("parent_id", actor.id)
      if (studentOwnerId) relationQuery = relationQuery.eq("student_id", studentOwnerId)
      const { data: relations, error } = await relationQuery
      if (error) throw error
      for (const relation of relations ?? []) {
        if (await resolveStudentAssignmentSections(admin, relation.student_id, institutionId, assignment) !== null) {
          parentHasLinkedCourse = true
          break
        }
      }
    }

    if (canReadAssignmentFileForActor(actor, {
      institutionId,
      organizationId: institution?.organization_id ?? null,
      facultyHasSubject,
      studentHasCourse,
      parentHasLinkedCourse,
      studentOwnerId,
    })) return true
  }
  return false
}

export async function GET(request: NextRequest, context: { params: Promise<{ bucket: string }> }) {
  try {
    const { bucket: rawBucket } = await context.params
    if (!PRIVATE_BUCKETS.has(rawBucket as PrivateStorageBucket)) return privateNotFound()
    const bucket = rawBucket as PrivateStorageBucket
    const actor = await getCurrentUserContext()
    if (!actor || !actor.is_active) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "private, no-store" } })
    }
    if (actor.isImpersonating) return privateNotFound()
    const params = request.nextUrl.searchParams
    const admin = createSupabaseAdminClient()
    const ticket = params.get("ticket")
    let path = normalizePrivateStoragePath(params.get("path") ?? "")
    // A single DELETE ... RETURNING chooses exactly one redeemer. A request from
    // a different account cannot burn this ticket or change its object.
    if (ticket !== null) {
      if (params.has("path") || !z.string().uuid().safeParse(ticket).success) return privateNotFound()
      const { data, error } = await admin.from("private_file_tickets").delete()
        .eq("id", ticket).eq("bucket", bucket).eq("user_id", actor.id)
        .gt("expires_at", new Date().toISOString()).select("path").maybeSingle()
      if (error || !data) return privateNotFound()
      path = normalizePrivateStoragePath(data.path)
    }
    if (!path) return privateNotFound()
    if (bucket === "resumes") {
      const { data: allowed, error } = await admin.rpc("can_read_career_document", {
        p_actor: actor.id, p_path: path,
      })
      if (error || allowed !== true) return privateNotFound()
    } else if (!await canReadAssignmentFile(actor, path, admin)) {
      return privateNotFound()
    }

    const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" }
    if (ticket === null) {
      await admin.from("private_file_tickets").delete().lt("expires_at", new Date().toISOString())
      const { data, error } = await admin.from("private_file_tickets")
        .insert({ user_id: actor.id, bucket, path }).select("id").single()
      if (error || !data) return privateNotFound()
      return new NextResponse(null, {
        status: 302,
        headers: { ...headers, Location: `/api/storage/${bucket}?ticket=${data.id}` },
      })
    }

    // Never return a bearer Storage URL to the browser. Browser-origin links
    // remain subject to current assignment, enrolment and user checks.
    const { data, error } = await admin.storage.from(bucket).download(path)
    if (error || !data) return privateNotFound()
    const filename = path.split("/").pop()?.replace(/^\d+_/, "").replace(/[^a-zA-Z0-9._-]/g, "_") || "download"
    return new NextResponse(data.stream(), {
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(data.size),
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch {
    console.error("Private file access failed")
    return privateNotFound()
  }
}

// Upload bytes go directly to the private bucket under the signed-in owner's
// policy. Verify the stored object before allowing any coursework reference.
export async function POST(request: NextRequest, context: { params: Promise<{ bucket: string }> }) {
  const { bucket } = await context.params
  const user = await getCurrentUserContext()
  if (!user?.is_active || user.isImpersonating) return privateNotFound()
  if (bucket === "resumes") return uploadCareerDocument(request, user)
  if (bucket !== "assignments") return privateNotFound()
  if (user.role === "HOD" || user.role === "PROGRAM_HEAD") {
    const session = await createSupabaseServerClient()
    const {data:assigned, error} = await session.rpc("has_assigned_teaching_class")
    if (error || assigned !== true) return privateNotFound()
  } else if (user.role !== "FACULTY" && user.role !== "STUDENT") return privateNotFound()
  const body = await request.json().catch(() => null)
  const path = typeof body?.path === "string" ? normalizePrivateStoragePath(body.path) : null
  const owner = user.role === "STUDENT" ? user.id : "faculty-" + user.id
  if (!path || path.split("/").length !== 2 || path.split("/")[0] !== owner) return privateNotFound()
  const admin = createSupabaseAdminClient()
  const { data: file, error } = await admin.storage.from("assignments").download(path)
  if (!file || error) return privateNotFound()
  const name = path.slice(owner.length + 1)
  if (!file.size || file.size > maxCourseFileBytes ||
      !validCourseBytes(name, file.type, Buffer.from(await file.arrayBuffer()))) {
    return NextResponse.json({ error: "Empty, unsupported or mismatched file content." }, { status: 415 })
  }
  const result = await admin.from("course_file_checks").upsert({ path, owner_id: user.id })
  if (result.error) return NextResponse.json({ error: "Unable to check the file. Retry." }, { status: 503 })
  return NextResponse.json({ verified: true }, { headers: { "Cache-Control": "private, no-store" } })
}
