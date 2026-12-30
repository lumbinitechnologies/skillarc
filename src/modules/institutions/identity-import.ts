import type { SupabaseClient } from "@supabase/supabase-js"
import { z } from "zod"
import { findInvitationProfile, InvitationConflict, prepareInvitation } from "@/lib/invite-user"
import type { BulkImportRow } from "@/lib/bulk-import"
import { findCatalogLink, RowError } from "./catalog-import"

export type IdentityKind = "students" | "faculty" | "parents"
type Campus = { db: SupabaseClient; institutionId: string; organizationId: string; origin: string }
type Delivery = Awaited<ReturnType<typeof prepareInvitation>>
type Row = Record<string, unknown>
const text = (v: unknown) => typeof v === "string" || typeof v === "number" ? String(v).trim() : ""
const literal = (value: string) => value.replace(/[\\%_]/g, "\\$&")

function emailOf(value: unknown) {
  const email = text(value).toLowerCase()
  if (!z.email().safeParse(email).success || email.length > 254) throw new RowError("Enter a valid email address.")
  return email
}

function relationshipOf(raw: unknown) {
  const value = text(raw).toLowerCase() || "guardian"
  if (!["father", "mother", "guardian", "other"].includes(value)) throw new RowError("Unsupported relationship.")
  return value[0].toUpperCase() + value.slice(1)
}

async function catalogId(ctx: Campus, kind: "programs" | "departments", id: string, name: string) {
  if (!id) return name ? findCatalogLink(ctx.db, ctx.institutionId, kind, name) : null
  const { data } = await ctx.db.from(kind).select("id").eq("id", id)
    .eq("institution_id", ctx.institutionId).maybeSingle()
  if (!data) throw new RowError("Unknown campus " + kind.slice(0, -1) + ".")
  return data.id as string
}

export async function studentPlacement(ctx: Campus, row: Row, studentId?: string) {
  const semester = text(row.semester)
  const year = text(row.admission_year)
  const dob = text(row.dob)
  const registration = text(row.registration_number)
  if (semester && !/^[1-9]\d{0,3}$/.test(semester)) throw new RowError("Invalid semester.")
  if (year && !/^[1-9]\d{3}$/.test(year)) throw new RowError("Invalid admission year.")
  if (dob && (!z.iso.date().safeParse(dob).success || dob > new Date().toISOString().slice(0, 10))) {
    throw new RowError("Invalid date of birth.")
  }
  if (registration) {
    let query = ctx.db.from("students").select("id").eq("institution_id", ctx.institutionId)
      .ilike("registration_number", literal(registration))
    if (studentId) query = query.neq("id", studentId)
    const { data, error } = await query.limit(1)
    if (error || data.length) throw new RowError("Registration number unavailable.")
  }
  let program = await catalogId(ctx, "programs", text(row.program_id), text(row.program_name))
  let section: string | null = null
  let term = semester ? Number(semester) : 1
  const sectionId = text(row.section_id)
  const sectionName = text(row.section_name)
  if (sectionId || sectionName) {
    let query = ctx.db.from("sections").select("id,program_id,semester")
      .eq("institution_id", ctx.institutionId)
    query = sectionId ? query.eq("id", sectionId) : query.ilike("name", literal(sectionName))
    if (program) query = query.eq("program_id", program)
    if (semester) query = query.eq("semester", term)
    const { data, error } = await query.limit(2)
    if (error || data.length !== 1) throw new RowError("Choose one section in the same campus, program and semester.")
    section = data[0].id
    if (!program && data[0].program_id) program = await catalogId(ctx, "programs", data[0].program_id, "")
    term = data[0].semester ?? term
  }
  return {
    section_id: section, program_id: program, semester: term, registration_number: registration || null,
    admission_year: year ? Number(year) : null, dob: dob || null, gender: text(row.gender) || null,
  }
}

async function findChild(ctx: Campus, row: Row) {
  const email = text(row.student_email)
  const reg = text(row.student_registration_number)
  if (!email && !reg) return null
  const child = email && await findInvitationProfile({ ...ctx, role: "STUDENT", email: emailOf(email) })
  if (email && !child) throw new RowError("Check the student identifier.")
  let query = ctx.db.from("students").select("id").eq("institution_id", ctx.institutionId)
  if (reg) query = query.ilike("registration_number", literal(reg))
  if (child) query = query.eq("id", child.id)
  const { data, error } = await query.limit(2)
  if (error || data.length !== 1) throw new RowError("Check the student identifiers.")
  const { data: profile } = await ctx.db.from("users").select("id").eq("id", data[0].id)
    .eq("institution_id", ctx.institutionId).eq("organization_id", ctx.organizationId)
    .eq("role", "STUDENT").eq("is_active", true).maybeSingle()
  if (!profile) throw new RowError("Student unavailable.")
  return profile.id as string
}

async function linkChild(ctx: Campus, parent: string, child: string, relationship: string) {
  const table = ctx.db.from("parent_student_relations")
  const { data, error } = await table.select("id,relationship")
    .eq("parent_id", parent).eq("student_id", child).limit(1)
  if (error) throw error
  if (data.length) {
    if (data[0].relationship !== relationship) throw new RowError("An existing link has a different relationship.")
    return false
  }
  await table.insert({ parent_id: parent, student_id: child, relationship }).throwOnError()
  return true
}

export async function validateGuardian(ctx: Campus, row: Row, studentEmail: string) {
  const name = text(row.parent_name ?? row.parentName)
  const email = text(row.parent_email ?? row.parentEmail)
  const phone = text(row.parent_phone ?? row.parentPhone)
  if (!email && !name && !phone) return null
  if (!email || !name) throw new RowError("Supply both guardian name and email.")
  const guardian = { ...ctx, name, role: "PARENT", email: emailOf(email) }
  if (guardian.email === studentEmail.toLowerCase()) throw new RowError("Guardian and student must be different people.")
  const relationship = relationshipOf(row.parent_relationship ?? row.parentRelationship)
  const existing = await findInvitationProfile(guardian)
  return async (child: string) => {
    const invite = existing ? null : await prepareInvitation(guardian)
    if (invite && phone) await ctx.db.from("users").update({ phone }).eq("id", invite.userId).throwOnError()
    const linked = await linkChild(ctx, existing?.id ?? invite?.userId, child, relationship)
    return { invite, linked }
  }
}

async function facultyDetails(ctx: Campus, row: Row, existingId?: string) {
  const department = await catalogId(ctx, "departments", text(row.department_id), text(row.department_name))
  const employee = text(row.employee_id)
  if (employee) {
    let query = ctx.db.from("staff").select("id").eq("institution_id", ctx.institutionId)
      .ilike("employee_id", literal(employee))
    if (existingId) query = query.neq("id", existingId)
    const { data, error } = await query.limit(1)
    if (error || data.length) throw new RowError("Employee number unavailable.")
  }
  const builder = String(row.is_timetable_builder ?? "").trim().toLowerCase()
  if (!["", "yes", "true", "1", "no", "false", "0"].includes(builder)) throw new RowError("Invalid builder setting.")
  return { department, employee, builder: ["yes", "true", "1"].includes(builder) }
}

async function saveStaff(ctx: Campus, id: string, details: Awaited<ReturnType<typeof facultyDetails>>) {
  if (details.employee) await ctx.db.from("staff").insert({
    id, institution_id: ctx.institutionId, employee_id: details.employee,
  }).throwOnError()
  if (details.builder) {
    const { data } = await ctx.db.from("permissions").upsert({ name: "timetable_builder" }, { onConflict: "name" })
      .select("id").single().throwOnError()
    await ctx.db.from("user_permissions").insert({ user_id: id, permission_id: data.id }).throwOnError()
  }
}

export async function saveIdentity(ctx: Campus, entity: IdentityKind, row: Row, importing = false) {
  const name = text(row.name)
  if (!name) throw new RowError("Name is required.")
  const email = emailOf(row.email)
  const role = entity === "students" ? "STUDENT" : entity === "parents" ? "PARENT" :
    (importing && text(row.role).toUpperCase()) || "FACULTY"
  if (entity === "faculty" && !["HOD", "FACULTY", "PROGRAM_HEAD"].includes(role)) {
    throw new RowError("Unsupported staff role.")
  }
  const profile = { ...ctx, email, name, role }
  const existing = await findInvitationProfile(profile)
  if (existing && !importing && entity !== "parents") throw new InvitationConflict()
  const placement = entity === "students" ? await studentPlacement(ctx, row, existing?.id) : null
  const guardian = placement && await validateGuardian(ctx, row, email)
  const faculty = entity === "faculty" ? await facultyDetails(ctx, row, existing?.id) : null
  const child = entity === "parents" ? await findChild(ctx, row) : null
  const relationship = child && relationshipOf(row.relationship)

  // An import can link another child to an existing parent, never rewrite
  // an existing learner, change a role or re-grant a revoked permission.
  if (existing) {
    if (placement) {
      const { data } = await ctx.db.from("students").select("section_id,program_id,registration_number")
        .eq("institution_id", ctx.institutionId).eq("id", existing.id).maybeSingle()
      if (!data || (placement.program_id && placement.program_id !== data.program_id) ||
          (placement.section_id && placement.section_id !== data.section_id) ||
          (placement.registration_number && placement.registration_number !== data.registration_number)) {
        throw new RowError("This student's placement differs. Review the student record.")
      }
    }
    const changed = child && relationship && await linkChild(ctx, existing.id, child, relationship)
    return { status: changed ? "updated" : "skipped", id: existing.id } as const
  }

  const invite = await prepareInvitation(profile)
  const id = invite.userId
  const deliveries: Delivery[] = [invite]
  const phone = text(row.phone)
  if (phone || faculty?.department) await ctx.db.from("users")
    .update({ phone: phone || null, ...(faculty && { department_id: faculty.department }) })
    .eq("institution_id", ctx.institutionId).eq("id", id).select("id").single().throwOnError()
  if (placement) {
    await ctx.db.from("students").update(placement).eq("id", id)
      .eq("institution_id", ctx.institutionId).select("id").single().throwOnError()
    if (guardian) {
      const result = await guardian(id)
      if (result.invite) deliveries.push(result.invite)
    }
  }
  if (faculty) await saveStaff(ctx, id, faculty)
  if (child && relationship) await linkChild(ctx, id, child, relationship)
  const sent = await Promise.allSettled(deliveries.map(delivery => delivery.deliver()))
  if (sent.some(result => result.status === "rejected")) {
    throw new RowError("Record saved. Check delivery and resend any missing invitations from the member record.")
  }
  return { status: "created", id } as const
}

export async function importIdentities(ctx: Campus, entity: IdentityKind, rows: BulkImportRow[]) {
  const result = { createdCount: 0, updatedCount: 0, skippedCount: 0, failedRows: 0, warnings: [] as string[] }
  for (const [index, row] of rows.entries()) {
    try {
      const { status } = await saveIdentity(ctx, entity, row, true)
      if (status === "created") result.createdCount++
      else if (status === "updated") result.updatedCount++
      else result.skippedCount++
    } catch (error) {
      const message = error instanceof RowError || error instanceof InvitationConflict
        ? error.message : "Unable to complete this row. Review the member record before retrying."
      result.failedRows++
      result.warnings.push("Row " + (index + 2) + " — " + message)
    }
  }
  return result
}
